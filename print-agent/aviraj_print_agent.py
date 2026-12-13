import ipaddress
import json
import os
import platform
import re
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import requests
from dotenv import load_dotenv

try:
    import win32print  # type: ignore
except ImportError:
    win32print = None

from universal_spooler_monitor import UniversalSpoolerMonitor

load_dotenv()

AGENT_VERSION = "2.2.0"
AGENT_API_URL = os.environ.get("AVIRAJ_AGENT_API_URL", "http://127.0.0.1:3000/api/agent").rstrip("/")
AGENT_TOKEN = os.environ.get("PRINT_AGENT_TOKEN", "")
AGENT_ID = os.environ.get("AGENT_ID", "counter-win10-1")

# Initial fallback printer names (dynamically synced from Admin Printer Settings on every heartbeat)
ACTIVE_BROTHER_PRINTER = os.environ.get("PRINTER_NAME", "Brother DCP-B7640DWB")
ACTIVE_EPSON_PRINTER = os.environ.get("EPSON_PVC_PRINTER_NAME", "EPSON L8050 Series")

# Universal Windows Print Monitor settings (passive, read-only across all Windows apps)
SPOOLER_MONITOR_ENABLED = os.environ.get("SPOOLER_MONITOR_ENABLED", "true").lower() in ("1", "true", "yes")
SPOOLER_MONITOR_POLL_MS = max(200, int(os.environ.get("SPOOLER_MONITOR_POLL_MS", "400")))
ENABLE_PRINT_EVENT_LOG = os.environ.get("ENABLE_PRINT_EVENT_LOG", "true").lower() in ("1", "true", "yes")

# Optional LAN IPs for honest SNMPv1 / Embedded Web Server hardware page counter reading (Wi-Fi/LAN printers only)
BROTHER_PRINTER_IP = os.environ.get("BROTHER_PRINTER_IP", "").strip()
EPSON_PRINTER_IP = os.environ.get("EPSON_PRINTER_IP", "").strip()
SNMP_COMMUNITY = os.environ.get("PRINTER_SNMP_COMMUNITY", "public").strip() or "public"
COUNTER_POLL_SECONDS = max(30, int(os.environ.get("COUNTER_POLL_INTERVAL_SECONDS", "60")))

EPSON_PVC_PAPER_NAME = os.environ.get("EPSON_PVC_PAPER_NAME", "Card 54 x 86 mm")
EPSON_PASSPORT_PAPER_NAME = os.environ.get("EPSON_PASSPORT_PAPER_NAME", "4 x 6 in")
EPSON_ALLOW_CUSTOM_FORM_MATCH = os.environ.get("EPSON_ALLOW_CUSTOM_FORM_MATCH", "true").lower() in ("1", "true", "yes")
SUMATRA_PDF = os.environ.get("SUMATRA_PDF_PATH", r"C:\Program Files\SumatraPDF\SumatraPDF.exe")
POLL_SECONDS = max(2, int(os.environ.get("POLL_INTERVAL_SECONDS", "3")))
STATE_FILE = Path(os.environ.get("AGENT_STATE_FILE", "agent_state.json"))

HEADERS = {"x-agent-token": AGENT_TOKEN, "Content-Type": "application/json"}

FORBIDDEN_PVC_PAPERS = {"a4", "a3", "a5", "letter", "legal", "executive", "statement", "tabloid"}
FORBIDDEN_4X6_PAPERS = {"a4", "a3", "letter", "legal", "executive", "tabloid"}

JOB_ERROR_FLAGS = (
    getattr(win32print, "JOB_STATUS_ERROR", 0x00000002),
    getattr(win32print, "JOB_STATUS_OFFLINE", 0x00000020),
    getattr(win32print, "JOB_STATUS_PAPEROUT", 0x00000040),
    getattr(win32print, "JOB_STATUS_BLOCKED_DEVQ", 0x00000200),
    getattr(win32print, "JOB_STATUS_USER_INTERVENTION", 0x00000400),
)

STATE_LOCK = threading.RLock()
ACTIVE_AVIRAJ_JOBS_LOCK = threading.RLock()
# Maps (printer_name_lower, win_job_id) -> {"code": str, "ts": float} so Universal Monitor never double-counts AVIRAJ jobs
ACTIVE_AVIRAJ_JOBS: dict[tuple[str, int], dict] = {}
AVIRAJ_DOC_PREFIX_RE = re.compile(r"aviraj_job_(?:A4|PVC|DIR)_([A-Za-z0-9-]+)_", re.IGNORECASE)


# ---------------------------------------------------------------------------
# Local Persistent State: Duplicate Job Guard & Offline Retry Queue
# ---------------------------------------------------------------------------
def _load_state() -> dict:
    default_state = {
        "processed_keys": [],
        "pending_reports": [],
        "spooler_totals": {
            "BROTHER_A4": {"jobs": 0, "pages": 0},
            "EPSON_L8050": {"jobs": 0, "pages": 0},
        },
    }
    if not STATE_FILE.exists():
        return default_state
    try:
        data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return default_state
        data.setdefault("processed_keys", [])
        data.setdefault("pending_reports", [])
        data.setdefault("spooler_totals", default_state["spooler_totals"])
        return data
    except Exception:
        return default_state


def _save_state(state: dict) -> None:
    with STATE_LOCK:
        try:
            state["processed_keys"] = state.get("processed_keys", [])[-500:]
            state["pending_reports"] = state.get("pending_reports", [])[-300:]
            STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = STATE_FILE.with_suffix(".tmp")
            tmp_path.write_text(json.dumps(state, indent=2), encoding="utf-8")
            os.replace(tmp_path, STATE_FILE)
        except Exception as exc:
            print(f"[State Save Warning] {exc}")


AGENT_STATE = _load_state()


def _safe_temp_code(raw_code: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9-]+", "", str(raw_code or "JOB"))[:36]
    return cleaned or "JOB"


def register_aviraj_dispatched_job(printer_name: str, spooler_job_id: str | int | None, job_code: str) -> None:
    if not printer_name or not spooler_job_id:
        return
    try:
        jid = int(spooler_job_id)
    except Exception:
        return
    if jid <= 0:
        return
    now = time.time()
    with ACTIVE_AVIRAJ_JOBS_LOCK:
        ACTIVE_AVIRAJ_JOBS[(printer_name.strip().lower(), jid)] = {"code": str(job_code or ""), "ts": now}
        # Prune entries older than 12 hours
        cutoff = now - 43200
        stale = [k for k, v in ACTIVE_AVIRAJ_JOBS.items() if float(v.get("ts", 0)) < cutoff]
        for k in stale:
            ACTIVE_AVIRAJ_JOBS.pop(k, None)


def is_aviraj_dispatched_job(printer_name: str, windows_job_id: int, raw_doc_title: str) -> tuple[bool, str | None]:
    # 1. Exact spooler JobId correlation from AVIRAJ dispatch threads
    with ACTIVE_AVIRAJ_JOBS_LOCK:
        entry = ACTIVE_AVIRAJ_JOBS.get(((printer_name or "").strip().lower(), int(windows_job_id)))
        if entry:
            return True, str(entry.get("code") or "") or None
    # 2. Recognizable AVIRAJ temp filename prefix (handles fast jobs before JobId registration finishes)
    match = AVIRAJ_DOC_PREFIX_RE.search(str(raw_doc_title or ""))
    if match:
        return True, match.group(1)
    return False, None


def record_local_spooler_telemetry(printer_role: str, pages_spooled: int) -> None:
    with STATE_LOCK:
        totals = AGENT_STATE.setdefault("spooler_totals", {})
        bucket = totals.setdefault(printer_role, {"jobs": 0, "pages": 0})
        bucket["jobs"] = int(bucket.get("jobs", 0)) + 1
        bucket["pages"] = int(bucket.get("pages", 0)) + max(0, int(pages_spooled))
        _save_state(AGENT_STATE)


def _record_external_spooler_telemetry(printer_name: str, pages_spooled: int) -> None:
    low = (printer_name or "").lower()
    role = "EPSON_L8050" if ("epson" in low or "8050" in low or low == ACTIVE_EPSON_PRINTER.lower()) else "BROTHER_A4"
    record_local_spooler_telemetry(role, pages_spooled)


def is_duplicate_job(job_key: str) -> bool:
    with STATE_LOCK:
        return job_key in AGENT_STATE.get("processed_keys", [])


def mark_job_processed(job_key: str) -> None:
    with STATE_LOCK:
        keys = AGENT_STATE.setdefault("processed_keys", [])
        if job_key not in keys:
            keys.append(job_key)
            _save_state(AGENT_STATE)


def _post_with_offline_queue(endpoint_path: str, payload: dict) -> bool:
    url = f"{AGENT_API_URL}{endpoint_path}"
    try:
        resp = requests.post(url, headers=HEADERS, json=payload, timeout=15)
        resp.raise_for_status()
        return True
    except Exception as exc:
        print(f"[Offline Queue] Failed to send status to {endpoint_path}: {exc}. Queuing for retry.")
        with STATE_LOCK:
            AGENT_STATE.setdefault("pending_reports", []).append(
                {"endpoint_path": endpoint_path, "payload": payload, "queued_at": time.time()}
            )
            _save_state(AGENT_STATE)
        return False


def flush_pending_reports() -> None:
    with STATE_LOCK:
        pending = list(AGENT_STATE.get("pending_reports", []))
    if not pending:
        return
    remaining = []
    for item in pending:
        try:
            resp = requests.post(
                f"{AGENT_API_URL}{item['endpoint_path']}",
                headers=HEADERS,
                json=item["payload"],
                timeout=12,
            )
            resp.raise_for_status()
        except Exception:
            remaining.append(item)
    if len(remaining) != len(pending):
        with STATE_LOCK:
            AGENT_STATE["pending_reports"] = remaining
            _save_state(AGENT_STATE)


# ---------------------------------------------------------------------------
# Windows 10 Printer Discovery & Spooler Diagnostics
# ---------------------------------------------------------------------------
def check_windows_printer(printer_name: str) -> tuple[bool, str]:
    if not printer_name or not printer_name.strip():
        return False, "No Windows printer mapped"
    try:
        handle = win32print.OpenPrinter(printer_name)
        try:
            info = win32print.GetPrinter(handle, 2)
            attrs = info.get("Attributes", 0)
            status = info.get("Status", 0)
            if attrs & win32print.PRINTER_ATTRIBUTE_WORK_OFFLINE:
                return False, "Printer marked Work Offline in Windows"
            if status & win32print.PRINTER_STATUS_OFFLINE:
                return False, "Printer offline — check USB/Wi-Fi cable and power"
            if status & win32print.PRINTER_STATUS_PAPER_JAM:
                return False, "Printer paper/ID card tray jam detected"
            if status & win32print.PRINTER_STATUS_PAPER_OUT:
                return False, "Paper or Epson ID Card Tray not loaded / out of media"
            if status & win32print.PRINTER_STATUS_DOOR_OPEN:
                return False, "Printer cover or CD/PVC tray door is open"
            if status & win32print.PRINTER_STATUS_USER_INTERVENTION:
                return False, "Printer requires operator attention on device panel"
            if status & win32print.PRINTER_STATUS_ERROR:
                return False, f"Printer hardware/spooler error (code={status})"
            if status & win32print.PRINTER_STATUS_PAUSED:
                return False, "Printer queue is paused in Windows"
            return True, "Ready"
        finally:
            win32print.ClosePrinter(handle)
    except Exception as exc:
        return False, f"Printer not found or unavailable in Windows: {exc}"


def discover_windows_printers() -> tuple[list[str], list[dict]]:
    names: list[str] = []
    details: list[dict] = []
    default_printer = ""
    try:
        default_printer = str(win32print.GetDefaultPrinter() or "").strip()
    except Exception:
        default_printer = ""

    try:
        flags = win32print.PRINTER_ENUM_LOCAL | win32print.PRINTER_ENUM_CONNECTIONS
        printers = win32print.EnumPrinters(flags)
        for entry in printers:
            name = str(entry[2]).strip()
            if not name or name in names:
                continue
            names.append(name)
            online, status_text = check_windows_printer(name)
            driver_name = ""
            port_name = ""
            try:
                handle = win32print.OpenPrinter(name)
                try:
                    info = win32print.GetPrinter(handle, 2)
                    driver_name = str(info.get("pDriverName") or "").strip()
                    port_name = str(info.get("pPortName") or "").strip()
                finally:
                    win32print.ClosePrinter(handle)
            except Exception:
                pass
            details.append(
                {
                    "name": name,
                    "online": online,
                    "status_text": status_text,
                    "driver_name": driver_name,
                    "port_name": port_name,
                    "is_default": name.lower() == default_printer.lower() and bool(default_printer),
                }
            )
    except Exception as exc:
        print(f"[Printer Discovery Warning] {exc}")

    return names, details


def ensure_windows_printer_installed(printer_name: str) -> tuple[bool, str]:
    installed_names, _ = discover_windows_printers()
    if printer_name not in installed_names:
        detected_list = ", ".join(installed_names) if installed_names else "None detected"
        return (
            False,
            f"Mapped Windows printer '{printer_name}' was NOT found on this PC. "
            f"Refused to route silently to another printer. Detected Windows printers: [{detected_list}]. "
            "Open Admin -> Printers & Diagnostics to map the exact Windows printer name.",
        )
    online, reason = check_windows_printer(printer_name)
    if not online:
        return False, f"Windows printer '{printer_name}' is not ready: {reason}"
    return True, "Ready"


def _is_cr80_dimensions_mm(width_mm: float, height_mm: float) -> bool:
    landscape_match = abs(width_mm - 86.0) <= 2.5 and abs(height_mm - 54.0) <= 2.5
    portrait_match = abs(width_mm - 54.0) <= 2.5 and abs(height_mm - 86.0) <= 2.5
    return landscape_match or portrait_match


def _is_4x6_dimensions_mm(width_mm: float, height_mm: float) -> bool:
    # 4 x 6 in = 101.6 x 152.4 mm (also 100 x 150 mm / 4R photo)
    portrait_match = abs(width_mm - 101.6) <= 4.0 and abs(height_mm - 152.4) <= 4.5
    landscape_match = abs(width_mm - 152.4) <= 4.5 and abs(height_mm - 101.6) <= 4.0
    return portrait_match or landscape_match


def verify_epson_pvc_driver_and_form(
    printer_name: str,
    expected_paper_name: str,
    allow_a4_fallback: bool = False,
) -> tuple[bool, str, str]:
    if not allow_a4_fallback and expected_paper_name.strip().lower() in FORBIDDEN_PVC_PAPERS:
        return (
            False,
            "",
            f"Refused PVC print: EPSON_PVC_PAPER_NAME='{expected_paper_name}' is ordinary paper (A4/Letter). "
            "Configure a 54 x 86 mm PVC ID Card form on Epson L8050 — silent A4 fallback is blocked.",
        )

    installed_ok, installed_msg = ensure_windows_printer_installed(printer_name)
    if not installed_ok:
        return False, "", installed_msg

    try:
        handle = win32print.OpenPrinter(printer_name)
        try:
            info = win32print.GetPrinter(handle, 2)
            devmode = info.get("pDevMode")
            devmode_form = str(getattr(devmode, "FormName", "") or "").strip() if devmode is not None else ""

            forms = win32print.EnumForms(handle)
            exact_match: str | None = None
            dimension_match: str | None = None
            keyword_match: str | None = None
            target_lower = expected_paper_name.strip().lower()

            for f in forms:
                fname = str(f.get("Name", "")).strip()
                if not fname:
                    continue
                fname_lower = fname.lower()
                if fname_lower == target_lower and fname_lower not in FORBIDDEN_PVC_PAPERS:
                    exact_match = fname
                    break

                size = f.get("Size") or {}
                cx_mm = float(size.get("cx", 0)) / 1000.0
                cy_mm = float(size.get("cy", 0)) / 1000.0
                if cx_mm > 0 and cy_mm > 0 and _is_cr80_dimensions_mm(cx_mm, cy_mm):
                    if dimension_match is None:
                        dimension_match = fname

                if any(tok in fname_lower for tok in ("54 x 86", "54x86", "86 x 54", "86x54", "pvc", "id card", "cr80")):
                    if fname_lower not in FORBIDDEN_PVC_PAPERS and keyword_match is None:
                        keyword_match = fname

            if exact_match:
                return True, exact_match, f"Verified Epson PVC form '{exact_match}'"
            if EPSON_ALLOW_CUSTOM_FORM_MATCH and dimension_match:
                return True, dimension_match, f"Matched exact 54x86 mm Windows card form '{dimension_match}'"
            if EPSON_ALLOW_CUSTOM_FORM_MATCH and keyword_match:
                return True, keyword_match, f"Matched Epson ID Card form '{keyword_match}'"
            if devmode_form and devmode_form.lower() not in FORBIDDEN_PVC_PAPERS:
                if any(tok in devmode_form.lower() for tok in ("54", "86", "card", "pvc", "cr80")):
                    return True, devmode_form, f"Verified active Epson driver form '{devmode_form}'"

            return (
                False,
                "",
                f"Blocked PVC print to prevent A4/paper fallback: Windows printer '{printer_name}' does not have "
                f"a 54 x 86 mm PVC ID Card form matching '{expected_paper_name}' (current driver default: '{devmode_form or 'Unknown'}'). "
                "Add a 54 x 86 mm form in Windows Print Server Properties / Epson L8050 Printing Preferences "
                "or export the 86x54 mm PDF/JPG into Epson Photo+.",
            )
        finally:
            win32print.ClosePrinter(handle)
    except Exception as exc:
        return False, "", f"Failed to inspect Epson L8050 driver forms: {exc}"


def verify_epson_4x6_driver_and_form(printer_name: str, expected_paper_name: str) -> tuple[bool, str, str]:
    installed_ok, installed_msg = ensure_windows_printer_installed(printer_name)
    if not installed_ok:
        return False, "", installed_msg

    try:
        handle = win32print.OpenPrinter(printer_name)
        try:
            forms = win32print.EnumForms(handle)
            exact_match: str | None = None
            dimension_match: str | None = None
            keyword_match: str | None = None
            target_lower = expected_paper_name.strip().lower()

            for f in forms:
                fname = str(f.get("Name", "")).strip()
                if not fname:
                    continue
                fname_lower = fname.lower()
                if fname_lower == target_lower and fname_lower not in FORBIDDEN_4X6_PAPERS:
                    exact_match = fname
                    break
                size = f.get("Size") or {}
                cx_mm = float(size.get("cx", 0)) / 1000.0
                cy_mm = float(size.get("cy", 0)) / 1000.0
                if cx_mm > 0 and cy_mm > 0 and _is_4x6_dimensions_mm(cx_mm, cy_mm):
                    if dimension_match is None:
                        dimension_match = fname
                if any(tok in fname_lower for tok in ("4 x 6", "4x6", "100 x 150", "100x150", "10x15", "4r", "kg")):
                    if fname_lower not in FORBIDDEN_4X6_PAPERS and keyword_match is None:
                        keyword_match = fname

            if exact_match:
                return True, exact_match, f"Verified Epson 4x6 photo form '{exact_match}'"
            if dimension_match:
                return True, dimension_match, f"Matched 4x6 inch / 100x150 mm Epson form '{dimension_match}'"
            if keyword_match:
                return True, keyword_match, f"Matched Epson 4x6 form '{keyword_match}'"

            return (
                False,
                "",
                f"Blocked 4x6 Passport Sheet print to prevent silent A4 fallback: Windows printer '{printer_name}' "
                f"does not expose a 4 x 6 in / 100 x 150 mm photo form matching '{expected_paper_name}'.",
            )
        finally:
            win32print.ClosePrinter(handle)
    except Exception as exc:
        return False, "", f"Failed to inspect Epson L8050 4x6 photo forms: {exc}"


def get_active_spooler_jobs(printer_name: str) -> list[dict]:
    handle = win32print.OpenPrinter(printer_name)
    try:
        return win32print.EnumJobs(handle, 0, -1, 1)
    finally:
        win32print.ClosePrinter(handle)


def inspect_spooler_job_errors(active_jobs: list[dict]) -> tuple[bool, str]:
    for j in active_jobs:
        status_bits = int(j.get("Status") or 0)
        p_status = str(j.get("pStatus") or "").strip()
        for err_flag in JOB_ERROR_FLAGS:
            if status_bits & err_flag:
                return True, f"Windows Spooler job #{j.get('JobId')} error ({p_status or f'status={status_bits}'})"
    return False, ""


def capture_latest_spooler_job_id(printer_name: str) -> str | None:
    try:
        jobs = get_active_spooler_jobs(printer_name)
        if jobs:
            return str(jobs[-1].get("JobId"))
    except Exception:
        pass
    return None


# ---------------------------------------------------------------------------
# Honest Hardware Printer Counter Reader (LAN-only SNMPv1 MIB-2 + Brother EWS)
# NEVER invents hardware counters; returns None when device does not provide them.
# ---------------------------------------------------------------------------
def _is_private_lan_ipv4(host: str) -> bool:
    try:
        ip = ipaddress.ip_address(host.strip())
        return ip.version == 4 and ip.is_private and not ip.is_loopback and not ip.is_link_local
    except Exception:
        return False


def _extract_lan_ip_from_port(port_name: str) -> str | None:
    match = re.search(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b", port_name or "")
    if match and _is_private_lan_ipv4(match.group(1)):
        return match.group(1)
    return None


def _get_printer_port_name(printer_name: str) -> str:
    try:
        handle = win32print.OpenPrinter(printer_name)
        try:
            info = win32print.GetPrinter(handle, 2)
            return str(info.get("pPortName") or "").strip()
        finally:
            win32print.ClosePrinter(handle)
    except Exception:
        return ""


def _ber_len(length: int) -> bytes:
    if length < 0x80:
        return bytes([length])
    raw = length.to_bytes((length.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(raw)]) + raw


def _ber_encode_oid(oid_str: str) -> bytes:
    parts = [int(x) for x in oid_str.strip().split(".")]
    if len(parts) < 2:
        raise ValueError("Invalid OID")
    out = bytearray([40 * parts[0] + parts[1]])
    for sub in parts[2:]:
        if sub == 0:
            out.append(0)
            continue
        enc = []
        val = sub
        while val > 0:
            enc.append(val & 0x7F)
            val >>= 7
        enc.reverse()
        for idx, b in enumerate(enc):
            out.append(b | (0x80 if idx < len(enc) - 1 else 0))
    return bytes([0x06]) + _ber_len(len(out)) + bytes(out)


def _ber_decode_len(buf: bytes, offset: int) -> tuple[int, int]:
    first = buf[offset]
    offset += 1
    if first < 0x80:
        return first, offset
    n = first & 0x7F
    val = int.from_bytes(buf[offset : offset + n], "big")
    return val, offset + n


def _snmp_v1_get_int(ip_addr: str, oid_str: str, community: str = SNMP_COMMUNITY, timeout: float = 1.5) -> int | None:
    """Pure-Python UDP SNMPv1 GET for Printer-MIB counters on private LAN IPv4 printers only."""
    if not _is_private_lan_ipv4(ip_addr):
        return None
    try:
        oid_tlv = _ber_encode_oid(oid_str)
        varbind = b"\x30" + _ber_len(len(oid_tlv) + 2) + oid_tlv + b"\x05\x00"
        varbind_list = b"\x30" + _ber_len(len(varbind)) + varbind
        req_id = b"\x02\x02\x12\x34"
        err_status = b"\x02\x01\x00"
        err_index = b"\x02\x01\x00"
        pdu_body = req_id + err_status + err_index + varbind_list
        pdu = b"\xA0" + _ber_len(len(pdu_body)) + pdu_body
        comm_bytes = community.encode("ascii", errors="ignore")[:32]
        comm_tlv = b"\x04" + _ber_len(len(comm_bytes)) + comm_bytes
        version_tlv = b"\x02\x01\x00"  # SNMPv1
        msg_body = version_tlv + comm_tlv + pdu
        packet = b"\x30" + _ber_len(len(msg_body)) + msg_body

        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(timeout)
        try:
            sock.sendto(packet, (ip_addr, 161))
            data, _ = sock.recvfrom(2048)
        finally:
            sock.close()

        # Parse GetResponse PDU -> VarBind value (INTEGER 0x02, Counter32 0x41, Gauge32 0x42)
        if not data or data[0] != 0x30:
            return None
        _, pos = _ber_decode_len(data, 1)
        # Skip version & community
        for _ in range(2):
            ln, pos = _ber_decode_len(data, pos + 1)
            pos += ln
        if pos >= len(data) or data[pos] != 0xA2:  # GetResponse
            return None
        _, pos = _ber_decode_len(data, pos + 1)
        # Skip request-id, check error-status, skip error-index
        ln, pos = _ber_decode_len(data, pos + 1)
        pos += ln
        if data[pos] != 0x02:
            return None
        err_len, pos = _ber_decode_len(data, pos + 1)
        err_val = int.from_bytes(data[pos : pos + err_len], "big")
        pos += err_len
        if err_val != 0:
            return None
        ln, pos = _ber_decode_len(data, pos + 1)
        pos += ln
        # VarBindList -> VarBind -> OID -> Value
        _, pos = _ber_decode_len(data, pos + 1)
        _, pos = _ber_decode_len(data, pos + 1)
        oid_len, pos = _ber_decode_len(data, pos + 1)
        pos += oid_len
        val_tag = data[pos]
        val_len, pos = _ber_decode_len(data, pos + 1)
        if val_tag in (0x02, 0x41, 0x42) and val_len > 0:
            val = int.from_bytes(data[pos : pos + val_len], "big", signed=(val_tag == 0x02))
            return val if val >= 0 else None
        return None
    except Exception:
        return None


def _read_brother_ews_counters(ip_addr: str) -> tuple[int | None, int | None, int | None]:
    """Read-only probe of Brother DCP Embedded Web Server maintenance page on private LAN IP only."""
    if not _is_private_lan_ipv4(ip_addr):
        return None, None, None
    try:
        resp = requests.get(
            f"http://{ip_addr}/general/information.html?kind=item",
            timeout=2.5,
            allow_redirects=False,
        )
        if resp.status_code != 200:
            return None, None, None
        text = resp.text or ""
        total_m = re.search(r"Page\s*Counter</dt>\s*<dd>(\d+)</dd>", text, re.IGNORECASE)
        copy_m = re.search(r"Copy</dt>\s*<dd>(\d+)</dd>", text, re.IGNORECASE)
        print_m = re.search(r"Print</dt>\s*<dd>(\d+)</dd>", text, re.IGNORECASE)
        total_v = int(total_m.group(1)) if total_m else None
        copy_v = int(copy_m.group(1)) if copy_m else None
        print_v = int(print_m.group(1)) if print_m else None
        return total_v, copy_v, print_v
    except Exception:
        return None, None, None


def collect_printer_counter_snapshot(printer_role: str, printer_name: str, configured_ip: str) -> dict:
    port_name = _get_printer_port_name(printer_name)
    device_ip = configured_ip if _is_private_lan_ipv4(configured_ip) else _extract_lan_ip_from_port(port_name)
    spooler_bucket = AGENT_STATE.get("spooler_totals", {}).get(printer_role, {"jobs": 0, "pages": 0})
    spooler_jobs = int(spooler_bucket.get("jobs", 0))
    spooler_pages = int(spooler_bucket.get("pages", 0))

    if device_ip:
        # 1. Try standard Printer-MIB prtMarkerLifeCount (1.3.6.1.2.1.43.10.2.1.4.1.1)
        mib_total = _snmp_v1_get_int(device_ip, "1.3.6.1.2.1.43.10.2.1.4.1.1")
        if mib_total is not None:
            copy_counter = None
            print_counter = None
            if printer_role == "BROTHER_A4":
                _, ews_copy, ews_print = _read_brother_ews_counters(device_ip)
                copy_counter = ews_copy
                print_counter = ews_print
            return {
                "printer_role": printer_role,
                "printer_name": printer_name,
                "source_method": "SNMP_MIB2",
                "hardware_verified": True,
                "total_page_counter": mib_total,
                "copy_page_counter": copy_counter,
                "print_page_counter": print_counter,
                "spooler_jobs_submitted": spooler_jobs,
                "spooler_pages_spooled": spooler_pages,
                "device_ip": device_ip,
                "diagnostic_note": f"Hardware odometer read via SNMPv1 Printer-MIB ({device_ip})",
            }

        # 2. Fallback to Brother Embedded Web Server page counter if SNMP is disabled on the printer
        if printer_role == "BROTHER_A4":
            ews_total, ews_copy, ews_print = _read_brother_ews_counters(device_ip)
            if ews_total is not None:
                return {
                    "printer_role": printer_role,
                    "printer_name": printer_name,
                    "source_method": "PRINTER_WEB_STATUS",
                    "hardware_verified": True,
                    "total_page_counter": ews_total,
                    "copy_page_counter": ews_copy,
                    "print_page_counter": ews_print,
                    "spooler_jobs_submitted": spooler_jobs,
                    "spooler_pages_spooled": spooler_pages,
                    "device_ip": device_ip,
                    "diagnostic_note": f"Hardware odometer read via Brother EWS ({device_ip})",
                }

    # Honest fallback: no hardware counter returned (typical for USB-only printers)
    reason = (
        f"LAN printer {device_ip} did not return SNMP/EWS counter"
        if device_ip
        else f"Connected on Windows port '{port_name or 'Unknown'}' (no LAN IP / SNMP). Standalone photocopies require Manual Entry."
    )
    return {
        "printer_role": printer_role,
        "printer_name": printer_name,
        "source_method": "WINDOWS_SPOOLER",
        "hardware_verified": False,
        "total_page_counter": None,
        "copy_page_counter": None,
        "print_page_counter": None,
        "spooler_jobs_submitted": spooler_jobs,
        "spooler_pages_spooled": spooler_pages,
        "device_ip": device_ip,
        "diagnostic_note": reason,
    }


def send_hardware_counter_telemetry() -> None:
    snapshots = [
        collect_printer_counter_snapshot("BROTHER_A4", ACTIVE_BROTHER_PRINTER, BROTHER_PRINTER_IP),
        collect_printer_counter_snapshot("EPSON_L8050", ACTIVE_EPSON_PRINTER, EPSON_PRINTER_IP),
    ]
    _post_with_offline_queue(
        "/hardware-counters",
        {
            "agent_id": AGENT_ID,
            "snapshots": snapshots,
        },
    )


# ---------------------------------------------------------------------------
# Heartbeat & Status Reporting
# ---------------------------------------------------------------------------
def send_heartbeat(
    spooler_monitor_active: bool = False,
    running_as_service: bool = False,
    event_log_monitor_active: bool = False,
) -> None:
    global ACTIVE_BROTHER_PRINTER, ACTIVE_EPSON_PRINTER

    installed_names, installed_details = discover_windows_printers()
    brother_online, brother_status = check_windows_printer(ACTIVE_BROTHER_PRINTER)
    if ACTIVE_BROTHER_PRINTER not in installed_names:
        brother_online = False
        brother_status = f"Not installed on this Windows PC (mapped: '{ACTIVE_BROTHER_PRINTER}')"

    pvc_online, pvc_status = check_windows_printer(ACTIVE_EPSON_PRINTER)
    if ACTIVE_EPSON_PRINTER not in installed_names:
        pvc_online = False
        pvc_status = f"Not installed on this Windows PC (mapped: '{ACTIVE_EPSON_PRINTER}')"

    try:
        resp = requests.post(
            f"{AGENT_API_URL}/heartbeat",
            headers=HEADERS,
            json={
                "agent_id": AGENT_ID,
                "agent_version": AGENT_VERSION,
                "hostname": socket.gethostname(),
                "os_info": f"{platform.system()} {platform.release()} ({platform.version()})",
                "printer_name": ACTIVE_BROTHER_PRINTER,
                "printer_online": brother_online,
                "printer_status_text": brother_status,
                "pvc_printer_name": ACTIVE_EPSON_PRINTER,
                "pvc_printer_online": pvc_online,
                "pvc_printer_status_text": pvc_status,
                "installed_printers": installed_names,
                "installed_printers_detail": installed_details,
                "spooler_monitor_active": bool(spooler_monitor_active),
                "running_as_service": bool(running_as_service),
                "event_log_monitor_active": bool(event_log_monitor_active),
            },
            timeout=10,
        )
        if resp.ok:
            data = resp.json()
            mapped = data.get("mapped_printers") or {}
            srv_brother = str(mapped.get("brother_printer_name") or mapped.get("brother_a4") or "").strip()
            srv_epson = str(mapped.get("epson_pvc_printer_name") or mapped.get("epson_pvc") or "").strip()
            if srv_brother and srv_brother != ACTIVE_BROTHER_PRINTER:
                print(f"[Printer Mapping Synced] Brother A4 -> {srv_brother}")
                ACTIVE_BROTHER_PRINTER = srv_brother
            if srv_epson and srv_epson != ACTIVE_EPSON_PRINTER:
                print(f"[Printer Mapping Synced] Epson PVC -> {srv_epson}")
                ACTIVE_EPSON_PRINTER = srv_epson
    except Exception as exc:
        print(f"[Heartbeat Warning] {exc}")


def report_status(
    job_id: int,
    order_id: int,
    status: str,
    message: str,
    spooler_job_id: str | None = None,
) -> None:
    _post_with_offline_queue(
        "/jobs/report-status",
        {
            "agent_id": AGENT_ID,
            "job_id": job_id,
            "order_id": order_id,
            "status": status,
            "message": message,
            "spooler_job_id": spooler_job_id,
        },
    )


def report_pvc_status(
    pvc_job_id: int,
    spooler_status: str,
    spooler_message: str,
    spooler_job_id: str | None = None,
) -> None:
    _post_with_offline_queue(
        "/pvc-jobs/report-status",
        {
            "agent_id": AGENT_ID,
            "pvc_job_id": pvc_job_id,
            "spooler_status": spooler_status,
            "spooler_message": spooler_message,
            "spooler_job_id": spooler_job_id,
        },
    )


def report_direct_status(
    direct_job_id: int,
    status: str,
    message: str,
    spooler_job_id: str | None = None,
) -> None:
    _post_with_offline_queue(
        "/direct-jobs/report-status",
        {
            "agent_id": AGENT_ID,
            "direct_job_id": direct_job_id,
            "status": status,
            "message": message,
            "spooler_job_id": spooler_job_id,
        },
    )


# ---------------------------------------------------------------------------
# Strict Spooler Execution Helpers
# ---------------------------------------------------------------------------
def _run_sumatra(printer_name: str, print_settings: str, pdf_path: str) -> tuple[bool, str]:
    if not os.path.exists(SUMATRA_PDF):
        return False, f"SumatraPDF not found at '{SUMATRA_PDF}'. Install SumatraPDF or update SUMATRA_PDF_PATH in .env."
    cmd = [
        SUMATRA_PDF,
        "-print-to",
        printer_name,
        "-print-settings",
        print_settings,
        "-silent",
        pdf_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60, shell=False)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or f"exit code {proc.returncode}").strip()
        return False, f"SumatraPDF spooler submission failed for '{printer_name}': {err}"
    return True, "Submitted"


def _monitor_spooler_drain(printer_name: str, timeout_seconds: int = 50) -> tuple[str, str, int]:
    """
    Polls Windows Spooler until queue drains or an error flag is detected.
    Returns ('DRAINED' | 'FAILED' | 'STILL_SPOOLING', message, max_pages_observed_in_spooler).
    """
    deadline = time.time() + timeout_seconds
    observed_pages = 0
    while time.time() < deadline:
        time.sleep(2)
        still_online, status_msg = check_windows_printer(printer_name)
        if not still_online:
            return "FAILED", f"Printer error during spooling on '{printer_name}': {status_msg}", observed_pages
        try:
            active_jobs = get_active_spooler_jobs(printer_name)
        except Exception as exc:
            return "FAILED", f"Unable to inspect Windows Spooler for '{printer_name}': {exc}", observed_pages
        for j in active_jobs:
            tp = int(j.get("TotalPages") or 0)
            pp = int(j.get("PagesPrinted") or 0)
            observed_pages = max(observed_pages, tp, pp)
        has_err, err_msg = inspect_spooler_job_errors(active_jobs)
        if has_err:
            return "FAILED", err_msg, observed_pages
        if len(active_jobs) == 0:
            return "DRAINED", f"Windows Spooler completed transmission to '{printer_name}'", observed_pages
    return (
        "STILL_SPOOLING",
        f"Job remains active in '{printer_name}' Windows Spooler after {timeout_seconds}s",
        observed_pages,
    )


# ---------------------------------------------------------------------------
# Queue 1: Customer A4 Document Orders -> Brother DCP-B7640DWB
# ---------------------------------------------------------------------------
def print_pdf_to_brother(
    pdf_path: str,
    printer_name: str,
    copies: int,
    print_mode: str,
    job_id: int,
    order_id: int,
) -> None:
    installed_ok, installed_msg = ensure_windows_printer_installed(printer_name)
    if not installed_ok:
        report_status(job_id, order_id, "FAILED", installed_msg)
        return

    duplex_flag = "duplex" if print_mode.upper() == "DUPLEX" else "simplex"
    print_settings = f"paper=A4,monochrome,{duplex_flag},{copies}x"

    report_status(
        job_id,
        order_id,
        "PRINTING",
        f"Sending A4 PDF ({copies}x, {print_mode}) to '{printer_name}' ({print_settings})",
    )

    ok, msg = _run_sumatra(printer_name, print_settings, pdf_path)
    if not ok:
        report_status(job_id, order_id, "FAILED", msg)
        return

    spooler_job_id = capture_latest_spooler_job_id(printer_name)
    register_aviraj_dispatched_job(printer_name, spooler_job_id, f"ORDER-{order_id}")
    report_status(
        job_id,
        order_id,
        "SPOOLER_SUBMITTED",
        f"Submitted to Windows Spooler on '{printer_name}' ({print_settings})",
        spooler_job_id=spooler_job_id,
    )

    outcome, detail, observed_pages = _monitor_spooler_drain(printer_name, timeout_seconds=50)
    if outcome == "DRAINED":
        record_local_spooler_telemetry("BROTHER_A4", observed_pages or copies)
        report_status(job_id, order_id, "COMPLETED", detail, spooler_job_id=spooler_job_id)
        send_hardware_counter_telemetry()
    elif outcome == "FAILED":
        report_status(job_id, order_id, "FAILED", detail, spooler_job_id=spooler_job_id)
    else:
        report_status(job_id, order_id, "SPOOLER_SUBMITTED", detail, spooler_job_id=spooler_job_id)


def poll_brother_a4_job() -> bool:
    resp = requests.post(
        f"{AGENT_API_URL}/jobs/claim-next",
        headers=HEADERS,
        json={"agent_id": AGENT_ID},
        timeout=15,
    )
    resp.raise_for_status()
    job = resp.json().get("job")
    if not job:
        return False

    job_id = int(job["job_id"])
    order_id = int(job["order_id"])
    order_code = str(job.get("order_code") or f"ORD-{order_id}")
    job_key = f"a4:{job_id}:{order_code}"
    if is_duplicate_job(job_key):
        report_status(job_id, order_id, "FAILED", "Blocked duplicate local print attempt for already-processed A4 job.")
        return True

    printer_name = str(job.get("assigned_printer") or ACTIVE_BROTHER_PRINTER).strip()
    print(f"[A4 Job #{job_id}] Order {order_code} | {job['copies']}x | {job['print_mode']} -> {printer_name}")

    pdf_resp = requests.get(job["pdf_download_url"], timeout=45)
    pdf_resp.raise_for_status()

    with tempfile.NamedTemporaryFile(
        delete=False,
        prefix=f"aviraj_job_A4_{_safe_temp_code(order_code)}_",
        suffix=".pdf",
    ) as tmp:
        tmp.write(pdf_resp.content)
        tmp_path = tmp.name

    try:
        mark_job_processed(job_key)
        print_pdf_to_brother(
            tmp_path,
            printer_name=printer_name,
            copies=int(job["copies"]),
            print_mode=str(job.get("print_mode", "SIMPLEX")),
            job_id=job_id,
            order_id=order_id,
        )
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return True


# ---------------------------------------------------------------------------
# Queue 2: PVC ID Cards (86x54mm) -> Epson EcoTank L8050
# ---------------------------------------------------------------------------
def print_pvc_card_to_epson_l8050(pdf_path: str, job: dict) -> None:
    pvc_job_id = int(job["pvc_job_id"])
    printer_name = str(job.get("assigned_printer") or ACTIVE_EPSON_PRINTER).strip()
    allow_a4_fallback = bool(job.get("allow_a4_fallback", False))
    side = str(job.get("side", "FRONT")).upper()

    ok_form, verified_form, verify_msg = verify_epson_pvc_driver_and_form(
        printer_name=printer_name,
        expected_paper_name=EPSON_PVC_PAPER_NAME,
        allow_a4_fallback=allow_a4_fallback,
    )
    if not ok_form:
        report_pvc_status(pvc_job_id, "FAILED", verify_msg)
        return

    print_settings = f"noscale,landscape,color,paper={verified_form},1x"
    report_pvc_status(
        pvc_job_id,
        "PRINTING",
        f"Sending {side} side (86x54 mm, 300 DPI, 100% scale) to '{printer_name}' ({verified_form})",
    )

    ok_run, run_msg = _run_sumatra(printer_name, print_settings, pdf_path)
    if not ok_run:
        report_pvc_status(pvc_job_id, "FAILED", f"{run_msg} ({verify_msg})")
        return

    spooler_job_id = capture_latest_spooler_job_id(printer_name)
    register_aviraj_dispatched_job(printer_name, spooler_job_id, str(job.get("job_code") or f"PVC-{pvc_job_id}"))
    report_pvc_status(
        pvc_job_id,
        "SPOOLER_SUBMITTED",
        f"Submitted {side} to Windows Spooler ({print_settings}). Ensure Epson ID Card Tray is inserted.",
        spooler_job_id=spooler_job_id,
    )

    outcome, detail, observed_pages = _monitor_spooler_drain(printer_name, timeout_seconds=60)
    if outcome == "DRAINED":
        record_local_spooler_telemetry("EPSON_L8050", observed_pages or 1)
        report_pvc_status(
            pvc_job_id,
            "SPOOLER_DELIVERED",
            f"Windows Spooler delivered {side} side to '{printer_name}' (form: {verified_form}, 100% scale). "
            "Awaiting Admin physical card verification.",
            spooler_job_id=spooler_job_id,
        )
        send_hardware_counter_telemetry()
    elif outcome == "FAILED":
        report_pvc_status(pvc_job_id, "FAILED", detail, spooler_job_id=spooler_job_id)
    else:
        report_pvc_status(pvc_job_id, "SPOOLER_SUBMITTED", detail, spooler_job_id=spooler_job_id)


def poll_epson_pvc_job() -> bool:
    resp = requests.post(
        f"{AGENT_API_URL}/pvc-jobs/claim-next",
        headers=HEADERS,
        json={"agent_id": AGENT_ID},
        timeout=15,
    )
    resp.raise_for_status()
    job = resp.json().get("job")
    if not job:
        return False

    pvc_job_id = int(job["pvc_job_id"])
    pvc_code = str(job.get("job_code") or f"PVC-{pvc_job_id}")
    job_key = f"pvc:{pvc_job_id}:{pvc_code}:{job.get('side', '')}"
    if is_duplicate_job(job_key):
        report_pvc_status(pvc_job_id, "FAILED", "Blocked duplicate PVC card print attempt for already-processed job.")
        return True

    print(
        f"[PVC Job #{pvc_job_id}] {pvc_code} | {job['doc_type']} ({job['side']}) | "
        f"{job['card_width_mm']}x{job['card_height_mm']}mm @ {job['dpi']}DPI ({job['scale_percent']}%) "
        f"-> {job.get('assigned_printer', ACTIVE_EPSON_PRINTER)}"
    )

    pdf_resp = requests.get(job["pdf_download_url"], timeout=45)
    pdf_resp.raise_for_status()

    with tempfile.NamedTemporaryFile(
        delete=False,
        prefix=f"aviraj_job_PVC_{_safe_temp_code(pvc_code)}_",
        suffix=".pdf",
    ) as tmp:
        tmp.write(pdf_resp.content)
        tmp_path = tmp.name

    try:
        mark_job_processed(job_key)
        print_pvc_card_to_epson_l8050(tmp_path, job)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return True


# ---------------------------------------------------------------------------
# Queue 3: Direct Jobs (Brother A4 Test Print & Epson 4x6 Passport Photo Sheet)
# ---------------------------------------------------------------------------
def execute_direct_job(pdf_path: str, job: dict) -> None:
    direct_job_id = int(job["direct_job_id"])
    job_type = str(job.get("job_type", "BROTHER_TEST_PDF")).upper()
    printer_name = str(job.get("assigned_printer") or "").strip()
    copies = max(1, int(job.get("copies", 1)))
    orientation = str(job.get("orientation", "PORTRAIT")).lower()

    if job_type == "PASSPORT_4X6_SHEET":
        printer_name = printer_name or ACTIVE_EPSON_PRINTER
        expected_paper = str(job.get("paper_size") or EPSON_PASSPORT_PAPER_NAME).strip()
        ok_form, verified_form, verify_msg = verify_epson_4x6_driver_and_form(printer_name, expected_paper)
        if not ok_form:
            report_direct_status(direct_job_id, "FAILED", verify_msg)
            return
        print_settings = f"noscale,{orientation},color,paper={verified_form},{copies}x"
        report_direct_status(
            direct_job_id,
            "PRINTING",
            f"Sending 4x6 Passport Photo Sheet ({copies}x, 100% scale, color) to '{printer_name}' ({verified_form})",
        )
    else:
        # BROTHER_TEST_PDF or ADMIN_DIRECT_PDF -> Brother A4 / Letter / Legal Document Printer
        printer_name = printer_name or ACTIVE_BROTHER_PRINTER
        installed_ok, installed_msg = ensure_windows_printer_installed(printer_name)
        if not installed_ok:
            report_direct_status(direct_job_id, "FAILED", installed_msg)
            return
        paper_size = str(job.get("paper_size") or "A4").strip() or "A4"
        color_flag = "color" if str(job.get("color_mode") or "MONOCHROME").upper() == "COLOR" else "monochrome"
        duplex_flag = "duplex" if str(job.get("print_mode") or "SIMPLEX").upper() == "DUPLEX" else "simplex"
        print_settings = f"noscale,{orientation},paper={paper_size},{color_flag},{duplex_flag},{copies}x"
        report_direct_status(
            direct_job_id,
            "PRINTING",
            f"Sending {paper_size} Document PDF ({copies}x, {color_flag}, {duplex_flag}) to '{printer_name}' ({print_settings})",
        )

    ok_run, run_msg = _run_sumatra(printer_name, print_settings, pdf_path)
    if not ok_run:
        report_direct_status(direct_job_id, "FAILED", run_msg)
        return

    spooler_job_id = capture_latest_spooler_job_id(printer_name)
    register_aviraj_dispatched_job(printer_name, spooler_job_id, str(job.get("job_code") or f"DIR-{direct_job_id}"))
    report_direct_status(
        direct_job_id,
        "SPOOLER_SUBMITTED",
        f"Submitted {job_type} to Windows Spooler on '{printer_name}' ({print_settings})",
        spooler_job_id=spooler_job_id,
    )

    outcome, detail, observed_pages = _monitor_spooler_drain(printer_name, timeout_seconds=55)
    if outcome == "DRAINED":
        role = "EPSON_L8050" if job_type == "PASSPORT_4X6_SHEET" else "BROTHER_A4"
        record_local_spooler_telemetry(role, observed_pages or copies)
        report_direct_status(direct_job_id, "COMPLETED", detail, spooler_job_id=spooler_job_id)
        send_hardware_counter_telemetry()
    elif outcome == "FAILED":
        report_direct_status(direct_job_id, "FAILED", detail, spooler_job_id=spooler_job_id)
    else:
        report_direct_status(direct_job_id, "SPOOLER_SUBMITTED", detail, spooler_job_id=spooler_job_id)


def poll_direct_job() -> bool:
    resp = requests.post(
        f"{AGENT_API_URL}/direct-jobs/claim-next",
        headers=HEADERS,
        json={"agent_id": AGENT_ID},
        timeout=15,
    )
    resp.raise_for_status()
    job = resp.json().get("job")
    if not job:
        return False

    direct_job_id = int(job["direct_job_id"])
    direct_code = str(job.get("job_code") or f"DIR-{direct_job_id}")
    job_key = f"direct:{direct_job_id}:{direct_code}"
    if is_duplicate_job(job_key):
        report_direct_status(direct_job_id, "FAILED", "Blocked duplicate direct print attempt.")
        return True

    print(
        f"[Direct Job #{direct_job_id}] {direct_code} | {job['job_type']} | "
        f"{job['paper_size']} ({job['copies']}x) -> {job.get('assigned_printer')}"
    )

    pdf_resp = requests.get(job["pdf_download_url"], timeout=45)
    pdf_resp.raise_for_status()

    with tempfile.NamedTemporaryFile(
        delete=False,
        prefix=f"aviraj_job_DIR_{_safe_temp_code(direct_code)}_",
        suffix=".pdf",
    ) as tmp:
        tmp.write(pdf_resp.content)
        tmp_path = tmp.name

    try:
        mark_job_processed(job_key)
        execute_direct_job(tmp_path, job)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return True


# ---------------------------------------------------------------------------
# Main Outbound Polling & Universal Spooler Monitor Loop
# ---------------------------------------------------------------------------
def _get_monitored_printers() -> list[str]:
    printers: list[str] = []
    for p in (ACTIVE_BROTHER_PRINTER, ACTIVE_EPSON_PRINTER):
        if p and p.strip() and p.strip() not in printers:
            printers.append(p.strip())
    return printers


def run_agent(stop_event: threading.Event | None = None, running_as_service: bool = False) -> None:
    if not AGENT_TOKEN:
        raise RuntimeError("PRINT_AGENT_TOKEN is required in print-agent/.env")

    stop = stop_event or threading.Event()
    monitor: UniversalSpoolerMonitor | None = None
    monitor_thread: threading.Thread | None = None

    if SPOOLER_MONITOR_ENABLED:
        monitor = UniversalSpoolerMonitor(
            agent_id=AGENT_ID,
            get_monitored_printers_fn=_get_monitored_printers,
            post_jobs_fn=_post_with_offline_queue,
            is_aviraj_dispatched_fn=is_aviraj_dispatched_job,
            on_local_spooler_delivered_fn=_record_external_spooler_telemetry,
            poll_interval_seconds=SPOOLER_MONITOR_POLL_MS / 1000.0,
            enable_event_log=ENABLE_PRINT_EVENT_LOG,
        )
        monitor_thread = threading.Thread(
            target=monitor.run_loop,
            args=(stop,),
            name="AVIRAJUniversalSpoolerMonitor",
            daemon=True,
        )
        monitor_thread.start()

    print(
        f"[AVIRAJ Print Agent v{AGENT_VERSION}] Started on {socket.gethostname()} ({platform.system()} {platform.release()}).\n"
        f"  Mode              : {'Windows Background Service' if running_as_service else 'Interactive Console'}\n"
        f"  Outbound API      : {AGENT_API_URL}\n"
        f"  Brother A4        : {ACTIVE_BROTHER_PRINTER}\n"
        f"  Epson PVC         : {ACTIVE_EPSON_PRINTER} (PVC Form: {EPSON_PVC_PAPER_NAME} | 4x6 Form: {EPSON_PASSPORT_PAPER_NAME})\n"
        f"  Universal Monitor : {'ACTIVE (Passive Read-Only, poll=' + str(SPOOLER_MONITOR_POLL_MS) + 'ms)' if SPOOLER_MONITOR_ENABLED else 'DISABLED'}"
    )
    last_hb = 0.0
    last_counter_poll = 0.0

    try:
        while not stop.is_set():
            try:
                flush_pending_reports()

                now = time.time()
                if now - last_hb >= 10:
                    send_heartbeat(
                        spooler_monitor_active=bool(monitor and monitor.is_running),
                        running_as_service=running_as_service,
                        event_log_monitor_active=bool(monitor and monitor.event_log_active),
                    )
                    last_hb = now

                if now - last_counter_poll >= COUNTER_POLL_SECONDS:
                    send_hardware_counter_telemetry()
                    last_counter_poll = now

                did_a4 = poll_brother_a4_job()
                did_pvc = poll_epson_pvc_job()
                did_direct = poll_direct_job()

                if not did_a4 and not did_pvc and not did_direct:
                    stop.wait(POLL_SECONDS)

            except Exception as exc:
                print(f"[AVIRAJ Print Agent Error] {exc}")
                stop.wait(5)
    except KeyboardInterrupt:
        stop.set()
    finally:
        stop.set()
        if monitor_thread and monitor_thread.is_alive():
            monitor_thread.join(timeout=4)


def main() -> None:
    run_agent(stop_event=None, running_as_service=False)


if __name__ == "__main__":
    main()

"""
AVIRAJ Universal Windows Print Spooler Monitor (Passive & Read-Only)

Monitors ALL print jobs submitted to mapped Windows printers (Brother DCP-B7640DWB
and Epson EcoTank L8050) from ANY Windows software: Chrome, Edge, PDF readers,
MS Word, Excel, Photoshop, Epson Photo+, e-Mitra, CSC, Aadhaar/PAN portals, etc.

STRICT GUARANTEES:
1. PASSIVE & READ-ONLY ONLY: Never pauses, intercepts, redirects, modifies, or cancels
   any application's print job. Uses read-only EnumJobs(Level 2) + Event Log queries.
2. PRIVACY FIRST: Never reads or copies .SPL/.SHD spooler content bytes. Masks 12-digit
   Aadhaar numbers and 10-char PAN numbers in document titles BEFORE leaving the PC.
3. HONEST STATUSES: Never claims a job was physically printed on paper merely because
   it entered or left the Windows Spooler. Reports SPOOLER_SUBMITTED, SPOOLER_DELIVERED,
   FAILED, or CANCELLED.
4. ZERO DUPLICATES & CLEAN SEPARATION: Uses deterministic dedupe_key across spooler polls,
   Windows PrintService Operational Event Log (IDs 307/308/372/808), and offline retries.
   Separates AVIRAJ-dispatched jobs (AVIRAJ_AGENT) from external Windows apps (EXTERNAL_APP).
"""

from __future__ import annotations

import datetime
import re
import socket
import subprocess
import threading
import time
import xml.etree.ElementTree as ET
from typing import Any, Callable

try:
    import win32print  # type: ignore
except ImportError:
    win32print = None  # Allows safe cross-platform import & unit/E2E testing on Linux

# Standard Win32 JOB_STATUS bitmasks
JOB_STATUS_PAUSED = 0x00000001
JOB_STATUS_ERROR = 0x00000002
JOB_STATUS_DELETING = 0x00000004
JOB_STATUS_SPOOLING = 0x00000008
JOB_STATUS_PRINTING = 0x00000010
JOB_STATUS_OFFLINE = 0x00000020
JOB_STATUS_PAPEROUT = 0x00000040
JOB_STATUS_PRINTED = 0x00000080
JOB_STATUS_DELETED = 0x00000100
JOB_STATUS_BLOCKED_DEVQ = 0x00000200
JOB_STATUS_USER_INTERVENTION = 0x00000400
JOB_STATUS_COMPLETE = 0x00001000

SPOOLER_ERROR_MASK = (
    JOB_STATUS_ERROR
    | JOB_STATUS_OFFLINE
    | JOB_STATUS_PAPEROUT
    | JOB_STATUS_BLOCKED_DEVQ
    | JOB_STATUS_USER_INTERVENTION
)
SPOOLER_CANCEL_MASK = JOB_STATUS_DELETING | JOB_STATUS_DELETED

# Standard Win32 DEVMODE DMPAPER_* constants
DMPAPER_NAMES: dict[int, str] = {
    1: "LETTER",
    5: "LEGAL",
    8: "A3",
    9: "A4",
    11: "A5",
    69: "4x6",
    70: "4x6",
    119: "4x6",
}

IST_OFFSET = datetime.timezone(datetime.timedelta(hours=5, minutes=30))


def to_ist_date_string(iso_timestamp: str | None = None) -> str:
    try:
        if iso_timestamp:
            clean = iso_timestamp.replace("Z", "+00:00")
            dt = datetime.datetime.fromisoformat(clean)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=datetime.timezone.utc)
            return dt.astimezone(IST_OFFSET).strftime("%Y-%m-%d")
    except Exception:
        pass
    return datetime.datetime.now(IST_OFFSET).strftime("%Y-%m-%d")


def sanitize_document_title(raw_title: Any) -> str:
    """
    Masks 12-digit Aadhaar numbers and 10-character PAN numbers locally on the Windows PC
    before any spooler metadata is stored or transmitted to the AVIRAJ server.
    Uses non-digit / non-alphanumeric lookarounds so underscore-delimited filenames
    (e.g. e-Aadhaar_123456789012.pdf, PAN_ABCDE1234F_Print.pdf) are also masked.
    """
    text = re.sub(r"[\r\n\t]+", " ", str(raw_title or "")).strip()[:220]
    if not text:
        return ""
    text = re.sub(
        r"(?<!\d)(\d{4})[\s-]?(\d{4})[\s-]?(\d{4})(?!\d)",
        lambda m: f"XXXX-XXXX-{m.group(3)}",
        text,
    )
    text = re.sub(
        r"(?<![A-Za-z0-9])[A-Za-z]{5}\d(\d{3}[A-Za-z])(?![A-Za-z0-9])",
        lambda m: f"XXXXXX{m.group(1).upper()}",
        text,
    )
    return text


def detect_source_application(sanitized_title: str) -> str:
    """
    Best-effort identification of the source Windows application from spooler job title.
    Never invents an app name when metadata is absent or generic.
    """
    low = (sanitized_title or "").strip().lower()
    if not low or low in ("print document", "document", "local downlevel document", "untitled"):
        return "Unknown Application"

    if any(k in low for k in ("emitra", "e-mitra", "rajasthan.gov.in")):
        return "e-Mitra Portal"
    if any(k in low for k in ("digitalseva", "csccloud")) or re.search(r"\bcsc\b", low):
        return "CSC Digital Seva"
    if any(k in low for k in ("uidai", "myaadhaar", "eaadhaar", "e-aadhaar")):
        if "chrome" in low:
            return "Google Chrome (Aadhaar Portal)"
        if "edge" in low:
            return "Microsoft Edge (Aadhaar Portal)"
        return "UIDAI Aadhaar Portal"
    if any(k in low for k in ("nsdl", "utiitsl", "protean", "epancard", "e-pan")):
        if "chrome" in low:
            return "Google Chrome (PAN Portal)"
        if "edge" in low:
            return "Microsoft Edge (PAN Portal)"
        return "PAN Portal (NSDL/UTIITSL)"

    if "google chrome" in low or "chrome.exe" in low or re.search(r"\bchrome\b", low):
        return "Google Chrome"
    if "microsoft edge" in low or "msedge" in low or re.search(r"\bedge\b", low):
        return "Microsoft Edge"
    if "firefox" in low or "mozilla" in low:
        return "Mozilla Firefox"
    if "microsoft word" in low or "winword" in low or re.search(r"\.docx?\b", low):
        return "Microsoft Word"
    if "microsoft excel" in low or "excel.exe" in low or re.search(r"\.xlsx?\b", low):
        return "Microsoft Excel"
    if "powerpoint" in low or re.search(r"\.pptx?\b", low):
        return "Microsoft PowerPoint"
    if "photoshop" in low or re.search(r"\.psd\b", low):
        return "Adobe Photoshop"
    if any(k in low for k in ("epson photo", "epson print cd", "epson easy photo", ".epj")):
        return "Epson Photo+"
    if any(k in low for k in ("adobe acrobat", "acrobat", "foxit", "pdf-xchange")):
        return "PDF Reader"
    if "sumatra" in low:
        return "SumatraPDF"
    if any(k in low for k in ("windows photos", "full page photo print", "photo printing wizard")):
        return "Windows Photos"
    if "coreldraw" in low or re.search(r"\.cdr\b", low):
        return "CorelDRAW"
    if "notepad" in low:
        return "Notepad"
    if re.search(r"\.pdf\b", low):
        return "PDF Reader"

    return "Unknown Application"


def _devmode_attr(devmode: Any, *names: str, default: Any = None) -> Any:
    if devmode is None:
        return default
    if isinstance(devmode, dict):
        for name in names:
            if name in devmode and devmode[name] is not None:
                return devmode[name]
        return default
    for name in names:
        val = getattr(devmode, name, None)
        if val is not None:
            return val
    return default


def _infer_paper_from_dimensions_tenths_mm(width_tmm: int, length_tmm: int) -> str:
    """Win32 DEVMODE PaperWidth/PaperLength are in tenths of a millimeter."""
    if width_tmm <= 0 or length_tmm <= 0:
        return ""
    w_mm = width_tmm / 10.0
    h_mm = length_tmm / 10.0
    short_mm, long_mm = min(w_mm, h_mm), max(w_mm, h_mm)
    if abs(short_mm - 54.0) <= 3.0 and abs(long_mm - 86.0) <= 3.0:
        return "CR80 86x54mm"
    if abs(short_mm - 101.6) <= 4.5 and abs(long_mm - 152.4) <= 5.0:
        return "4x6"
    if abs(short_mm - 127.0) <= 4.5 and abs(long_mm - 177.8) <= 5.0:
        return "5x7"
    if abs(short_mm - 210.0) <= 4.0 and abs(long_mm - 297.0) <= 4.5:
        return "A4"
    if abs(short_mm - 215.9) <= 4.0 and abs(long_mm - 279.4) <= 4.5:
        return "LETTER"
    if abs(short_mm - 215.9) <= 4.0 and abs(long_mm - 355.6) <= 5.0:
        return "LEGAL"
    if abs(short_mm - 148.0) <= 4.0 and abs(long_mm - 210.0) <= 4.5:
        return "A5"
    if abs(short_mm - 297.0) <= 5.0 and abs(long_mm - 420.0) <= 5.0:
        return "A3"
    return ""


def extract_devmode_properties(devmode: Any) -> dict[str, Any]:
    """Extracts copies, paper_size, color_mode, duplex_mode safely from Win32 JOB_INFO_2 pDevMode."""
    if devmode is None:
        return {
            "copies": 1,
            "paper_size": "UNKNOWN",
            "color_mode": "UNKNOWN",
            "duplex_mode": "SIMPLEX",
        }

    copies_raw = _devmode_attr(devmode, "Copies", "dmCopies", default=1)
    try:
        copies = max(1, min(1000, int(copies_raw)))
    except Exception:
        copies = 1

    # Paper size priority: FormName -> Dimensions (tenths of mm) -> DMPAPER_* code
    paper_size = "UNKNOWN"
    form_name = str(_devmode_attr(devmode, "FormName", "dmFormName", default="") or "").strip()
    paper_w = int(_devmode_attr(devmode, "PaperWidth", "dmPaperWidth", default=0) or 0)
    paper_l = int(_devmode_attr(devmode, "PaperLength", "dmPaperLength", default=0) or 0)
    paper_code = int(_devmode_attr(devmode, "PaperSize", "dmPaperSize", default=0) or 0)

    dim_inferred = _infer_paper_from_dimensions_tenths_mm(paper_w, paper_l)
    if form_name:
        low_form = form_name.lower()
        if any(tok in low_form for tok in ("54 x 86", "54x86", "86 x 54", "86x54", "cr80", "pvc", "id card")):
            paper_size = "CR80 86x54mm"
        elif any(tok in low_form for tok in ("4 x 6", "4x6", "100 x 150", "100x150", "10x15", "4r", "kg")):
            paper_size = "4x6"
        elif dim_inferred:
            paper_size = dim_inferred
        else:
            paper_size = form_name[:40]
    elif dim_inferred:
        paper_size = dim_inferred
    elif paper_code in DMPAPER_NAMES:
        paper_size = DMPAPER_NAMES[paper_code]

    # DMCOLOR_MONOCHROME = 1, DMCOLOR_COLOR = 2
    color_val = _devmode_attr(devmode, "Color", "dmColor", default=None)
    if isinstance(color_val, str):
        cu = color_val.strip().upper()
        color_mode = "COLOR" if cu == "COLOR" else ("BW" if cu in ("BW", "MONOCHROME") else "UNKNOWN")
    elif color_val == 2:
        color_mode = "COLOR"
    elif color_val == 1:
        color_mode = "BW"
    else:
        color_mode = "UNKNOWN"

    # DMDUP_SIMPLEX = 1, DMDUP_VERTICAL = 2, DMDUP_HORIZONTAL = 3
    duplex_val = _devmode_attr(devmode, "Duplex", "dmDuplex", default=1)
    if isinstance(duplex_val, str):
        duplex_mode = "DUPLEX" if duplex_val.strip().upper() == "DUPLEX" else "SIMPLEX"
    elif duplex_val in (2, 3):
        duplex_mode = "DUPLEX"
    else:
        duplex_mode = "SIMPLEX"

    return {
        "copies": copies,
        "paper_size": paper_size,
        "color_mode": color_mode,
        "duplex_mode": duplex_mode,
    }


def _format_submitted_time(submitted_val: Any) -> str:
    if isinstance(submitted_val, str) and submitted_val.strip():
        return submitted_val.strip()
    if isinstance(submitted_val, datetime.datetime):
        dt = submitted_val
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def default_windows_enum_jobs_level2(printer_name: str) -> list[dict[str, Any]]:
    """Strictly read-only Windows Spooler JOB_INFO_2 inspection."""
    if win32print is None or not printer_name:
        return []
    handle = win32print.OpenPrinter(printer_name)
    try:
        return list(win32print.EnumJobs(handle, 0, -1, 2) or [])
    finally:
        win32print.ClosePrinter(handle)


def default_windows_poll_print_event_log(last_record_id: int) -> tuple[list[dict[str, Any]], int]:
    """
    Strictly read-only reader for Windows PrintService/Operational Event Log:
      - Event ID 307: Document printed / delivered by Windows Print Spooler
      - Event ID 308: Document deleted / cancelled in Windows Print Spooler
      - Event ID 372 / 808: Print job failed in Windows Print Spooler
    Uses built-in Windows `wevtutil` XML output (zero external dependencies, read-only).
    """
    if win32print is None:
        return [], last_record_id

    xpath = (
        f"*[System[(EventID=307 or EventID=308 or EventID=372 or EventID=808) "
        f"and EventRecordID>{int(last_record_id)}]]"
    )
    cmd = [
        "wevtutil",
        "qe",
        "Microsoft-Windows-PrintService/Operational",
        f"/q:{xpath}",
        "/f:xml",
        "/c:50",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=8, shell=False)
        if proc.returncode != 0 or not (proc.stdout or "").strip():
            return [], last_record_id
        wrapped = f"<Events>{proc.stdout}</Events>"
        root = ET.fromstring(wrapped)
    except Exception:
        return [], last_record_id

    events: list[dict[str, Any]] = []
    max_rec = last_record_id

    for ev in root:
        try:
            event_id = 0
            rec_id = 0
            time_created = ""
            params: dict[str, str] = {}

            for child in ev:
                tag = child.tag.split("}")[-1]
                if tag == "System":
                    for sc in child:
                        stag = sc.tag.split("}")[-1]
                        if stag == "EventID" and sc.text:
                            event_id = int(sc.text.strip())
                        elif stag == "EventRecordID" and sc.text:
                            rec_id = int(sc.text.strip())
                        elif stag == "TimeCreated":
                            time_created = sc.attrib.get("SystemTime", "")
                elif tag == "UserData":
                    for ud_child in child:
                        for field in ud_child:
                            ftag = field.tag.split("}")[-1]
                            params[ftag] = (field.text or "").strip()

            if rec_id > max_rec:
                max_rec = rec_id

            # Event 307: Param1=JobId, Param2=DocName, Param3=User, Param4=Machine, Param5=Printer, Param8=Pages
            # Event 308: Param1=JobId, Param2=DocName, Param3=User, Param4=Machine, Param5=Printer
            # Event 372: Param1=JobId, Param2=DocName, Param3=User, Param4=Printer, Param7=Win32Err
            win_job_id = int(params.get("Param1") or 0)
            if win_job_id <= 0:
                continue

            if event_id == 307:
                events.append(
                    {
                        "event_id": 307,
                        "record_id": rec_id,
                        "windows_job_id": win_job_id,
                        "document_title": params.get("Param2", ""),
                        "windows_user": params.get("Param3", ""),
                        "printer_name": params.get("Param5", ""),
                        "pages": max(1, int(params.get("Param8") or 1)),
                        "submitted_at": time_created,
                        "job_status": "SPOOLER_DELIVERED",
                        "status_message": "Windows PrintService Event 307: spooler delivered document to printer port (not physical paper confirmation)",
                    }
                )
            elif event_id == 308:
                events.append(
                    {
                        "event_id": 308,
                        "record_id": rec_id,
                        "windows_job_id": win_job_id,
                        "document_title": params.get("Param2", ""),
                        "windows_user": params.get("Param3", ""),
                        "printer_name": params.get("Param5", ""),
                        "pages": 1,
                        "submitted_at": time_created,
                        "job_status": "CANCELLED",
                        "status_message": "Windows PrintService Event 308: print job deleted/cancelled in spooler",
                    }
                )
            elif event_id in (372, 808):
                printer_val = params.get("Param4", "") if event_id == 372 else params.get("Param3", "")
                err_code = params.get("Param7", "")
                events.append(
                    {
                        "event_id": event_id,
                        "record_id": rec_id,
                        "windows_job_id": win_job_id,
                        "document_title": params.get("Param2", ""),
                        "windows_user": params.get("Param3", ""),
                        "printer_name": printer_val,
                        "pages": 1,
                        "submitted_at": time_created,
                        "job_status": "FAILED",
                        "status_message": f"Windows PrintService Event {event_id}: spooler print failure (code={err_code or 'unknown'})",
                    }
                )
        except Exception:
            continue

    return events, max_rec


def build_dedupe_key(host_name: str, printer_name: str, windows_job_id: int, submitted_at: str) -> str:
    entry_date = to_ist_date_string(submitted_at)
    return f"SPOOL:{host_name.strip().lower()}:{printer_name.strip().lower()}:{int(windows_job_id)}:{entry_date}"


class UniversalSpoolerMonitor:
    """
    Passive, duplicate-proof Windows Print Spooler & PrintService Event Log monitor.
    Tracks all print jobs on mapped printers regardless of which Windows app sent them.
    """

    def __init__(
        self,
        agent_id: str,
        get_monitored_printers_fn: Callable[[], list[str]],
        post_jobs_fn: Callable[[str, dict[str, Any]], bool],
        is_aviraj_dispatched_fn: Callable[[str, int, str], tuple[bool, str | None]],
        on_local_spooler_delivered_fn: Callable[[str, int], None] | None = None,
        enum_jobs_fn: Callable[[str], list[dict[str, Any]]] | None = None,
        poll_event_log_fn: Callable[[int], tuple[list[dict[str, Any]], int]] | None = None,
        host_name: str | None = None,
        poll_interval_seconds: float = 0.4,
        enable_event_log: bool = True,
    ) -> None:
        self.agent_id = agent_id
        self.host_name = host_name or socket.gethostname()
        self.get_monitored_printers_fn = get_monitored_printers_fn
        self.post_jobs_fn = post_jobs_fn
        self.is_aviraj_dispatched_fn = is_aviraj_dispatched_fn
        self.on_local_spooler_delivered_fn = on_local_spooler_delivered_fn
        self.enum_jobs_fn = enum_jobs_fn or default_windows_enum_jobs_level2
        self.poll_event_log_fn = poll_event_log_fn or default_windows_poll_print_event_log
        self.poll_interval_seconds = max(0.2, float(poll_interval_seconds))
        self.enable_event_log = bool(enable_event_log)

        self._lock = threading.RLock()
        self._active_jobs: dict[tuple[str, int], dict[str, Any]] = {}
        self._last_sent_fingerprints: dict[str, tuple[Any, ...]] = {}
        self._last_event_record_id: int = 0
        self._last_event_poll_at: float = 0.0
        self.is_running: bool = False
        self.event_log_active: bool = False

    def _is_monitored_printer(self, printer_name: str, monitored_printers: list[str]) -> bool:
        target = (printer_name or "").strip().lower()
        if not target:
            return False
        for mp in monitored_printers:
            if mp and mp.strip().lower() == target:
                return True
        return False

    def _emit_if_changed(self, payloads: list[dict[str, Any]]) -> list[dict[str, Any]]:
        to_send: list[dict[str, Any]] = []
        for p in payloads:
            fp = (
                p["job_status"],
                p["pages_per_copy"],
                p["copies"],
                p["paper_size"],
                p["color_mode"],
                p["duplex_mode"],
                p["capture_source"],
                p["origin_channel"],
            )
            dk = p["dedupe_key"]
            if self._last_sent_fingerprints.get(dk) == fp:
                continue
            self._last_sent_fingerprints[dk] = fp
            to_send.append(p)

        # Keep fingerprint cache bounded
        if len(self._last_sent_fingerprints) > 2000:
            keys = list(self._last_sent_fingerprints.keys())
            for old_k in keys[:500]:
                self._last_sent_fingerprints.pop(old_k, None)

        if to_send:
            self.post_jobs_fn(
                "/spooler-jobs",
                {
                    "agent_id": self.agent_id,
                    "jobs": to_send,
                },
            )
        return to_send

    def poll_once(self, include_event_log: bool = True) -> list[dict[str, Any]]:
        """
        Performs one strictly read-only inspection cycle across all mapped printers
        plus optional PrintService Operational Event Log poll. Returns emitted payloads.
        """
        monitored_printers = [p.strip() for p in self.get_monitored_printers_fn() if p and p.strip()]
        outgoing: list[dict[str, Any]] = []

        with self._lock:
            seen_keys_this_cycle: set[tuple[str, int]] = set()

            for printer_name in monitored_printers:
                printer_key = printer_name.lower()
                try:
                    raw_jobs = self.enum_jobs_fn(printer_name) or []
                except Exception:
                    # Printer or Print Spooler may be temporarily offline/restarting — skip gracefully
                    continue

                for raw in raw_jobs:
                    try:
                        win_job_id = int(raw.get("JobId") or 0)
                    except Exception:
                        continue
                    if win_job_id <= 0:
                        continue

                    track_key = (printer_key, win_job_id)
                    seen_keys_this_cycle.add(track_key)

                    raw_title = str(raw.get("pDocument") or "")
                    sanitized_title = sanitize_document_title(raw_title)
                    win_user = str(raw.get("pUserName") or "").strip()[:80]
                    status_bits = int(raw.get("Status") or 0)
                    p_status_text = str(raw.get("pStatus") or "").strip()
                    dev_props = extract_devmode_properties(raw.get("pDevMode"))

                    raw_total_pages = int(raw.get("TotalPages") or 0)
                    raw_pages_printed = int(raw.get("PagesPrinted") or 0)
                    observed_pages = max(1, raw_total_pages, raw_pages_printed)

                    submitted_iso = _format_submitted_time(raw.get("Submitted"))
                    is_aviraj, linked_code = self.is_aviraj_dispatched_fn(
                        printer_name, win_job_id, raw_title
                    )
                    origin_channel = "AVIRAJ_AGENT" if is_aviraj else "EXTERNAL_APP"

                    existing = self._active_jobs.get(track_key)
                    if existing is None:
                        dedupe_key = build_dedupe_key(
                            self.host_name, printer_name, win_job_id, submitted_iso
                        )
                        existing = {
                            "dedupe_key": dedupe_key,
                            "host_name": self.host_name,
                            "windows_job_id": win_job_id,
                            "printer_name": printer_name,
                            "origin_channel": origin_channel,
                            "linked_aviraj_job_code": linked_code,
                            "source_app": detect_source_application(sanitized_title),
                            "document_title": sanitized_title,
                            "windows_user": win_user,
                            "submitted_at": submitted_iso,
                            "pages_per_copy": observed_pages,
                            "copies": dev_props["copies"],
                            "paper_size": dev_props["paper_size"],
                            "color_mode": dev_props["color_mode"],
                            "duplex_mode": dev_props["duplex_mode"],
                            "job_status": "SPOOLER_SUBMITTED",
                            "capture_source": "SPOOLER_POLL",
                            "status_message": "Observed in Windows Print Spooler",
                        }
                        self._active_jobs[track_key] = existing
                    else:
                        # Enrich with maximum observed pages / DEVMODE properties
                        if sanitized_title and not existing["document_title"]:
                            existing["document_title"] = sanitized_title
                            existing["source_app"] = detect_source_application(sanitized_title)
                        if origin_channel == "AVIRAJ_AGENT":
                            existing["origin_channel"] = "AVIRAJ_AGENT"
                            if linked_code:
                                existing["linked_aviraj_job_code"] = linked_code
                        existing["pages_per_copy"] = max(existing["pages_per_copy"], observed_pages)
                        existing["copies"] = max(existing["copies"], dev_props["copies"])
                        if dev_props["paper_size"] != "UNKNOWN":
                            existing["paper_size"] = dev_props["paper_size"]
                        if dev_props["color_mode"] != "UNKNOWN":
                            existing["color_mode"] = dev_props["color_mode"]
                        if dev_props["duplex_mode"] == "DUPLEX":
                            existing["duplex_mode"] = "DUPLEX"

                    # Inspect Windows Spooler status flags (never pause or alter)
                    if status_bits & SPOOLER_CANCEL_MASK:
                        existing["job_status"] = "CANCELLED"
                        existing["status_message"] = (
                            f"Job cancelled/deleted in Windows Spooler ({p_status_text or f'status=0x{status_bits:x}'})"
                        )
                    elif status_bits & SPOOLER_ERROR_MASK:
                        existing["job_status"] = "FAILED"
                        existing["status_message"] = (
                            f"Windows Spooler reported error ({p_status_text or f'status=0x{status_bits:x}'})"
                        )

                    outgoing.append(dict(existing))

            # Jobs that disappeared from the active Windows Spooler queue
            disappeared_keys = [
                k for k in list(self._active_jobs.keys())
                if k not in seen_keys_this_cycle and self._is_monitored_printer(self._active_jobs[k]["printer_name"], monitored_printers)
            ]
            for dk in disappeared_keys:
                finished = self._active_jobs.pop(dk)
                if finished["job_status"] == "SPOOLER_SUBMITTED":
                    finished["job_status"] = "SPOOLER_DELIVERED"
                    finished["status_message"] = (
                        "Windows Spooler finished sending job to printer port (not physical paper confirmation)"
                    )
                    if self.on_local_spooler_delivered_fn and finished["origin_channel"] == "EXTERNAL_APP":
                        try:
                            total_p = int(finished["pages_per_copy"]) * int(finished["copies"])
                            self.on_local_spooler_delivered_fn(finished["printer_name"], total_p)
                        except Exception:
                            pass
                outgoing.append(dict(finished))

            # Optional Windows PrintService Operational Event Log read (captures sub-second fast jobs & 307/308/372)
            if include_event_log and self.enable_event_log:
                try:
                    ev_items, new_rec_id = self.poll_event_log_fn(self._last_event_record_id)
                    self._last_event_record_id = max(self._last_event_record_id, new_rec_id)
                    self.event_log_active = True
                    for ev in ev_items:
                        ev_printer = str(ev.get("printer_name") or "").strip()
                        if not self._is_monitored_printer(ev_printer, monitored_printers):
                            continue
                        ev_job_id = int(ev.get("windows_job_id") or 0)
                        if ev_job_id <= 0:
                            continue
                        raw_ev_title = str(ev.get("document_title") or "")
                        sanitized_ev_title = sanitize_document_title(raw_ev_title)
                        submitted_iso = _format_submitted_time(ev.get("submitted_at"))
                        is_aviraj, linked_code = self.is_aviraj_dispatched_fn(
                            ev_printer, ev_job_id, raw_ev_title
                        )
                        dedupe_key = build_dedupe_key(
                            self.host_name, ev_printer, ev_job_id, submitted_iso
                        )
                        outgoing.append(
                            {
                                "dedupe_key": dedupe_key,
                                "host_name": self.host_name,
                                "windows_job_id": ev_job_id,
                                "printer_name": ev_printer,
                                "origin_channel": "AVIRAJ_AGENT" if is_aviraj else "EXTERNAL_APP",
                                "linked_aviraj_job_code": linked_code,
                                "source_app": detect_source_application(sanitized_ev_title),
                                "document_title": sanitized_ev_title,
                                "windows_user": str(ev.get("windows_user") or "").strip()[:80],
                                "submitted_at": submitted_iso,
                                "pages_per_copy": max(1, int(ev.get("pages") or 1)),
                                "copies": max(1, int(ev.get("copies") or 1)),
                                "paper_size": str(ev.get("paper_size") or "UNKNOWN"),
                                "color_mode": str(ev.get("color_mode") or "UNKNOWN"),
                                "duplex_mode": str(ev.get("duplex_mode") or "SIMPLEX"),
                                "job_status": str(ev.get("job_status") or "SPOOLER_DELIVERED"),
                                "capture_source": "WINDOWS_EVENT_LOG",
                                "status_message": str(ev.get("status_message") or ""),
                            }
                        )
                except Exception:
                    self.event_log_active = False

        return self._emit_if_changed(outgoing)

    def run_loop(self, stop_event: threading.Event) -> None:
        self.is_running = True
        try:
            while not stop_event.is_set():
                now = time.time()
                should_poll_events = (now - self._last_event_poll_at) >= 3.0
                if should_poll_events:
                    self._last_event_poll_at = now
                try:
                    self.poll_once(include_event_log=should_poll_events)
                except Exception as exc:
                    print(f"[Universal Spooler Monitor Warning] {exc}")
                stop_event.wait(self.poll_interval_seconds)
        finally:
            self.is_running = False

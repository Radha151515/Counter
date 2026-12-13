import os
import time
import tempfile
import subprocess
import requests
import win32print
from dotenv import load_dotenv

load_dotenv()

AGENT_API_URL = os.environ["AVIRAJ_AGENT_API_URL"].rstrip("/")
AGENT_TOKEN = os.environ["PRINT_AGENT_TOKEN"]
AGENT_ID = os.environ.get("AGENT_ID", "counter-win10-1")
DEFAULT_PRINTER = os.environ.get("PRINTER_NAME", "Brother DCP-B7640DWB")
EPSON_PVC_PRINTER = os.environ.get("EPSON_PVC_PRINTER_NAME", "EPSON L8050 Series")
EPSON_PVC_PAPER_NAME = os.environ.get("EPSON_PVC_PAPER_NAME", "Card 54 x 86 mm")
EPSON_ALLOW_CUSTOM_FORM_MATCH = os.environ.get("EPSON_ALLOW_CUSTOM_FORM_MATCH", "true").lower() in ("1", "true", "yes")
SUMATRA_PDF = os.environ.get("SUMATRA_PDF_PATH", r"C:\Program Files\SumatraPDF\SumatraPDF.exe")
POLL_SECONDS = int(os.environ.get("POLL_INTERVAL_SECONDS", "3"))

HEADERS = {"x-agent-token": AGENT_TOKEN, "Content-Type": "application/json"}

FORBIDDEN_PVC_PAPERS = {"a4", "a3", "a5", "letter", "legal", "executive", "statement", "tabloid"}


def list_installed_windows_printers() -> list[str]:
    try:
        flags = win32print.PRINTER_ENUM_LOCAL | win32print.PRINTER_ENUM_CONNECTIONS
        printers = win32print.EnumPrinters(flags)
        names: list[str] = []
        for entry in printers:
            # EnumPrinters level 1 returns (flags, description, name, comment)
            name = str(entry[2]).strip()
            if name and name not in names:
                names.append(name)
        return names
    except Exception:
        return []


def check_windows_printer(printer_name: str) -> tuple[bool, str]:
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
            if status & win32print.PRINTER_STATUS_ERROR:
                return False, f"Printer hardware/spooler error (code={status})"
            return True, "Ready"
        finally:
            win32print.ClosePrinter(handle)
    except Exception as exc:
        return False, f"Printer unavailable: {exc}"


def _is_cr80_dimensions_mm(width_mm: float, height_mm: float) -> bool:
    # Accept either 86x54 mm (landscape) or 54x86 mm (portrait form rotated to landscape) within +-2.5 mm tolerance
    landscape_match = abs(width_mm - 86.0) <= 2.5 and abs(height_mm - 54.0) <= 2.5
    portrait_match = abs(width_mm - 54.0) <= 2.5 and abs(height_mm - 86.0) <= 2.5
    return landscape_match or portrait_match


def verify_epson_pvc_driver_and_form(
    printer_name: str,
    expected_paper_name: str,
    allow_a4_fallback: bool = False,
) -> tuple[bool, str, str]:
    """
    Verifies that the installed Epson L8050 printer is ready and has a valid 54x86 mm / CR80 PVC card form.
    NEVER silently falls back to A4 or ordinary paper when allow_a4_fallback is False.
    Returns (ok, verified_form_name, message).
    """
    if not allow_a4_fallback and expected_paper_name.strip().lower() in FORBIDDEN_PVC_PAPERS:
        return (
            False,
            "",
            f"Refused PVC print: EPSON_PVC_PAPER_NAME='{expected_paper_name}' is ordinary paper (A4/Letter). "
            "Configure a 54 x 86 mm PVC ID Card form on Epson L8050 driver — silent A4 fallback is blocked.",
        )

    online, reason = check_windows_printer(printer_name)
    if not online:
        return False, "", f"Epson L8050 unavailable/tray error: {reason}"

    try:
        handle = win32print.OpenPrinter(printer_name)
        try:
            info = win32print.GetPrinter(handle, 2)
            devmode = info.get("pDevMode")
            devmode_form = ""
            if devmode is not None:
                devmode_form = str(getattr(devmode, "FormName", "") or "").strip()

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

                # Windows FORM_INFO_1 Size is in thousandths of a millimeter (microns)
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


def get_active_spooler_jobs(printer_name: str) -> list[dict]:
    handle = win32print.OpenPrinter(printer_name)
    try:
        return win32print.EnumJobs(handle, 0, -1, 1)
    finally:
        win32print.ClosePrinter(handle)


def send_heartbeat(brother_printer: str, epson_pvc_printer: str) -> None:
    brother_online, brother_status = check_windows_printer(brother_printer)
    pvc_online, pvc_status = check_windows_printer(epson_pvc_printer)
    installed = list_installed_windows_printers()

    try:
        requests.post(
            f"{AGENT_API_URL}/heartbeat",
            headers=HEADERS,
            json={
                "agent_id": AGENT_ID,
                "printer_name": brother_printer,
                "printer_online": brother_online,
                "printer_status_text": brother_status,
                "pvc_printer_name": epson_pvc_printer,
                "pvc_printer_online": pvc_online,
                "pvc_printer_status_text": pvc_status,
                "installed_printers": installed,
            },
            timeout=10,
        )
    except Exception as exc:
        print(f"[Heartbeat Warning] {exc}")


def report_status(
    job_id: int,
    order_id: int,
    status: str,
    message: str,
    spooler_job_id: str | None = None,
) -> None:
    requests.post(
        f"{AGENT_API_URL}/jobs/report-status",
        headers=HEADERS,
        json={
            "agent_id": AGENT_ID,
            "job_id": job_id,
            "order_id": order_id,
            "status": status,
            "message": message,
            "spooler_job_id": spooler_job_id,
        },
        timeout=15,
    )


def report_pvc_status(
    pvc_job_id: int,
    spooler_status: str,
    spooler_message: str,
    spooler_job_id: str | None = None,
) -> None:
    requests.post(
        f"{AGENT_API_URL}/pvc-jobs/report-status",
        headers=HEADERS,
        json={
            "agent_id": AGENT_ID,
            "pvc_job_id": pvc_job_id,
            "spooler_status": spooler_status,
            "spooler_message": spooler_message,
            "spooler_job_id": spooler_job_id,
        },
        timeout=15,
    )


def print_pdf_to_brother(
    pdf_path: str,
    printer_name: str,
    copies: int,
    print_mode: str,
    job_id: int,
    order_id: int,
) -> None:
    online, reason = check_windows_printer(printer_name)
    if not online:
        report_status(job_id, order_id, "FAILED", reason)
        return

    if not os.path.exists(SUMATRA_PDF):
        report_status(job_id, order_id, "FAILED", f"SumatraPDF not found at {SUMATRA_PDF}")
        return

    duplex_flag = "duplex" if print_mode.upper() == "DUPLEX" else "simplex"
    print_settings = f"paper=A4,monochrome,{duplex_flag},{copies}x"

    cmd = [
        SUMATRA_PDF,
        "-print-to",
        printer_name,
        "-print-settings",
        print_settings,
        "-silent",
        pdf_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if proc.returncode != 0:
        report_status(job_id, order_id, "FAILED", f"Spooler submission failed: {proc.stderr or proc.stdout}")
        return

    report_status(job_id, order_id, "SPOOLER_SUBMITTED", f"Submitted to Windows Spooler ({print_settings})")

    # Wait up to 45s for the Windows print spooler queue to drain without hardware errors
    deadline = time.time() + 45
    while time.time() < deadline:
        time.sleep(2)
        still_online, status_msg = check_windows_printer(printer_name)
        if not still_online:
            report_status(job_id, order_id, "FAILED", f"Printer error during spooling: {status_msg}")
            return
        active_jobs = get_active_spooler_jobs(printer_name)
        if len(active_jobs) == 0:
            report_status(job_id, order_id, "COMPLETED", f"Windows Spooler confirmed delivery to {printer_name}")
            return

    report_status(job_id, order_id, "SPOOLER_SUBMITTED", "Job still active in Windows Spooler after 45s")


def print_pvc_card_to_epson_l8050(pdf_path: str, job: dict) -> None:
    pvc_job_id = int(job["pvc_job_id"])
    printer_name = str(job.get("assigned_printer") or EPSON_PVC_PRINTER).strip()
    allow_a4_fallback = bool(job.get("allow_a4_fallback", False))
    side = str(job.get("side", "FRONT")).upper()

    if not os.path.exists(SUMATRA_PDF):
        report_pvc_status(pvc_job_id, "FAILED", f"SumatraPDF not found at {SUMATRA_PDF}")
        return

    # Validate Epson L8050 availability & exact 54x86 mm PVC form — NEVER silently fall back to A4
    ok, verified_form, verify_msg = verify_epson_pvc_driver_and_form(
        printer_name=printer_name,
        expected_paper_name=EPSON_PVC_PAPER_NAME,
        allow_a4_fallback=allow_a4_fallback,
    )
    if not ok:
        report_pvc_status(pvc_job_id, "FAILED", verify_msg)
        return

    # Strict 100% scale (noscale), Landscape orientation, Color, Exact verified CR80 card form, 1 copy
    print_settings = f"noscale,landscape,color,paper={verified_form},1x"
    report_pvc_status(
        pvc_job_id,
        "PRINTING",
        f"Sending {side} side (86x54 mm, 300 DPI, 100% scale) to {printer_name} ({verified_form})",
    )

    cmd = [
        SUMATRA_PDF,
        "-print-to",
        printer_name,
        "-print-settings",
        print_settings,
        "-silent",
        pdf_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if proc.returncode != 0:
        report_pvc_status(
            pvc_job_id,
            "FAILED",
            f"Epson L8050 spooler submission failed ({verify_msg}): {proc.stderr or proc.stdout}",
        )
        return

    report_pvc_status(
        pvc_job_id,
        "SPOOLER_SUBMITTED",
        f"Submitted {side} to Windows Spooler ({print_settings}). Ensure Epson ID Card Tray is inserted.",
    )

    # Monitor Windows Spooler queue up to 60s for Epson L8050 hardware/tray errors
    deadline = time.time() + 60
    while time.time() < deadline:
        time.sleep(2)
        still_online, status_msg = check_windows_printer(printer_name)
        if not still_online:
            report_pvc_status(pvc_job_id, "FAILED", f"Epson L8050 tray/printer error during spooling: {status_msg}")
            return
        active_jobs = get_active_spooler_jobs(printer_name)
        if len(active_jobs) == 0:
            # IMPORTANT: Report SPOOLER_DELIVERED only — NEVER claim physical completion!
            # Admin must inspect the physical PVC card and manually flip for Back side.
            report_pvc_status(
                pvc_job_id,
                "SPOOLER_DELIVERED",
                f"Windows Spooler delivered {side} side to {printer_name} (form: {verified_form}, 100% scale). "
                "Awaiting Admin physical card verification.",
            )
            return

    report_pvc_status(
        pvc_job_id,
        "SPOOLER_SUBMITTED",
        f"Job still active in Epson L8050 Windows Spooler after 60s — check Epson ID Card Tray / printer prompt.",
    )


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

    print(
        f"[A4 Job #{job['job_id']}] Order {job['order_code']} | "
        f"{job['copies']}x | {job['print_mode']} -> {job.get('assigned_printer', DEFAULT_PRINTER)}"
    )

    pdf_resp = requests.get(job["pdf_download_url"], timeout=45)
    pdf_resp.raise_for_status()

    with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp:
        tmp.write(pdf_resp.content)
        tmp_path = tmp.name

    try:
        printer_name = job.get("assigned_printer") or DEFAULT_PRINTER
        print_pdf_to_brother(
            tmp_path,
            printer_name=printer_name,
            copies=int(job["copies"]),
            print_mode=str(job.get("print_mode", "SIMPLEX")),
            job_id=int(job["job_id"]),
            order_id=int(job["order_id"]),
        )
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return True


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

    print(
        f"[PVC Job #{job['pvc_job_id']}] {job['job_code']} | {job['doc_type']} ({job['side']}) | "
        f"{job['card_width_mm']}x{job['card_height_mm']}mm @ {job['dpi']}DPI ({job['scale_percent']}%) "
        f"-> {job.get('assigned_printer', EPSON_PVC_PRINTER)}"
    )

    pdf_resp = requests.get(job["pdf_download_url"], timeout=45)
    pdf_resp.raise_for_status()

    with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp:
        tmp.write(pdf_resp.content)
        tmp_path = tmp.name

    try:
        print_pvc_card_to_epson_l8050(tmp_path, job)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return True


def main() -> None:
    print(
        f"[AVIRAJ Print Agent] Started. Polling {AGENT_API_URL} | "
        f"A4 Printer: {DEFAULT_PRINTER} | PVC Printer: {EPSON_PVC_PRINTER} (Form: {EPSON_PVC_PAPER_NAME})"
    )
    last_hb = 0.0

    while True:
        try:
            now = time.time()
            if now - last_hb >= 10:
                send_heartbeat(DEFAULT_PRINTER, EPSON_PVC_PRINTER)
                last_hb = now

            did_a4 = poll_brother_a4_job()
            did_pvc = poll_epson_pvc_job()

            if not did_a4 and not did_pvc:
                time.sleep(POLL_SECONDS)

        except Exception as exc:
            print(f"[AVIRAJ Print Agent Error] {exc}")
            time.sleep(5)


if __name__ == "__main__":
    main()

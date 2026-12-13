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
SUMATRA_PDF = os.environ.get("SUMATRA_PDF_PATH", r"C:\Program Files\SumatraPDF\SumatraPDF.exe")
POLL_SECONDS = int(os.environ.get("POLL_INTERVAL_SECONDS", "3"))

HEADERS = {"x-agent-token": AGENT_TOKEN, "Content-Type": "application/json"}


def check_windows_printer(printer_name: str) -> tuple[bool, str]:
    try:
        handle = win32print.OpenPrinter(printer_name)
        try:
            info = win32print.GetPrinter(handle, 2)
            attrs = info.get("Attributes", 0)
            status = info.get("Status", 0)
            if attrs & win32print.PRINTER_ATTRIBUTE_WORK_OFFLINE:
                return False, "Printer marked Work Offline in Windows"
            if status & (
                win32print.PRINTER_STATUS_OFFLINE
                | win32print.PRINTER_STATUS_ERROR
                | win32print.PRINTER_STATUS_PAPER_JAM
                | win32print.PRINTER_STATUS_PAPER_OUT
            ):
                return False, f"Printer hardware/spooler error (code={status})"
            return True, "Ready"
        finally:
            win32print.ClosePrinter(handle)
    except Exception as exc:
        return False, f"Printer unavailable: {exc}"


def get_active_spooler_jobs(printer_name: str) -> list[dict]:
    handle = win32print.OpenPrinter(printer_name)
    try:
        return win32print.EnumJobs(handle, 0, -1, 1)
    finally:
        win32print.ClosePrinter(handle)


def send_heartbeat(printer_name: str) -> None:
    online, status_text = check_windows_printer(printer_name)
    try:
        requests.post(
            f"{AGENT_API_URL}/heartbeat",
            headers=HEADERS,
            json={
                "agent_id": AGENT_ID,
                "printer_name": printer_name,
                "printer_online": online,
                "printer_status_text": status_text,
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


def main() -> None:
    print(f"[AVIRAJ Print Agent] Started. Polling {AGENT_API_URL} -> Target Printer: {DEFAULT_PRINTER}")
    last_hb = 0.0

    while True:
        try:
            now = time.time()
            if now - last_hb >= 10:
                send_heartbeat(DEFAULT_PRINTER)
                last_hb = now

            resp = requests.post(
                f"{AGENT_API_URL}/jobs/claim-next",
                headers=HEADERS,
                json={"agent_id": AGENT_ID},
                timeout=15,
            )
            resp.raise_for_status()
            job = resp.json().get("job")

            if not job:
                time.sleep(POLL_SECONDS)
                continue

            print(
                f"[Job #{job['job_id']}] Order {job['order_code']} | "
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

        except Exception as exc:
            print(f"[AVIRAJ Print Agent Error] {exc}")
            time.sleep(5)


if __name__ == "__main__":
    main()

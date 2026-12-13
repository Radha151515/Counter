"""
AVIRAJ Counter – Native Windows Background Service Wrapper (pywin32)

Runs the AVIRAJ Universal Print Agent & Spooler Monitor automatically in the
background as a Windows Service (`AVIRAJPrintAgent`) so it starts with Windows,
persists across restarts/logouts, and recovers automatically on failure.

Install / manage using `install_windows_service.bat` (Run as Administrator).
"""

import os
import sys
import threading
from pathlib import Path

# Ensure script directory is on sys.path and working directory points to print-agent
AGENT_DIR = Path(__file__).resolve().parent
if str(AGENT_DIR) not in sys.path:
    sys.path.insert(0, str(AGENT_DIR))
os.chdir(AGENT_DIR)

try:
    import servicemanager  # type: ignore
    import win32event  # type: ignore
    import win32service  # type: ignore
    import win32serviceutil  # type: ignore
except ImportError as exc:
    raise SystemExit(
        "pywin32 service modules are only available on Windows with pywin32 installed."
    ) from exc

import aviraj_print_agent


class AVIRAJPrintAgentService(win32serviceutil.ServiceFramework):
    _svc_name_ = "AVIRAJPrintAgent"
    _svc_display_name_ = "AVIRAJ Universal Print Agent & Spooler Monitor"
    _svc_description_ = (
        "AVIRAJ Counter Local Print Agent: processes verified Brother A4 / Epson L8050 PVC & "
        "Passport print queues and passively monitors all Windows software print jobs for central accounting."
    )

    def __init__(self, args):
        super().__init__(args)
        self.hWaitStop = win32event.CreateEvent(None, 0, 0, None)
        self.stop_event = threading.Event()

    def SvcStop(self):
        self.ReportServiceStatus(win32service.SERVICE_STOP_PENDING)
        self.stop_event.set()
        win32event.SetEvent(self.hWaitStop)

    def SvcDoRun(self):
        servicemanager.LogMsg(
            servicemanager.EVENTLOG_INFORMATION_TYPE,
            servicemanager.PYS_SERVICE_STARTED,
            (self._svc_name_, "AVIRAJ Universal Print Agent & Spooler Monitor started."),
        )
        try:
            aviraj_print_agent.run_agent(
                stop_event=self.stop_event,
                running_as_service=True,
            )
        except Exception as exc:
            servicemanager.LogErrorMsg(f"AVIRAJPrintAgent stopped with error: {exc}")
            raise


if __name__ == "__main__":
    if len(sys.argv) == 1:
        servicemanager.Initialize()
        servicemanager.PrepareToHostSingle(AVIRAJPrintAgentService)
        servicemanager.StartServiceCtrlDispatcher()
    else:
        win32serviceutil.HandleCommandLine(AVIRAJPrintAgentService)

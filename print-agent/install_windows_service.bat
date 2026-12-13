@echo off
REM ============================================================================
REM AVIRAJ Counter - Install Universal Print Agent as Windows Background Service
REM Right-click this file and select "Run as administrator"
REM ============================================================================
setlocal
cd /d "%~dp0"

echo [1/4] Enabling Windows PrintService Operational Event Log (read-only audit for fast jobs)...
wevtutil sl Microsoft-Windows-PrintService/Operational /e:true /ms:33554432

echo [2/4] Installing AVIRAJPrintAgent Windows Service (auto-start with Windows)...
python aviraj_windows_service.py --startup auto install
if errorlevel 1 (
  echo [ERROR] Failed to install Windows Service. Ensure Python + pywin32 are installed and run as Administrator.
  echo         You can also use install_startup_task.bat as an alternative background startup method.
  pause
  exit /b 1
)

echo [3/4] Configuring automatic crash recovery (restart after 5s / 15s / 30s)...
sc failure AVIRAJPrintAgent reset= 86400 actions= restart/5000/restart/15000/restart/30000
sc config AVIRAJPrintAgent start= delayed-auto

echo [4/4] Starting AVIRAJPrintAgent service...
sc start AVIRAJPrintAgent

echo.
echo [SUCCESS] AVIRAJ Universal Print Agent & Spooler Monitor is now running as a Windows Background Service.
echo           Check status anytime with: sc query AVIRAJPrintAgent
pause

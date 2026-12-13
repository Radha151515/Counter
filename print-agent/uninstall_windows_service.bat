@echo off
REM ============================================================================
REM AVIRAJ Counter - Uninstall AVIRAJPrintAgent Windows Service
REM Right-click this file and select "Run as administrator"
REM ============================================================================
setlocal
cd /d "%~dp0"

echo Stopping AVIRAJPrintAgent service...
sc stop AVIRAJPrintAgent >nul 2>&1
timeout /t 3 /nobreak >nul

echo Removing AVIRAJPrintAgent service...
python aviraj_windows_service.py remove
echo Done.
pause

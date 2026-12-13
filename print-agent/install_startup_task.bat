@echo off
REM ============================================================================
REM AVIRAJ Counter - Alternative Background Startup via Windows Task Scheduler
REM Use this if your Python environment prefers Task Scheduler over pywin32 Service.
REM Right-click and select "Run as administrator".
REM ============================================================================
setlocal
cd /d "%~dp0"

echo Enabling Windows PrintService Operational Event Log...
wevtutil sl Microsoft-Windows-PrintService/Operational /e:true /ms:33554432

for /f "delims=" %%i in ('where pythonw 2^>nul') do set "PYW=%%i"
if "%PYW%"=="" set "PYW=python.exe"

echo Registering Windows startup background task "AVIRAJ_Universal_Print_Agent"...
schtasks /Create /F /TN "AVIRAJ_Universal_Print_Agent" /SC ONSTART /RU SYSTEM /RL HIGHEST /TR "\"%PYW%\" \"%~dp0aviraj_print_agent.py\""
schtasks /Run /TN "AVIRAJ_Universal_Print_Agent"

echo [SUCCESS] AVIRAJ Universal Print Agent scheduled to start automatically with Windows.
pause

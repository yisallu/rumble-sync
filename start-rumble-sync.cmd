@echo off
setlocal
cd /d "%~dp0"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\Start-RumbleSync.ps1"
if errorlevel 1 (
  echo.
  echo [Rumble Sync] Startup failed. See the message above or the log in %%TEMP%%.
  pause
  exit /b 1
)

endlocal

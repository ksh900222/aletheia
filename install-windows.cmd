@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1 || (
  echo Install Node.js 22 LTS with npm, then run this file again.
  pause
  exit /b 1
)
call npm ci
if errorlevel 1 goto failed
call npm test
if errorlevel 1 goto failed
echo Installation complete. Use start-windows.cmd to run Aletheia.
pause
exit /b 0
:failed
echo Installation failed. Review the messages above.
pause
exit /b 1

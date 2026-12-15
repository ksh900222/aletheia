@echo off
setlocal
cd /d "%~dp0"
if not defined HOST set "HOST=127.0.0.1"
if "%ALETHEIA_AUTO_UPDATE%"=="1" (
  call npm run update-on-start
  if errorlevel 1 goto failed
)
echo Open http://localhost:3000/ after the server starts.
call npm start
if errorlevel 1 goto failed
exit /b 0
:failed
echo Update or launch failed. Check the output above.
pause
exit /b 1

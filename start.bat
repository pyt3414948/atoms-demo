@echo off
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8

where py >nul 2>nul
if not errorlevel 1 (
  py -3 server.py %*
  goto :eof
)

where python >nul 2>nul
if not errorlevel 1 (
  python server.py %*
  goto :eof
)

echo.
echo Python 3.10 or newer is required to run Atoms Demo.
echo Install it from https://www.python.org/downloads/ and run start.bat again.
echo.
pause

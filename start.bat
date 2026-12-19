@echo off
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

set "BACKEND_DIR=%ROOT%\backend"
set "VENV_PYTHON=%BACKEND_DIR%\.venv\Scripts\python.exe"
set "DIST_INDEX=%ROOT%\frontend\dist\index.html"
set "SERVER_URL=http://127.0.0.1:8000"
set "HEALTH_URL=http://127.0.0.1:8000/api/health"

if not exist "%VENV_PYTHON%" (
    echo [ERROR] Backend virtual environment not found: "%VENV_PYTHON%"
    echo Please run setup.bat first.
    goto :fail
)

if not exist "%DIST_INDEX%" (
    echo [ERROR] Frontend build not found: "%DIST_INDEX%"
    echo Please run setup.bat first.
    goto :fail
)

"%VENV_PYTHON%" -c "import sys,urllib.request; o=urllib.request.build_opener(urllib.request.ProxyHandler({})); r=o.open(sys.argv[1],timeout=1); sys.exit(0 if r.status==200 else 1)" "%HEALTH_URL%" >nul 2>&1
if not errorlevel 1 (
    echo PulseDeck DJ Server is already running at %SERVER_URL%.
    start "" "%SERVER_URL%"
    exit /b 0
)

echo Starting PulseDeck DJ Server (Local + Wi-Fi LAN)...
set "PYTHONPATH=%BACKEND_DIR%"
ver >nul
start "PulseDeck DJ Server" /D "%BACKEND_DIR%" /MIN "%VENV_PYTHON%" -m uvicorn dj_server.app:app --host 0.0.0.0 --port 8000
if errorlevel 1 (
    echo [ERROR] Failed to launch the PulseDeck DJ Server process.
    goto :fail
)

echo Waiting for server to become ready at %HEALTH_URL%...
"%VENV_PYTHON%" -c "import sys,time,urllib.request; o=urllib.request.build_opener(urllib.request.ProxyHandler({})); d=time.time()+45; exec('while time.time()<d:\n try:\n  with o.open(sys.argv[1],timeout=1) as r:\n   if r.status==200: sys.exit(0)\n except Exception:\n  pass\n time.sleep(0.4)'); sys.exit(1)" "%HEALTH_URL%"
if errorlevel 1 (
    echo [ERROR] Timed out waiting for PulseDeck DJ Server at %HEALTH_URL%.
    echo Check whether port 8000 is already in use by another application.
    goto :fail
)

echo.
echo PulseDeck is running!
echo   This laptop : %SERVER_URL%
for /f "delims=" %%I in ('"%VENV_PYTHON%" -c "import socket; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.connect(('8.8.8.8',80)); print(s.getsockname()[0]); s.close()" 2^>nul') do (
    echo   Wi-Fi / LAN : http://%%I:8000
)
echo.
echo Opening %SERVER_URL% in your default browser...
start "" "%SERVER_URL%"
pause
exit /b 0

:fail
echo.
echo Launch failed. See the error message above.
pause
exit /b 1

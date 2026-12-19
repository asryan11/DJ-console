@echo off
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

set "BACKEND_DIR=%ROOT%\backend"
set "FRONTEND_DIR=%ROOT%\frontend"
set "VENV_DIR=%BACKEND_DIR%\.venv"
set "VENV_PYTHON=%VENV_DIR%\Scripts\python.exe"

echo ============================================
echo  PulseDeck DJ Console - First-Time Setup
echo ============================================
echo.

if exist "%VENV_PYTHON%" (
    echo [1/4] Using existing virtual environment at "%VENV_DIR%".
    goto :install_backend
)

echo [1/4] Locating Python 3.12 or 3.11...
set "PY_CMD="
py -3.12 -c "import sys" >nul 2>&1
if not errorlevel 1 set "PY_CMD=py -3.12"
if defined PY_CMD goto :create_venv

py -3.11 -c "import sys" >nul 2>&1
if not errorlevel 1 set "PY_CMD=py -3.11"
if defined PY_CMD goto :create_venv

echo [ERROR] Python 3.12 or 3.11 was not found via the Windows 'py' launcher.
echo Please install Python 3.12 ^(or 3.11^) from https://www.python.org/downloads/
echo and ensure the Python Launcher ^(py^) is installed.
goto :fail

:create_venv
echo [1/4] Creating Python virtual environment using %PY_CMD%...
%PY_CMD% -m venv "%VENV_DIR%"
if errorlevel 1 (
    echo [ERROR] Failed to create virtual environment in "%VENV_DIR%".
    goto :fail
)

:install_backend
echo [2/4] Installing backend dependencies from requirements.txt...
"%VENV_PYTHON%" -m pip install -r "%BACKEND_DIR%\requirements.txt"
if errorlevel 1 (
    echo [ERROR] Failed to install backend Python dependencies.
    goto :fail
)

where npm >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js / npm was not found on PATH.
    echo Please install Node.js LTS from https://nodejs.org/ and re-run setup.bat.
    goto :fail
)

if not exist "%FRONTEND_DIR%\package.json" (
    echo [ERROR] Missing "%FRONTEND_DIR%\package.json".
    goto :fail
)

pushd "%FRONTEND_DIR%"
if errorlevel 1 (
    echo [ERROR] Could not enter frontend directory "%FRONTEND_DIR%".
    goto :fail
)

echo [3/4] Installing frontend dependencies...
call npm install
if errorlevel 1 (
    popd
    echo [ERROR] npm install failed in "%FRONTEND_DIR%".
    goto :fail
)

echo [4/4] Building frontend production bundle...
call npm run build
if errorlevel 1 (
    popd
    echo [ERROR] npm run build failed in "%FRONTEND_DIR%".
    goto :fail
)
popd

if not exist "%FRONTEND_DIR%\dist\index.html" (
    echo [ERROR] Frontend build completed, but "%FRONTEND_DIR%\dist\index.html" was not found.
    goto :fail
)

echo.
echo ============================================
echo  Setup complete! Double-click start.bat to launch.
echo ============================================
pause
exit /b 0

:fail
echo.
echo Setup failed. See the error message above.
pause
exit /b 1

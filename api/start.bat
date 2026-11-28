@echo off
rem ============================================================
rem  api\start.bat - start local FastAPI learning project
rem  First run: create venv, install deps, copy .env template
rem  Local learning only; does NOT touch the live site
rem  NOTE: keep this file ASCII + CRLF, cmd cannot parse LF-only bat
rem ============================================================
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
  echo [1/3] Creating virtual environment...
  python -m venv .venv
  if errorlevel 1 goto :fail
  echo [2/3] Installing dependencies from Tsinghua mirror...
  ".venv\Scripts\python.exe" -m pip config set global.index-url https://pypi.tuna.tsinghua.edu.cn/simple
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
  if errorlevel 1 goto :fail
) else (
  echo [1/3] Virtual environment found.
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo [2/3] .env created from template - edit DB_URL / JWT_SECRET if needed.
) else (
  echo [2/3] .env found.
)

echo [3/3] Starting http://127.0.0.1:8000/docs
echo Press Ctrl+C to stop the server.
".venv\Scripts\python.exe" -m uvicorn app.main:app --reload --port 8000
goto :end

:fail
echo.
echo [ERROR] Setup failed. See messages above.
pause
exit /b 1

:end
pause

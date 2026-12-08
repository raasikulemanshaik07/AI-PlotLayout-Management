@echo off
title AI Plot Layout Management
rem -------------------------------------------------------------
rem  AI Plot Layout v2 – Full-Stack One-Click Start Script
rem  Starts both FastAPI Backend (port 8000) and React/Vite Frontend (port 5173)
rem -------------------------------------------------------------

rem ==== 0. Clean up any lingering background processes on ports ====
echo Cleaning up previous server processes...
taskkill /F /IM uvicorn.exe >NUL 2>&1

rem ==== 1. Start Backend in a dedicated window ==================
echo [1/2] Starting FastAPI Backend...
start "AI Plot Layout - Backend (Port 8000)" cmd /k "cd /d "%~dp0backend" && if exist .venv\Scripts\activate.bat (call .venv\Scripts\activate.bat) && uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload"

rem ==== 2. Wait 3 seconds for backend initialization ===========
timeout /t 3 /nobreak >NUL

rem ==== 3. Start Frontend in a dedicated window =================
echo [2/2] Starting React/Vite Frontend...
start "AI Plot Layout - Frontend (Port 5173)" cmd /k "cd /d "%~dp0frontend" && npm run dev"

rem ==== 4. Wait 2 seconds and open application in browser =======
timeout /t 2 /nobreak >NUL
echo.
echo =============================================================
echo   AI Plot Layout v2 is running!
echo   - Frontend:  http://localhost:5173
echo   - Backend:   http://localhost:8000
echo   - API Docs:  http://localhost:8000/docs
echo =============================================================
echo Opening application in your browser...
start http://localhost:5173

exit /b 0

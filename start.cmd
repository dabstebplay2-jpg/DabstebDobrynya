@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install Node.js 20+ from https://nodejs.org/
    pause
    exit /b 1
)
echo.
echo DabstebDobrynya - local web chat
echo Launching server... URL will appear below.
echo Press Ctrl+C to stop.
echo.
node server.mjs
if errorlevel 1 pause

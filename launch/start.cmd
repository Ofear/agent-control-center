@echo off
title Agent Control Center
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing. Install the LTS version from https://nodejs.org and start this file again.
  pause
  exit /b 1
)
node app\service.mjs %*
pause

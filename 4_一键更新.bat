@echo off
setlocal
chcp 65001 >nul
set "TARGET=%~dp0update.ps1"
if not exist "%TARGET%" set "TARGET=%~dp0..\update.ps1"
if not exist "%TARGET%" set "TARGET=%~dp0..\mc-gemini-companion\update.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TARGET%" %*
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%

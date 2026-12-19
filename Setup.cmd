@echo off
title Verriera Notes - One-Time Setup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%

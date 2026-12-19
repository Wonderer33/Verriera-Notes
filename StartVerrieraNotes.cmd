@echo off
title Verriera Notes - Second Brain Studio
set "ROOT=%~dp0"
set "LOCAL_VENV=%ROOT%.venv\Scripts\python.exe"

if exist "%LOCAL_VENV%" (
  set "VENV_PY=%LOCAL_VENV%"
) else if defined VERRIERA_NOTES_PYTHON (
  set "VENV_PY=%VERRIERA_NOTES_PYTHON%"
) else (
  set "VENV_PY=python"
)

if exist "%ROOT%Verriera Notes.exe" (
  start "" "%ROOT%Verriera Notes.exe"
  exit /b
)
echo Once the server is ready, open http://127.0.0.1:4177 in your browser.
"%VENV_PY%" "%ROOT%server.py"

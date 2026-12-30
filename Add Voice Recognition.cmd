@echo off
title Verriera Notes - Optional speech recognition
echo Quit Verriera Notes first. This optional download needs internet and several hundred MB.
echo With a supported NVIDIA graphics card it downloads about 630 MB more, to transcribe faster.
echo With an AMD graphics card it downloads about 40 MB more, for the same reason.
echo The first transcription also downloads a speech model.
choice /C YN /N /M "Download speech recognition? [Y/N] "
if errorlevel 2 exit /b
"%~dp0python\python.exe" "%~dp0install_voice.py"
pause

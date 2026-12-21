@echo off
rem Double-click to open the bank: checks this computer, sets up what is missing, starts it, opens the browser
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"
pause

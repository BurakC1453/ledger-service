@echo off
rem Double-click to open the TEST bank: made-up people, every password is 1234. Your real bank is not touched.
rem To start it again from zero: close it and delete the folder db\test
set "TEST_BANK=1"
set "PORT=3001"
set "BANK_DB=%~dp0db\test\bank.db"
if not exist "%~dp0db\test" mkdir "%~dp0db\test"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"
pause

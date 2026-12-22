@echo off
rem Double-click to open the TEST bank for phones on your own Wi-Fi at home. Made-up people, every password is 1234.
rem Your real bank is not touched and stays closed for phones. Closing the window closes everything.
rem Switched off for now. To use it again, change off to on in the next line
set "PHONES=off"
if not "%PHONES%"=="on" (
  echo The phone version is switched off for now. Nothing was opened.
  echo To use the test bank on this computer, double-click test-bank.bat
  pause
  exit /b 1
)
set "TEST_BANK=1"
set "WIFI=1"
set "PORT=3001"
set "BANK_DB=%~dp0db\test\bank.db"
set "WIFI_FOLDER=%~dp0db\wifi"
if not exist "%~dp0db\test" mkdir "%~dp0db\test"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1"
pause

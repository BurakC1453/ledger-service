@echo off
rem Double-click or run "db\reset-db.bat" to rebuild bank.db from schema.sql
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0reset-db.ps1"
pause

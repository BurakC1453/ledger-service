# Deletes db\bank.db and builds it again from db\schema.sql: the bank is EMPTY afterwards.
# Easiest: double-click reset-db.bat (it runs this script). Needs only Node.js (start.bat installs it).

$root = Split-Path $PSScriptRoot -Parent
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Node.js is missing. Double-click start.bat first, it sets everything up." -ForegroundColor Red
    exit 1
}
& node (Join-Path $root "tools\build-db.mjs")
if ($LASTEXITCODE -ne 0) { exit 1 }
Write-Host "bank.db rebuilt." -ForegroundColor Green

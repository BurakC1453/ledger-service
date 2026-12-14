# Deletes db\bank.db and rebuilds it from db\schema.sql.
# Easiest: double-click reset-db.bat (it runs this script).

$ErrorActionPreference = "Stop"
$dir    = $PSScriptRoot
$db     = Join-Path $dir "bank.db"
$schema = Join-Path $dir "schema.sql"

$sqlite = (Get-Command sqlite3 -ErrorAction SilentlyContinue).Source
if (-not $sqlite) { $sqlite = "C:\msys64\ucrt64\bin\sqlite3.exe" }

foreach ($f in @($db, "$db-journal", "$db-wal", "$db-shm")) {
    if (Test-Path $f) { Remove-Item $f -Confirm:$false }
}

Get-Content -Raw -Encoding UTF8 $schema | & $sqlite -bail $db
if ($LASTEXITCODE -ne 0) { Write-Host "Schema has an error (see above)." -ForegroundColor Red; exit 1 }

Write-Host "bank.db rebuilt. Tables:" -ForegroundColor Green
& $sqlite $db ".tables"

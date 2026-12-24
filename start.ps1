# Opens the bank on this computer. Easiest: double-click start.bat (it runs this script).
# Checks everything the bank needs, sets up what is missing (asking first before installing Node.js),
# starts the bank and opens it in the browser. Ctrl+C or closing the window stops the bank.

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$port = if ($env:PORT) { $env:PORT } else { "3000" }
$url = "http://127.0.0.1:$port"
Set-Location $root

# NO_BROWSER=1: the bank's own tests start it without opening a browser
# WIFI=1 (phone-test-bank.bat): the bank is open for phones too, and the browser shows how
$wifi = $env:WIFI -eq "1"
$page = if ($wifi) { "$url/phone.html" } else { $url }
function Open-Browser { if (-not $env:NO_BROWSER) { Start-Process $page } }
function Say($text, $color = "Gray") { Write-Host $text -ForegroundColor $color }
function Stop-Here($text) { Say $text Red; exit 1 }

# After an install, this window doesn't know the new programs yet: read the PATH again
function Refresh-Path {
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}

# Node.js LTS with winget, Windows' own installer. Only after the person said yes
function Install-Node($why) {
    Say $why Yellow
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Stop-Here "Please install the LTS version of Node.js from https://nodejs.org, then start this again."
    }
    # Only a typed y or yes installs. No answer at all (nobody at the keyboard) is a no
    $answer = "$(Read-Host "Install Node.js LTS now with winget? (y/n)")".Trim()
    if (@("y", "yes") -notcontains $answer) { Stop-Here "Nothing was installed. Get Node.js LTS from https://nodejs.org, then start this again." }
    # An old Node.js from winget is updated, otherwise it's a new install
    winget upgrade --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements
    if ($LASTEXITCODE -ne 0) { winget install --id OpenJS.NodeJS.LTS --exact --source winget --accept-package-agreements }
    if ($LASTEXITCODE -ne 0) { Stop-Here "The install did not work. Get Node.js LTS from https://nodejs.org, then start this again." }
    Refresh-Path
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Stop-Here "Node.js is installed. Please close this window and double-click start.bat again."
    }
}

Say "Ledger Bank: checking this computer..." Cyan

# Is the bank already open? Then only the browser is needed
try {
    $answer = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 2
    if ($answer.Content -match "Ledger Bank") {
        if ($wifi) {
            try { Invoke-WebRequest "$url/phone-info" -UseBasicParsing -TimeoutSec 2 | Out-Null }
            catch { $closedForPhones = $true }
        }
        if (-not $closedForPhones) { Say "The bank is already running. Opening $page" Green }
        if (-not $closedForPhones) {
            Open-Browser
            exit 0
        }
    }
} catch { }
if ($closedForPhones) { Stop-Here "This bank is already running, but not for phones. Close its other window first, then start this again." }

# Everybody on this Wi-Fi will see the login page, so only a network the person knows. No answer is a no
if ($wifi) {
    Say "Phones on this Wi-Fi will be able to open this bank while this window is open." Yellow
    Say "Only do this at home, never at the university, in a dormitory or in a cafe." Yellow
    $home1 = "$(Read-Host "Is this your own Wi-Fi at home? (y/n)")".Trim()
    if (@("y", "yes") -notcontains $home1) { Stop-Here "Nothing was opened." }
}

# 1. Node.js, new enough
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Install-Node "Node.js is not installed. The bank runs on it."
}
& node tools/check-setup.mjs node
if ($LASTEXITCODE -ne 0) {
    Install-Node "This Node.js is too old for the bank."
    & node tools/check-setup.mjs node
    if ($LASTEXITCODE -ne 0) { Stop-Here "Node.js is still too old. Please close this window and start again." }
}

# 2. Express (needs the internet the first time)
if (-not (Test-Path (Join-Path $root "node_modules\express\package.json"))) {
    Say "Installing the bank's parts (npm install)..." Yellow
    & npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Stop-Here "npm install did not work. Is the internet on?" }
}

# 3. The bank. Only made when there is none: an existing bank is never emptied
& node tools/build-db.mjs --if-missing
if ($LASTEXITCODE -ne 0) { Stop-Here "The bank could not be built (see above)." }

# An older bank gets the new tables, after a backup. Nothing in it is lost
& node tools/upgrade-db.mjs
if ($LASTEXITCODE -ne 0) { Stop-Here "The bank could not be upgraded (see above). Nothing was changed." }

# The night: the check, the books, the seal and today's backup, with that seal in it. A damaged bank stays closed,
# after any other mistake it opens anyway. The test bank needs none
if ($env:TEST_BANK -ne "1") {
    & node tools/night.mjs
    if ($LASTEXITCODE -eq 2) { Stop-Here "The bank stays closed." }
    if ($LASTEXITCODE -ne 0) { Say "The check of today did not work (see above). The bank opens anyway." Yellow }
}

# The test bank (test-bank.bat) gets made-up people, once
if ($env:TEST_BANK -eq "1") {
    & node tools/fill-test-bank.mjs
    if ($LASTEXITCODE -ne 0) { Stop-Here "The test bank could not be filled (see above). Close it, delete the folder db\test and start this again." }
}

# 4. Everything together
Say ""
& node tools/check-setup.mjs
if ($LASTEXITCODE -ne 0) { Stop-Here "Fix the NO lines above, then start this again." }

# 5. Start the bank, wait until it answers, open the browser
Say ""
Say "Starting the bank. Keep this window open, Ctrl+C stops it." Cyan
$server = Start-Process node -ArgumentList "src/server.mjs" -NoNewWindow -PassThru
Say "(the bank runs as process $($server.Id))"
for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 200
    if ($server.HasExited) { Stop-Here "The bank stopped right away (see above). Is port $port used by another program?" }
    try { Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 1 | Out-Null; break } catch { }
}
Open-Browser
$server.WaitForExit()

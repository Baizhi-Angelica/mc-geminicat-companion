#Requires -Version 5.1
param([switch]$Background)
. (Join-Path $PSScriptRoot 'start_all.ps1')
Initialize-CompanionRuntime
$env:PATH = "$env:LOCALAPPDATA\agy\bin;$env:APPDATA\npm;$env:PATH"
$botDir = Join-Path $PSScriptRoot "bot"
$entry = Join-Path $botDir 'src\index.js'
Write-Host "Starting Bot (control port $env:BOT_CONTROL_PORT)"
if ($Background) {
    Start-Process node -WorkingDirectory $botDir -ArgumentList ('"{0}"' -f $entry) -WindowStyle Hidden -PassThru
} else {
    Set-Location -LiteralPath $botDir
    & node $entry
    exit $LASTEXITCODE
}

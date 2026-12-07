#Requires -Version 5.1
$ErrorActionPreference = "Stop"
Write-Host "=== Launching Gatekeeper + Bot ===" -ForegroundColor Cyan
$gkScript = Join-Path $PSScriptRoot "start_gatekeeper.ps1"
$botScript = Join-Path $PSScriptRoot "start_bot.ps1"

Start-Process powershell -ArgumentList "-NoExit", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$gkScript`""

Write-Host "Waiting for Gatekeeper /health ..." -ForegroundColor Yellow
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    try {
        $h = Invoke-RestMethod -Uri "http://127.0.0.1:8765/health" -TimeoutSec 2
        if ($h.ok) {
            Write-Host "Gatekeeper ready! model_loaded=$($h.model_loaded)" -ForegroundColor Green
            $ready = $true
            break
        }
    } catch {}
}
if (-not $ready) {
    Write-Warning "Gatekeeper did not respond in time; starting Bot anyway (fallback mode)."
}

Start-Process powershell -ArgumentList "-NoExit", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$botScript`""

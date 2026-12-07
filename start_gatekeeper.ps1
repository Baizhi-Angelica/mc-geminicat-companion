#Requires -Version 5.1
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$gkDir = Join-Path $PSScriptRoot "gatekeeper"
Set-Location $gkDir
Write-Host "=== Starting MC Gemini Gatekeeper (127.0.0.1:8765) ===" -ForegroundColor Cyan
& (Join-Path $gkDir ".venv\Scripts\python.exe") -m uvicorn server:app --host 127.0.0.1 --port 8765

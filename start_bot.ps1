#Requires -Version 5.1
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$env:PATH = "$env:LOCALAPPDATA\agy\bin;$env:APPDATA\npm;$env:PATH"
$botDir = Join-Path $PSScriptRoot "bot"
Set-Location $botDir
Write-Host "=== Starting MC Gemini Companion Bot ===" -ForegroundColor Cyan
node src/index.js

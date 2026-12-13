#Requires -Version 5.1
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$Host.UI.RawUI.WindowTitle = "MC Gemini Companion 一键启动器"

. (Join-Path $PSScriptRoot 'start_all.ps1')
Initialize-CompanionRuntime
$paperDir = Get-CompanionPaperDirectory
$paperScript = Join-Path $paperDir 'start_paper_server.ps1'
$props = Join-Path $paperDir 'server.properties'
if (!(Test-Path -LiteralPath $props)) { throw "Missing $props" }
$paperPort = 25565
foreach ($line in [IO.File]::ReadAllLines($props)) {
    if ($line -match '^server-port=(\d+)') { $paperPort = [int]$Matches[1] }
}
if ($paperPort -ne [int]$env:MC_PORT) { throw 'MC_PORT does not match the selected Paper server.properties' }

Write-Host "=================================================" -ForegroundColor Magenta
Write-Host "   MC 1.21.11 私服 + Gatekeeper + 猫猫 Bot 启动中" -ForegroundColor Magenta
Write-Host "=================================================" -ForegroundColor Magenta

# 保护千年村庄自定义方块 (note_block)：确保 Paper 全局禁用音符盒邻居更新
$paperGlobalYml = Join-Path $paperDir "config\paper-global.yml"
if (Test-Path $paperGlobalYml) {
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    $ymlContent = [System.IO.File]::ReadAllText($paperGlobalYml, $utf8NoBom)
    if ($ymlContent -match '(?m)^(\s*disable-noteblock-updates:\s*)false\b') {
        $updatedYml = [System.Text.RegularExpressions.Regex]::Replace(
            $ymlContent,
            '(?m)^(\s*disable-noteblock-updates:\s*)false\b',
            '${1}true'
        )
        [System.IO.File]::WriteAllText($paperGlobalYml, $updatedYml, $utf8NoBom)
        Write-Host "[配置保护] 已将 paper-global.yml 中 disable-noteblock-updates 修正为 true (保护千年村庄自定义方块)" -ForegroundColor Green
    }
}

if (!(Test-CompanionPort $env:MC_HOST $env:MC_PORT)) {
    if (!(Test-Path -LiteralPath $paperScript)) { throw "Missing $paperScript" }
    $paper = Start-Process powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $paperScript) -WorkingDirectory $paperDir -WindowStyle Hidden -PassThru
    Set-CompanionProcessRecord 'paper' $paper $env:MC_PORT
}

Start-CompanionStack -WaitForPaper
Write-Host "Paper ($($env:MC_HOST):$env:MC_PORT) 与猫猫 Bot 已就绪。" -ForegroundColor Green

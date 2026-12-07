#Requires -Version 5.1
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()

$panelDir = Join-Path $PSScriptRoot "panel"
$panelServer = Join-Path $panelDir "server.js"
$url = "http://127.0.0.1:8780"

function Test-PanelUp {
    try {
        $c = New-Object System.Net.Sockets.TcpClient
        $ar = $c.BeginConnect("127.0.0.1", 8780, $null, $null)
        $ok = $ar.AsyncWaitHandle.WaitOne(350, $false)
        if ($ok) { $c.EndConnect($ar); $c.Close(); return $true }
        $c.Close()
        return $false
    } catch { return $false }
}

if (-not (Test-PanelUp)) {
    Write-Host "Starting GeminiCat Control Panel server (127.0.0.1:8780)..." -ForegroundColor Cyan
    Start-Process -FilePath "node" -ArgumentList "`"$panelServer`"" -WorkingDirectory $panelDir -WindowStyle Hidden
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 250
        if (Test-PanelUp) { break }
    }
}

# 优先用 Edge / Chrome 独立桌面应用窗口 (--app) 打开，无地址栏像原生桌面软件一样清爽
$browsers = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"
)
$appBrowser = $browsers | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if ($appBrowser) {
    Start-Process -FilePath $appBrowser -ArgumentList "--app=$url", "--window-size=1280,840"
} else {
    Start-Process $url
}

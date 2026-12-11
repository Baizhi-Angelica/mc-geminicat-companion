#Requires -Version 5.1
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()

$panelDir = Join-Path $PSScriptRoot "panel"
$panelServer = Join-Path $panelDir "server.js"
$dataDir = Join-Path $PSScriptRoot "data"
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$panelErrLog = Join-Path $dataDir "panel_stderr.log"

$panelPort = 8780
$envFile = Join-Path $PSScriptRoot ".env"
if (Test-Path $envFile) {
    Get-Content $envFile -ErrorAction SilentlyContinue | ForEach-Object {
        if ($_ -match '^\s*PANEL_PORT\s*=\s*(\d+)') {
            $parsedPort = [int]$Matches[1]
            if ($parsedPort -gt 0 -and $parsedPort -le 65535) {
                $panelPort = $parsedPort
            }
        }
    }
}
$url = "http://127.0.0.1:$panelPort"

function Test-PanelUp {
    $c = $null
    try {
        $c = New-Object System.Net.Sockets.TcpClient
        $ar = $c.BeginConnect("127.0.0.1", $panelPort, $null, $null)
        $ok = $ar.AsyncWaitHandle.WaitOne(350, $false)
        if ($ok) { $c.EndConnect($ar); return $true }
        return $false
    } catch {
        return $false
    } finally {
        if ($c) { try { $c.Close() } catch {} }
    }
}

$panelUp = Test-PanelUp
if (-not $panelUp) {
    Write-Host "Starting GeminiCat Control Panel server (127.0.0.1:$panelPort)..." -ForegroundColor Cyan
    Start-Process -FilePath "node" -ArgumentList "`"$panelServer`"" -WorkingDirectory $panelDir -WindowStyle Hidden -RedirectStandardError $panelErrLog
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 250
        if (Test-PanelUp) {
            $panelUp = $true
            break
        }
    }
}

if (-not $panelUp) {
    Write-Host "控制面板后端启动超时 (127.0.0.1:$panelPort)，请检查错误日志: $panelErrLog" -ForegroundColor Red
    exit 1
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

#Requires -Version 5.1
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$Host.UI.RawUI.WindowTitle = "MC Gemini Companion 一键启动器"

$companionRoot = Split-Path -Parent $PSScriptRoot
# 同时兼容仓库内子目录布局 (.\paper_server_1.21.11) 与同级目录布局 (..\paper_server_1.21.11)
$paperDir = Join-Path $PSScriptRoot "paper_server_1.21.11"
if (-not (Test-Path $paperDir)) {
    $paperDir = Join-Path $companionRoot "paper_server_1.21.11"
}
$botProjDir = $PSScriptRoot
$dataDir = Join-Path $botProjDir "data"
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

function Test-TcpPort($HostName, $Port) {
    $c = $null
    try {
        $c = New-Object System.Net.Sockets.TcpClient
        $ar = $c.BeginConnect($HostName, $Port, $null, $null)
        $ok = $ar.AsyncWaitHandle.WaitOne(500, $false)
        if ($ok) { $c.EndConnect($ar); return $true }
        return $false
    } catch {
        return $false
    } finally {
        if ($c) { try { $c.Close() } catch {} }
    }
}

$repoPattern = [regex]::Escape($PSScriptRoot)
$pidFilePath = Join-Path $dataDir "running_pids.json"
$existingPids = @{ paper = $null; gatekeeper = $null; bot = $null }
if (Test-Path $pidFilePath) {
    try {
        $loaded = Get-Content $pidFilePath -Raw | ConvertFrom-Json
        if ($loaded.paper) { $existingPids.paper = $loaded.paper }
        if ($loaded.gatekeeper) { $existingPids.gatekeeper = $loaded.gatekeeper }
        if ($loaded.bot) { $existingPids.bot = $loaded.bot }
    } catch {}
}
$pids = @{ paper = $null; gatekeeper = $null; bot = $null }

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

# 1. 启动 Paper 1.21.11 私服
if (Test-TcpPort "127.0.0.1" 25565) {
    Write-Host "[1/3] Paper 1.21.11 私服已在运行 (127.0.0.1:25565)" -ForegroundColor Green
    $pids.paper = $existingPids.paper
} else {
    Write-Host "[1/3] 正在启动 Paper 1.21.11 私服 (Java 21, 2G-4G)..." -ForegroundColor Yellow
    $paperScript = Join-Path $paperDir "start_paper_server.ps1"
    $paperScriptEsc = $paperScript -replace "'", "''"
    $p1 = Start-Process powershell -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "`$Host.UI.RawUI.WindowTitle='Paper 1.21.11 私服'; & '$paperScriptEsc'" -WindowStyle Minimized -PassThru
    $pids.paper = $p1.Id
}

# 2. 启动 Gatekeeper (MediaPipe 1.3.0 CPU)
$gkReady = $false
try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:8765/health" -TimeoutSec 1
    if ($h.ok) { $gkReady = $true }
} catch {}

if ($gkReady) {
    Write-Host "[2/3] Gatekeeper 门控服务已在运行 (127.0.0.1:8765)" -ForegroundColor Green
    $pids.gatekeeper = $existingPids.gatekeeper
} else {
    Write-Host "[2/3] 正在启动 Gatekeeper 本地门控 (MediaPipe CPU)..." -ForegroundColor Yellow
    $gkScript = Join-Path $botProjDir "start_gatekeeper.ps1"
    $gkScriptEsc = $gkScript -replace "'", "''"
    $p2 = Start-Process powershell -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "`$Host.UI.RawUI.WindowTitle='MC Gatekeeper (MediaPipe)'; & '$gkScriptEsc'" -WindowStyle Minimized -PassThru
    $pids.gatekeeper = $p2.Id
}

# 等待 Gatekeeper 与 Paper 双双就绪
Write-Host "`n等待 Gatekeeper 与 Paper 私服就绪..." -ForegroundColor Cyan
$paperUp = $false
for ($i = 0; $i -lt 90; $i++) {
    if (-not $gkReady) {
        try {
            $h = Invoke-RestMethod -Uri "http://127.0.0.1:8765/health" -TimeoutSec 1
            if ($h.ok) {
                $gkReady = $true
                Write-Host "  [OK] Gatekeeper 已就绪 (model_loaded=$($h.model_loaded))" -ForegroundColor Green
            }
        } catch {}
    }
    if (-not $paperUp) {
        if (Test-TcpPort "127.0.0.1" 25565) {
            $paperUp = $true
            Write-Host "  [OK] Paper 1.21.11 私服已开放端口 25565" -ForegroundColor Green
        }
    }
    if ($gkReady -and $paperUp) { break }
    Start-Sleep -Seconds 1
}

if (-not $paperUp) {
    Write-Warning "Paper 私服启动耗时较长，请检查任务栏最小化的 Paper 窗口日志。"
} else {
    # 给插件收尾留 2 秒再让猫猫进服
    Start-Sleep -Seconds 2
}

# 3. 启动 GeminiCat Bot（先清理可能残留的旧 Bot 进程避免重复上线）
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match $repoPattern -and $_.CommandLine -match 'src[\\/]index\.js' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Write-Host "[3/3] 正在启动 GeminiCat 猫猫 Bot 进服..." -ForegroundColor Yellow
$botScript = Join-Path $botProjDir "start_bot.ps1"
$botScriptEsc = $botScript -replace "'", "''"
$p3 = Start-Process powershell -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "`$Host.UI.RawUI.WindowTitle='GeminiCat 猫猫 Bot'; & '$botScriptEsc'" -PassThru
$pids.bot = $p3.Id

$pids | ConvertTo-Json | Set-Content $pidFilePath -Encoding UTF8

Write-Host "`n=================================================" -ForegroundColor Green
Write-Host "  全部就绪！现在打开旁边的 2_HMCL-*.exe 进服吧~" -ForegroundColor Green
Write-Host "  多人游戏列表已预设好：GeminiCat 猫猫陪伴私服 (127.0.0.1)" -ForegroundColor Cyan
Write-Host "  不玩时双击 3_一键关闭全部.bat 即可安全存档关服！" -ForegroundColor DarkGray
Write-Host "=================================================" -ForegroundColor Green
Start-Sleep -Seconds 4

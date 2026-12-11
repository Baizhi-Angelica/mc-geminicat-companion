#Requires -Version 5.1
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$Host.UI.RawUI.WindowTitle = "MC Gemini Companion 一键安全关闭"
$companionRoot = Split-Path -Parent $PSScriptRoot
$gkPy = Join-Path $PSScriptRoot "gatekeeper\.venv\Scripts\python.exe"

Write-Host "=== 正在安全关闭猫猫 Bot、Gatekeeper 与 Paper 私服 ===" -ForegroundColor Cyan

# 1. 先停 Bot (node src/index.js)
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'src[\\/]index\.js' } |
    ForEach-Object {
        Write-Host "停止 GeminiCat Bot (PID=$($_.ProcessId))..." -ForegroundColor Yellow
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }

# 2. 停 Gatekeeper (uvicorn server:app --port 8765)
Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'uvicorn.*8765' } |
    ForEach-Object {
        Write-Host "停止 Gatekeeper (PID=$($_.ProcessId))..." -ForegroundColor Yellow
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }

# 3. 通过本地 RCON 发送 save-all + stop 安全保存世界并关服（自动读取 server.properties 的端口与密码）
$rconPort = 25575
$rconPass = "mc_local_stop_2026"
$serverPropsCandidates = @(
    (Join-Path $PSScriptRoot "paper_server_1.21.11\server.properties"),
    (Join-Path $companionRoot "paper_server_1.21.11\server.properties")
)
foreach ($sp in $serverPropsCandidates) {
    if (Test-Path $sp) {
        Get-Content $sp -ErrorAction SilentlyContinue | ForEach-Object {
            if ($_ -match '^rcon\.port=(\d+)') { $rconPort = [int]$Matches[1] }
            elseif ($_ -match '^rcon\.password=(.+)$') { $rconPass = $Matches[1].Trim() }
        }
        break
    }
}

$pyBin = if (Test-Path $gkPy) { $gkPy } else { (Get-Command python -ErrorAction SilentlyContinue).Source }
if ($pyBin) {
    Write-Host "向 Paper 1.21.11 发送安全存档与关服指令 (save-all & stop, port=$rconPort)..." -ForegroundColor Yellow
    & $pyBin -c @"
import socket, struct, time

def rcon_send(sock, req_id, req_type, payload):
    data = struct.pack('<ii', req_id, req_type) + payload.encode('utf-8') + b'\x00\x00'
    sock.sendall(struct.pack('<i', len(data)) + data)
    raw_len = sock.recv(4)
    if len(raw_len) < 4:
        return ''
    length = struct.unpack('<i', raw_len)[0]
    buf = b''
    while len(buf) < length:
        chunk = sock.recv(length - len(buf))
        if not chunk:
            break
        buf += chunk
    return buf[8:-2].decode('utf-8', errors='ignore')

try:
    s = socket.create_connection(('127.0.0.1', int('$rconPort')), timeout=3)
    s.settimeout(3)
    rcon_send(s, 1, 3, '''$rconPass''')
    print('[RCON]', rcon_send(s, 2, 2, 'save-all') or 'save-all sent', flush=True)
    time.sleep(1)
    try:
        print('[RCON]', rcon_send(s, 3, 2, 'stop') or 'stop sent', flush=True)
    except Exception:
        print('[RCON] stop sent (socket closed)', flush=True)
    s.close()
except Exception as e:
    print('[RCON] Paper 可能未运行或未开启 RCON:', e)
"@
}

# 等待 Paper 优雅退出（最多 15 秒），超时后兜底结束残留进程
for ($i = 0; $i -lt 15; $i++) {
    $javaRunning = Get-CimInstance Win32_Process -Filter "Name = 'java.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'paper-1\.21\.11\.jar' }
    if (-not $javaRunning) { break }
    Start-Sleep -Seconds 1
}
$lingeringPaper = Get-CimInstance Win32_Process -Filter "Name = 'java.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'paper-1\.21\.11\.jar' }
if ($lingeringPaper) {
    $lingeringPaper | ForEach-Object {
        Write-Host "Paper 超过 15 秒未退出，强制结束残留进程 (PID=$($_.ProcessId))..." -ForegroundColor Red
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

# 关闭启动器残留的空闲 powershell 窗口（按记录的 PID）
$pidFile = Join-Path $PSScriptRoot "data\running_pids.json"
if (Test-Path $pidFile) {
    try {
        $pids = Get-Content $pidFile -Raw | ConvertFrom-Json
        foreach ($id in @($pids.bot, $pids.gatekeeper, $pids.paper)) {
            if ($id) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
        }
    } catch {}
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}

Write-Host "全部服务已安全存档并关闭！" -ForegroundColor Green
Start-Sleep -Seconds 2

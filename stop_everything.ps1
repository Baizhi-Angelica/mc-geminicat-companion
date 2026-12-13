#Requires -Version 5.1
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$Host.UI.RawUI.WindowTitle = "MC Gemini Companion 一键安全关闭"
. (Join-Path $PSScriptRoot 'start_all.ps1')
Initialize-CompanionRuntime
$paperDir = Get-CompanionPaperDirectory
$paperPattern = [regex]::Escape((Join-Path $paperDir ''))
$gkPy = Join-Path $PSScriptRoot 'gatekeeper\.venv\Scripts\python.exe'
$records = Get-CompanionRecords

# Only stop recorded service processes matching this installation, port and start time.
$bot = Get-CompanionProcess $records 'bot' $env:BOT_CONTROL_PORT (Join-Path $PSScriptRoot 'bot\src\index.js')
if ($bot) { Stop-Process -Id $bot.ProcessId -ErrorAction SilentlyContinue }
$gateEntry = Join-Path $PSScriptRoot 'gatekeeper\server.py'
$gate = Get-CompanionProcess $records 'gatekeeper' $env:GATEKEEPER_PORT $gateEntry
if ($gate) {
    # On Windows a venv redirector can have a second python.exe running the script.
    Get-CimInstance Win32_Process -Filter "ParentProcessId = $($gate.ProcessId) AND Name = 'python.exe'" |
        Where-Object { $_.CommandLine -match [regex]::Escape($gateEntry) } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
    Stop-Process -Id $gate.ProcessId -ErrorAction SilentlyContinue
}

Clear-CompanionProcessRecord 'bot' $records.bot $env:BOT_CONTROL_PORT
Clear-CompanionProcessRecord 'gatekeeper' $records.gatekeeper $env:GATEKEEPER_PORT
$serverProps = Join-Path $paperDir 'server.properties'
if (!(Test-Path -LiteralPath $serverProps)) {
    Write-Warning "No server.properties in $paperDir, skipping Paper."
    return
}
$rconPort = 25575
$rconPass = ''
$paperPort = 25565
foreach ($line in [IO.File]::ReadAllLines($serverProps)) {
    if ($line -match '^server-port=(\d+)') { $paperPort = [int]$Matches[1] }
    elseif ($line -match '^rcon\.port=(\d+)') { $rconPort = [int]$Matches[1] }
    elseif ($line -match '^rcon\.password=(.+)$') { $rconPass = $Matches[1].Trim() }
}
if ($paperPort -ne [int]$env:MC_PORT) { throw 'MC_PORT does not match the selected Paper server.properties' }
$originalRconPort = $env:MC_RCON_PORT
$originalRconPass = $env:MC_RCON_PASS
if ($originalRconPort) { $rconPort = [int]$originalRconPort }
if ($originalRconPass) { $rconPass = $originalRconPass }
if ($rconPort -lt 1 -or $rconPort -gt 65535) { throw 'Invalid RCON port' }

$pyBin = if (Test-Path $gkPy) { $gkPy } else { (Get-Command python -ErrorAction SilentlyContinue).Source }
if ($pyBin) {
    Write-Host "向 Paper 1.21.11 发送安全存档与关服指令 (save-all & stop, port=$rconPort)..." -ForegroundColor Yellow
    $env:MC_RCON_PORT = [string]$rconPort
    $env:MC_RCON_PASS = [string]$rconPass
    try {
        & $pyBin -c @'
import os, socket, struct, time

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
    port = int(os.environ.get('MC_RCON_PORT', '25575'))
    password = os.environ.get('MC_RCON_PASS', '')
    s = socket.create_connection(('127.0.0.1', port), timeout=3)
    s.settimeout(3)
    rcon_send(s, 1, 3, password)
    print('[RCON]', rcon_send(s, 2, 2, 'save-all') or 'save-all sent', flush=True)
    time.sleep(1)
    try:
        print('[RCON]', rcon_send(s, 3, 2, 'stop') or 'stop sent', flush=True)
    except Exception:
        print('[RCON] stop sent (socket closed)', flush=True)
    s.close()
except Exception as e:
    print('[RCON] Paper 可能未运行或未开启 RCON:', e)
'@
    } finally {
        $env:MC_RCON_PORT = $originalRconPort
        $env:MC_RCON_PASS = $originalRconPass
    }
}

# 等待 Paper 优雅退出（最多 15 秒），超时后兜底结束残留进程
for ($i = 0; $i -lt 15; $i++) {
    $javaRunning = Get-CimInstance Win32_Process -Filter "Name = 'java.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'paper-1\.21\.11\.jar' -and $_.CommandLine -match $paperPattern }
    if (-not $javaRunning) { break }
    Start-Sleep -Seconds 1
}
$lingeringPaper = Get-CimInstance Win32_Process -Filter "Name = 'java.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'paper-1\.21\.11\.jar' -and $_.CommandLine -match $paperPattern }
if ($lingeringPaper) {
    $lingeringPaper | ForEach-Object {
        Write-Host "Paper 超过 15 秒未退出，强制结束残留进程 (PID=$($_.ProcessId))..." -ForegroundColor Red
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
}

Clear-CompanionProcessRecord 'paper' $records.paper $env:MC_PORT

Write-Host "全部服务已安全存档并关闭！" -ForegroundColor Green
Start-Sleep -Seconds 2

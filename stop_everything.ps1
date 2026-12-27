#Requires -Version 5.1
param([switch]$ForUpdate)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$Host.UI.RawUI.WindowTitle = "MC Gemini Companion 一键安全关闭"
. (Join-Path $PSScriptRoot 'start_all.ps1')
Initialize-CompanionRuntime
$paperDir = Get-CompanionPaperDirectory
$records = if ($ForUpdate) { [pscustomobject]@{} } else { Get-CompanionRecords }
$stage = 'checking'
function Set-ShutdownStage($Name) {
    $script:stage = $Name
    Write-Host "[shutdown] $Name"
}

function Send-RconPacket($Stream, [int]$Id, [int]$Type, [string]$Text) {
    $target = if ($Stream -is [IO.BinaryWriter]) { $Stream.BaseStream } else { $Stream }
    $bytes = [Text.Encoding]::UTF8.GetBytes($Text)
    $ms = [IO.MemoryStream]::new(14 + $bytes.Length)
    try {
        $bw = [IO.BinaryWriter]::new($ms)
        try {
            $bw.Write([int](10 + $bytes.Length))
            $bw.Write($Id)
            $bw.Write($Type)
            $bw.Write($bytes)
            $bw.Write([int16]0)
            $bw.Flush()
            $packet = $ms.ToArray()
        } finally { $bw.Dispose() }
    } finally { $ms.Dispose() }
    $target.Write($packet, 0, $packet.Length)
    $target.Flush()
}

function Read-RconExact($Stream, [int]$Length) {
    $source = if ($Stream -is [IO.BinaryReader]) { $Stream.BaseStream } else { $Stream }
    $buf = New-Object byte[] $Length
    $offset = 0
    while ($offset -lt $Length) {
        $read = $source.Read($buf, $offset, $Length - $offset)
        if ($read -le 0) { throw 'Incomplete RCON response' }
        $offset += $read
    }
    return ,$buf
}

function Read-RconReply($Stream, [int]$Id, [int]$Type) {
    $header = Read-RconExact $Stream 4
    $size = [BitConverter]::ToInt32($header, 0)
    if ($size -lt 10 -or $size -gt 65536) { throw 'Invalid RCON packet' }
    $body = Read-RconExact $Stream $size
    $request = [BitConverter]::ToInt32($body, 0)
    $kind = [BitConverter]::ToInt32($body, 4)
    if ($request -ne $Id -or $kind -ne $Type) { throw 'RCON authentication or response ID mismatch' }
    if ($body[$size - 2] -ne 0 -or $body[$size - 1] -ne 0) { throw 'Incomplete RCON response' }
    return [Text.Encoding]::UTF8.GetString($body, 8, $size - 10)
}

function Invoke-PaperShutdown($ReadStream, $WriteStream, $Password, $JavaProcess) {
    Set-ShutdownStage 'auth'
    Send-RconPacket $WriteStream 1 3 $Password
    $null = Read-RconReply $ReadStream 1 2
    Set-ShutdownStage 'request_save'
    Send-RconPacket $WriteStream 2 2 'save-all flush'
    Set-ShutdownStage 'waiting_save'
    $reply = Read-RconReply $ReadStream 2 0
    if ($reply -notmatch '(?i)\bSaved the game\b|游戏已保存|已保存游戏' -or $reply -match '(?i)failed|error|失败') {
        throw 'Paper did not acknowledge save-all flush'
    }
    Set-ShutdownStage 'request_stop'
    Send-RconPacket $WriteStream 3 2 'stop'
    # Paper may close RCON during shutdown. Only the verified JVM handle can confirm exit.
    Set-ShutdownStage 'waiting_exit'
    if (!$JavaProcess.WaitForExit(180000)) { throw 'Paper exit timeout' }
    if ($JavaProcess.ExitCode -ne 0) { throw 'Abnormal Paper process exit' }
    Set-ShutdownStage 'paper_exited'
}

function Stop-RecordedService($Name, $Port, $Entry) {
    if ($ForUpdate) {
        # Do not read or clear the runtime ledger during updates. Require both
        # the expected listener and this checkout's absolute entry point.
        if (!(Test-CompanionPort '127.0.0.1' $Port)) { return }
        $owners = @(Get-NetTCPConnection -State Listen -LocalPort $Port |
            Select-Object -ExpandProperty OwningProcess -Unique)
        if ($owners.Count -ne 1) { throw "$Name listener is ambiguous" }
        $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $($owners[0])"
        $pattern = '(?:^|[\s"])' + [regex]::Escape($Entry) + '(?:"|\s|$)'
        if ($proc.Name -ne 'node.exe' -or $proc.CommandLine -notmatch $pattern) { throw "$Name identity mismatch" }
    } else {
        $proc = Get-CompanionProcess $records $Name $Port $Entry
    }
    if ($proc) {
        Stop-Process -Id $proc.ProcessId -ErrorAction Stop
        Wait-Process -Id $proc.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
        if (Get-CompanionProcess $records $Name $Port $Entry) { throw "$Name did not exit" }
    }
    if (Test-CompanionPort '127.0.0.1' $Port) { throw "$Name port still occupied" }
}

try {
    foreach ($key in @('bot','paper')) {
        $port = @{bot=$env:BOT_CONTROL_PORT; paper=$env:MC_PORT}[$key]
        if ($records."$($key)Port" -and $records."$($key)Port" -ne [int]$port) { throw "$key port mismatch" }
    }
    $serverProps = Join-Path $paperDir 'server.properties'
    $paperPort = 25565
    $rconPort = 25575
    $rconPass = ''
    foreach ($line in [IO.File]::ReadAllLines($serverProps)) {
        if ($line -match '^server-port=(\d+)') { $paperPort = [int]$Matches[1] }
        elseif ($line -match '^rcon\.port=(\d+)') { $rconPort = [int]$Matches[1] }
        elseif ($line -match '^rcon\.password=(.+)$') { $rconPass = $Matches[1].Trim() }
    }
    if ($paperPort -ne [int]$env:MC_PORT) { throw 'Paper port mismatch' }
    if ($env:MC_RCON_PORT) { $rconPort = [int]$env:MC_RCON_PORT }
    if ($env:MC_RCON_PASS) { $rconPass = $env:MC_RCON_PASS }
    $paperPattern = [regex]::Escape($paperDir.TrimEnd('\') + '\')
    $java = @(Get-CimInstance Win32_Process -Filter "Name = 'java.exe'" | Where-Object {
        $_.CommandLine -match 'paper-1\.21\.11\.jar' -and $_.CommandLine -match $paperPattern
    })
    $wrapper = Get-CompanionProcess $records 'paper' $paperPort (Join-Path $paperDir 'start_paper_server.ps1')
    if ($java.Count -gt 1) { throw 'Multiple matching JVMs' }
    if (!$java.Count -and ($wrapper -or (Test-CompanionPort '127.0.0.1' $paperPort))) { throw 'Unable to identify Paper JVM' }
    if ($java.Count) {
        $jvm = Get-Process -Id $java[0].ProcessId
        $null = $jvm.Handle
        if (!$rconPass -or $rconPort -lt 1 -or $rconPort -gt 65535) { throw 'Invalid RCON configuration' }
        $listeners = Get-NetTCPConnection -State Listen -LocalPort $rconPort
        if (!($listeners | Where-Object { $_.OwningProcess -eq $jvm.Id })) { throw 'RCON is not owned by this Paper instance' }
    }
    Set-ShutdownStage 'stopping_services'
    Stop-RecordedService 'bot' $env:BOT_CONTROL_PORT (Join-Path $PSScriptRoot 'bot\src\index.js')
    # An older updater stops its own service before pulling. For a manual pull,
    # only stop Python running this checkout's exact legacy entry point. Never
    # trust a stale PID or a different application now using the old port.
    $legacyEntry = [regex]::Escape((Join-Path $PSScriptRoot 'gatekeeper\server.py'))
    $legacyPattern = '^(?:"[^"]*python\.exe"|\S*python\.exe)\s+"?' + $legacyEntry + '"?\s*$'
    foreach ($legacy in Get-CimInstance Win32_Process -Filter "Name = 'python.exe'") {
        if ($legacy.Name -eq 'python.exe' -and $legacy.CommandLine -match $legacyPattern) {
            $running = Get-Process -Id $legacy.ProcessId -ErrorAction SilentlyContinue
            if ($running -and $running.StartTime -eq $legacy.CreationDate) {
                Stop-Process -InputObject $running -ErrorAction Stop
            }
        }
    }
    if ($java.Count) {
        Set-ShutdownStage 'connecting'
        $client = [Net.Sockets.TcpClient]::new()
        try {
            if (!$client.ConnectAsync('127.0.0.1', $rconPort).Wait(5000)) { throw 'RCON connect timeout' }
            $client.ReceiveTimeout = 180000
            $client.SendTimeout = 5000
            $stream = $client.GetStream()
            Invoke-PaperShutdown $stream $stream $rconPass $jvm
        } finally { $client.Dispose() }
    }
    if (Test-CompanionPort '127.0.0.1' $paperPort) { throw 'Paper port still occupied' }
    if ($ForUpdate) {
        Stop-RecordedService 'panel' $env:PANEL_PORT (Join-Path $PSScriptRoot 'panel\server.js')
    } else {
        Clear-CompanionProcessRecord 'bot' $records.bot $env:BOT_CONTROL_PORT
        # Remove only legacy metadata on normal shutdown. Updates never edit the ledger.
        $remaining = Get-CompanionRecords
        if ($remaining.PSObject.Properties['gatekeeper']) {
            foreach ($key in @('gatekeeper','gatekeeperStarted','gatekeeperPort')) {
                $remaining.PSObject.Properties.Remove($key)
            }
            Write-CompanionRecords $remaining
        }
        Clear-CompanionProcessRecord 'paper' $records.paper $env:MC_PORT
    }
    if ($java.Count) { Set-ShutdownStage 'confirmed' }
    else { Set-ShutdownStage 'already_offline' }
} catch {
    Write-Host "[shutdown] pending $stage - $($_.Exception.Message)" -ForegroundColor Red
    Write-Warning 'Shutdown not confirmed. Process records retained. Check Paper before retrying.'
    exit 1
}

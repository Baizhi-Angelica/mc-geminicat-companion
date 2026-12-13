#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

# Also dot-sourced by the individual launchers and the stop script.
function Resolve-CompanionPath([string]$Value) {
    if (![IO.Path]::IsPathRooted($Value)) { $Value = Join-Path $PSScriptRoot $Value }
    return [IO.Path]::GetFullPath($Value)
}

function Initialize-CompanionRuntime {
    $envFile = if ($env:COMPANION_ENV_FILE) { Resolve-CompanionPath $env:COMPANION_ENV_FILE } else { Join-Path $PSScriptRoot '.env' }
    if (Test-Path -LiteralPath $envFile -PathType Leaf) {
        foreach ($line in [IO.File]::ReadAllLines($envFile)) {
            if ($line -match '^\s*(DATA_DIR|PAPER_DIR|PAPER_SERVER_DIR|MC_HOST|MC_PORT|MC_RCON_PORT|GATEKEEPER_HOST|GATEKEEPER_PORT|BOT_CONTROL_PORT|PANEL_PORT)\s*=\s*(.+)$') {
                $key = $Matches[1]
                $value = ($Matches[2] -replace '\s+#.*$', '').Trim().Trim('"', "'")
                if (![Environment]::GetEnvironmentVariable($key)) { [Environment]::SetEnvironmentVariable($key, $value) }
            }
        }
    }
    if (!$env:DATA_DIR) { $env:DATA_DIR = 'data' }
    $env:DATA_DIR = Resolve-CompanionPath $env:DATA_DIR
    if (!$env:MC_HOST) { $env:MC_HOST = '127.0.0.1' }
    if (!$env:GATEKEEPER_HOST) { $env:GATEKEEPER_HOST = '127.0.0.1' }
    $defaults = @{ MC_PORT = 25565; GATEKEEPER_PORT = 8765; BOT_CONTROL_PORT = 8766; PANEL_PORT = 8780 }
    foreach ($key in $defaults.Keys) {
        $port = [Environment]::GetEnvironmentVariable($key)
        if (!$port) { $port = $defaults[$key] }
        if ([int]$port -lt 1 -or [int]$port -gt 65535) { throw "Invalid $key" }
        [Environment]::SetEnvironmentVariable($key, [string][int]$port)
    }
}

function Get-CompanionPaperDirectory {
    if ($env:PAPER_DIR) { return Resolve-CompanionPath $env:PAPER_DIR }
    if ($env:PAPER_SERVER_DIR) { return Resolve-CompanionPath $env:PAPER_SERVER_DIR }
    $local = Join-Path $PSScriptRoot 'paper_server_1.21.11'
    if (Test-Path -LiteralPath (Join-Path $local 'server.properties')) { return $local }
    return Join-Path (Split-Path -Parent $PSScriptRoot) 'paper_server_1.21.11'
}

function Test-CompanionPort($HostName, [int]$Port) {
    $client = [Net.Sockets.TcpClient]::new()
    try { return $client.ConnectAsync($HostName, $Port).Wait(500) -and $client.Connected }
    catch { return $false }
    finally { $client.Dispose() }
}

function Get-CompanionRecords {
    $file = Join-Path $env:DATA_DIR 'running_pids.json'
    if (!(Test-Path -LiteralPath $file)) { return [pscustomobject]@{} }
    return [IO.File]::ReadAllText($file) | ConvertFrom-Json
}

function Write-CompanionRecords($Records) {
    [IO.Directory]::CreateDirectory($env:DATA_DIR) | Out-Null
    $file = Join-Path $env:DATA_DIR 'running_pids.json'
    $temp = "$file.$PID.tmp"
    [IO.File]::WriteAllText($temp, ($Records | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temp -Destination $file -Force
}

function Set-CompanionProcessRecord($Name, $Process, $Port) {
    $records = Get-CompanionRecords
    $records | Add-Member -Force NoteProperty $Name $Process.Id
    $records | Add-Member -Force NoteProperty "$($Name)Port" ([int]$Port)
    $records | Add-Member -Force NoteProperty "$($Name)Started" ([DateTimeOffset]$Process.StartTime).ToUnixTimeMilliseconds()
    Write-CompanionRecords $records
}

function Clear-CompanionProcessRecord($Name, $ProcessId, $Port) {
    if (!$ProcessId) { return }
    $records = Get-CompanionRecords
    if ($records.$Name -ne $ProcessId -or $records."$($Name)Port" -ne [int]$Port) { return }
    foreach ($suffix in @('', 'Port', 'Started')) { $records.PSObject.Properties.Remove("$Name$suffix") }
    if ($records.bot -or $records.gatekeeper -or $records.paper) {
        Write-CompanionRecords $records
    } else {
        Remove-Item -LiteralPath (Join-Path $env:DATA_DIR 'running_pids.json') -Force
    }
}

function Test-CompanionProcess($Records, $Name, $Process, $Port, $Entry) {
    if (!$Process -or !$Records.$Name -or $Process.ProcessId -ne $Records.$Name) { return $false }
    if ($Records."$($Name)Port" -ne [int]$Port) { return $false }
    $started = ([DateTimeOffset]$Process.CreationDate).ToUnixTimeMilliseconds()
    # Node reports process.uptime() relative to initialization, shortly after process creation.
    if ([Math]::Abs($started - [long]$Records."$($Name)Started") -gt 2000) { return $false }
    $expected = @{ bot = 'node.exe'; gatekeeper = 'python.exe'; paper = 'powershell.exe' }
    return $Process.Name -eq $expected[$Name] -and $Process.CommandLine -match ('(?i)(?:^|[\s"])' + [regex]::Escape($Entry) + '(?:"|\s|$)')
}

function Get-CompanionProcess($Records, $Name, $Port, $Entry) {
    $processId = [int]$Records.$Name
    if ($processId -le 0) { return }
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    if (Test-CompanionProcess $Records $Name $proc $Port $Entry) { return $proc }
}

function Test-CompanionGatekeeper {
    try {
        $health = Invoke-RestMethod -Uri "http://$($env:GATEKEEPER_HOST):$($env:GATEKEEPER_PORT)/health" -TimeoutSec 2
        return $health.ok -or $health.status -eq 'degraded'
    } catch { return $false }
}

function Start-CompanionStack([switch]$WaitForPaper) {
    $ready = Test-CompanionGatekeeper
    if (!$ready) {
        if (Test-CompanionPort $env:GATEKEEPER_HOST $env:GATEKEEPER_PORT) {
            throw "Gatekeeper port $env:GATEKEEPER_PORT already in use"
        }
        $gate = & (Join-Path $PSScriptRoot 'start_gatekeeper.ps1') -Background
    }
    $paperUp = !$WaitForPaper
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    while ((!$ready -or !$paperUp) -and [DateTime]::UtcNow -lt $deadline) {
        if (!$ready) {
            if ($gate -and $gate.HasExited) { throw 'Gatekeeper exited during startup' }
            $ready = Test-CompanionGatekeeper
        }
        if (!$paperUp) { $paperUp = Test-CompanionPort $env:MC_HOST $env:MC_PORT }
        if (!$ready -or !$paperUp) { Start-Sleep -Milliseconds 500 }
    }
    if (!$paperUp) { throw "Paper unavailable on port $env:MC_PORT" }
    if (!$ready) { Write-Warning 'Gatekeeper unavailable, starting Bot in fallback mode.' }
    if (Test-CompanionPort '127.0.0.1' $env:BOT_CONTROL_PORT) {
        $records = Get-CompanionRecords
        if (Get-CompanionProcess $records 'bot' $env:BOT_CONTROL_PORT (Join-Path $PSScriptRoot 'bot\src\index.js')) {
            Write-Host 'Bot already running.'
            return
        }
        throw "Bot control port $env:BOT_CONTROL_PORT already in use"
    }
    $bot = & (Join-Path $PSScriptRoot 'start_bot.ps1') -Background
    for ($i = 0; $i -lt 60; $i++) {
        if ($bot.HasExited) { throw "Bot exited during startup (code $($bot.ExitCode))" }
        if ((Test-CompanionPort '127.0.0.1' $env:BOT_CONTROL_PORT) -and (Get-CompanionRecords).bot -eq $bot.Id) {
            Write-Host "Bot control ready on port $env:BOT_CONTROL_PORT (PID $($bot.Id))"
            return
        }
        Start-Sleep -Milliseconds 250
    }
    throw 'Bot control bridge did not become ready in time'
}

if ($MyInvocation.InvocationName -ne '.') {
    Initialize-CompanionRuntime
    Start-CompanionStack
}

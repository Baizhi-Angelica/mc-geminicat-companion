#Requires -Version 5.1
param([switch]$Background)
. (Join-Path $PSScriptRoot 'start_all.ps1')
Initialize-CompanionRuntime
$gkDir = Join-Path $PSScriptRoot "gatekeeper"
$python = Join-Path $gkDir '.venv\Scripts\python.exe'
$entry = Join-Path $gkDir 'server.py'
Write-Host "Starting Gatekeeper ($($env:GATEKEEPER_HOST):$env:GATEKEEPER_PORT)"
if (Test-CompanionPort $env:GATEKEEPER_HOST $env:GATEKEEPER_PORT) { throw 'Gatekeeper port already in use' }
$options = @{ FilePath = $python; WorkingDirectory = $gkDir; ArgumentList = ('"{0}"' -f $entry); PassThru = $true }
if ($Background) { $options.WindowStyle = 'Hidden' } else { $options.NoNewWindow = $true }
$gate = Start-Process @options
Set-CompanionProcessRecord 'gatekeeper' $gate $env:GATEKEEPER_PORT
if ($Background) { return $gate }
$gate.WaitForExit()
Clear-CompanionProcessRecord 'gatekeeper' $gate.Id $env:GATEKEEPER_PORT
exit $gate.ExitCode

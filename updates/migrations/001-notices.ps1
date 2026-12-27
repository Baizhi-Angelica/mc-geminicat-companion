# Register a per-checkout channel for announcements, outside player data.
param([string]$StateDir)
$null = [IO.Directory]::CreateDirectory((Join-Path $StateDir 'notices'))

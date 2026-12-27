#Requires -Version 5.1
param(
    [switch]$SkipStop,
    [switch]$ForceRebuild,
    [switch]$DryRun,
    [string]$Proxy,
    # Internal handoff: both revisions are verified against the local repository.
    [string]$DeployFrom,
    [string]$PreviousHead
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'start_all.ps1')

function Invoke-UpdateGit {
    # Windows PowerShell treats redirected Git progress on stderr as an error.
    $ErrorActionPreference = 'Continue'
    $result = & git.exe --no-optional-locks @args 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Git operation failed' }
    return $result
}

function Format-ShortCommit([string]$Sha) {
    if ($Sha.Length -gt 7) { return $Sha.Substring(0, 7) }
    return $Sha
}

function Get-SettingNamesFromLines($Lines) {
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($line in $Lines) {
        if ($line -cmatch '^\s*(?:export\s+)?([a-zA-Z_][a-zA-Z_0-9]*)\s*=') {
            if ($seen.Add($Matches[1])) { $Matches[1] }
        }
    }
}

function Get-SettingNames($File) {
    if (Test-Path -LiteralPath $File -PathType Leaf) {
        Get-SettingNamesFromLines ([IO.File]::ReadLines($File))
    }
}

function Get-ExampleSettings($Commit) {
    if (Invoke-UpdateGit ls-tree --name-only $Commit -- .env.example) {
        $lines = @(Invoke-UpdateGit show "${Commit}:.env.example")
        Get-SettingNamesFromLines $lines
    }
}

function Get-AddedExampleSettings($BaseCommit, $HeadCommit) {
    # Windows PowerShell decodes native stdout using the console code page.
    $encoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        $oldNames = @(Get-ExampleSettings $BaseCommit)
        $newNames = @(Get-ExampleSettings $HeadCommit)
        $newNames | Where-Object { $_ -cnotin $oldNames }
    } finally {
        [Console]::OutputEncoding = $encoding
    }
}

function Test-ServicesRunning {
    $ports = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
    foreach ($port in @($env:MC_PORT,$env:BOT_CONTROL_PORT,$env:PANEL_PORT)) {
        if ($ports -contains [int]$port) { return $true }
    }
    if (!$DryRun) {
        # Also catch services starting up before their ports become available.
        $entries = @('bot\src\index.js','panel\server.js') |
            ForEach-Object { [regex]::Escape((Join-Path $PSScriptRoot $_)) }
        $paperPattern = [regex]::Escape($paper + '\')
        foreach ($proc in Get-CimInstance Win32_Process -Filter "Name='java.exe' OR Name='python.exe' OR Name='node.exe'") {
            if ((Test-LegacyCompanionProcess $proc) -or $proc.CommandLine -match ($entries -join '|') -or
                ($proc.CommandLine -match $paperPattern -and $proc.CommandLine -match 'paper-1\.21\.11\.jar')) { return $true }
        }
    }
    return $false
}

# Restore the caller's environment even when invoked from an open PowerShell session.
$saved = @{}
foreach ($name in @('HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','DATA_DIR','MC_HOST','PAPER_DIR','PAPER_SERVER_DIR',
    'MC_PORT','MC_RCON_PORT','BOT_CONTROL_PORT','PANEL_PORT')) {
    $saved[$name] = [Environment]::GetEnvironmentVariable($name)
}
Push-Location -LiteralPath $PSScriptRoot
$stage = '检查本地配置和目录'
try {
    Initialize-CompanionRuntime
    $paper = Get-CompanionPaperDirectory
    $inside = Join-Path $PSScriptRoot 'paper_server_1.21.11'
    if (!$env:PAPER_DIR -and !$env:PAPER_SERVER_DIR -and !(Test-Path -LiteralPath $paper) -and
        (Test-Path -LiteralPath $inside -PathType Container)) { $paper = $inside }
    $play = Join-Path $PSScriptRoot '开玩点这里'
    if (!(Test-Path -LiteralPath $play)) { $play = Join-Path (Split-Path $PSScriptRoot) '开玩点这里' }
    if ($DryRun) { Write-Host '【预演】不停止服务、不拉取、不写文件。' -ForegroundColor Cyan }
    Write-Host "私服目录  $paper"
    Write-Host "快捷目录  $play"
    if (!(Test-Path -LiteralPath $paper -PathType Container)) { throw 'Missing Paper' }

    if ($Proxy) {
        Write-Host '使用指定代理'
    } elseif ($env:HTTP_PROXY -or $env:HTTPS_PROXY -or $env:ALL_PROXY) {
        Write-Host '沿用环境变量代理'
    } elseif (Test-CompanionPort '127.0.0.1' 7890) {
        $Proxy = 'http://127.0.0.1:7890'
        Write-Host '检测到本地代理 127.0.0.1:7890'
    } else { Write-Host '未发现代理，使用直连' }
    if ($Proxy) { $env:ALL_PROXY = $env:HTTP_PROXY = $env:HTTPS_PROXY = $Proxy }

    if (!$DeployFrom) {
        $stage = '确认服务已安全关闭，请检查服务进程、端口和 RCON'
        if ($SkipStop) { Write-Warning '已按参数跳过停服，请确保服务处于关闭状态。' }
        elseif (Test-ServicesRunning) {
            Write-Host '检测到服务，需安全存档并停服。'
            if (!$DryRun) {
                & powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\stop_everything.ps1 -ForUpdate
                if ($LASTEXITCODE -ne 0 -or (Test-ServicesRunning)) { throw 'Shutdown unconfirmed' }
            }
        } else { Write-Host '未检测到运行中的服务。' }

    }
    $stage = '检查 Git 工作区'
    $null = Get-Command git.exe -ErrorAction Stop
    $before = Invoke-UpdateGit rev-parse HEAD
    $dirty = Invoke-UpdateGit status --porcelain
    if ($dirty) { Write-Warning '有未提交的本地改动，将保留改动。若发生冲突，请先处理后重试。' }
    $jar = Join-Path $paper 'plugins\GeminiVillageWand.jar'
    $rebuild = $ForceRebuild -or !(Test-Path -LiteralPath $jar -PathType Leaf)
    if ($DryRun) {
        Write-Host "当前版本 $(Format-ShortCommit $before)"
        Write-Host '计划快进拉取 origin/main，刷新 6 个 3D 皮肤覆写文件，按变更更新 npm 依赖。'
        if ($rebuild) { Write-Host '将重编插件。' } else { Write-Host '插件或 CPM 资源变化时重编。' }
    } else {
        $stage = '拉取 main，请检查网络、代理和本地分支是否可以快进'
        # Keep the original baseline across failed deployments so retrying still sees the changes.
        $pending = Invoke-UpdateGit rev-parse --git-path companion-update-pending
        $pending = Resolve-CompanionPath $pending
        $base = $before
        if (Test-Path -LiteralPath $pending) {
            $base = [IO.File]::ReadAllText($pending).Trim()
            if ($base -notmatch '^[0-9a-f]{40,64}$') { throw 'Invalid baseline' }
        }
        if (!$DeployFrom) {
            # Fetch once. Merge exactly the tree checked for reserved paths. A second
            # pull here could install an unchecked commit if main advanced mid-update.
            $null = Invoke-UpdateGit fetch origin main
            $target = Invoke-UpdateGit rev-parse FETCH_HEAD
            $remotePaths = @(Invoke-UpdateGit -c core.quotePath=false ls-tree --name-only $target)
            if ($remotePaths -match '^(\.env|data|models|paper_server_1\.21\.11)$' -or
                (Invoke-UpdateGit ls-tree --name-only $target -- 开玩点这里 gatekeeper/.venv)) {
                $stage = '保护本地数据，远端包含保留路径'
                throw 'Protected path'
            }
            [IO.File]::WriteAllText($pending, $base)
            $null = Invoke-UpdateGit -c merge.autoStash=false merge --ff-only $target
            if ((Invoke-UpdateGit rev-parse HEAD) -ne $target) { throw 'Local checkout ahead of main' }

            # The current PowerShell process still holds the previous functions.
            # Only the fresh process performs deployment and clears the pending file.
            $stage = '运行新版更新脚本'
            $handoff = @('-DeployFrom', $base, '-PreviousHead', $before)
            if ($SkipStop) { $handoff += '-SkipStop' }
            if ($ForceRebuild) { $handoff += '-ForceRebuild' }
            if ($Proxy) { $handoff += @('-Proxy', $Proxy) }
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath @handoff
            exit $LASTEXITCODE
        }
        if (!(Test-Path -LiteralPath $pending) -or $DeployFrom -ne $base -or $PreviousHead -notmatch '^[0-9a-f]{40,64}$') {
            throw 'Invalid handoff'
        }
        $after = $before
        $before = $PreviousHead
        $null = Invoke-UpdateGit merge-base --is-ancestor $base $after
        $null = Invoke-UpdateGit merge-base --is-ancestor $before $after
        $changes = @(Invoke-UpdateGit diff --no-renames --name-only $base $after --)
        if ($before -eq $after) {
            Write-Host "版本 $(Format-ShortCommit $after)（已是最新）"
        } else {
            Write-Host "版本 $(Format-ShortCommit $before) -> $(Format-ShortCommit $after)"
        }

        $stage = '同步 CPM 皮肤，请检查资源和插件目录权限'
        $skins = Join-Path $paper 'plugins\GeminiVillageWand\cpm_skins'
        $null = [IO.Directory]::CreateDirectory($skins)
        $aliases = @{ 'gemini_cat_model.b64' = 'kimono.b64'; 'gemini_cat_starry_dress.b64' = 'starry_dress.b64'; 'gemini_cat_winter_cloak.b64' = 'winter_cloak.b64' }
        foreach ($source in $aliases.Keys) {
            foreach ($target in @($source, $aliases[$source])) {
                Copy-Item -LiteralPath "assets\cpm\$source" -Destination (Join-Path $skins $target) -Force
            }
        }

        $plugin = $bot = '无需更新'
        if ($rebuild -or ($changes -match '^(paper_plugin_wand|assets/cpm)/')) {
            $stage = '编译插件，请检查便携 Java 21 和 Paper libraries'
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\paper_plugin_wand\build_plugin.ps1 -ServerDir $paper
            if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $jar -PathType Leaf)) { throw 'Build failed' }
            $plugin = '已编译部署'
        }
        if ($changes -match '^bot/package(-lock)?\.json$') {
            $stage = '安装 Bot 依赖，请检查 npm 和本地依赖清单'
            if ($dirty -match ' bot/package(-lock)?\.json$') { throw 'Local package changes' }
            Push-Location -LiteralPath bot
            try {
                & npm.cmd install
                if ($LASTEXITCODE -ne 0) { throw 'npm failed' }
                $bot = '已更新'
            } finally { Pop-Location }
        }
    }

    $stage = '只读检查配置项'
    $envFile = if ($env:COMPANION_ENV_FILE) { Resolve-CompanionPath $env:COMPANION_ENV_FILE } else { Join-Path $PSScriptRoot '.env' }
    if (!(Test-Path -LiteralPath $envFile -PathType Leaf)) {
        Write-Host '未检测到 .env，将使用内置默认配置（可在控制面板或参考 .env.example 按需配置）。' -ForegroundColor Yellow
    } elseif (!$DryRun -and $base -ne $after -and ($changes -contains '.env.example')) {
        try {
            $localNames = @(Get-SettingNames $envFile)
            $missing = @(Get-AddedExampleSettings $base $after | Where-Object { $_ -cnotin $localNames })
            if ($missing) {
                Write-Host "本次更新新增以下可选配置项（均有默认值，可在控制面板或 .env 按需调整）：$($missing -join '、')" -ForegroundColor Yellow
            }
        } catch {
            Write-Warning '无法比较配置项，已跳过新增配置提示。'
        }
    }
    if ($DryRun) { Write-Host '预演完成。' -ForegroundColor Green }
    else {
        # Numbered migrations are idempotent. Only mark a step after successful
        # completion so a retry (even to a later main) resumes in order.
        $state = Join-Path (Split-Path -Parent $pending) 'companion-update'
        $scripts = Join-Path $PSScriptRoot 'updates\migrations'
        if (Test-Path -LiteralPath $scripts) {
            $null = [IO.Directory]::CreateDirectory($state)
            foreach ($step in (Get-ChildItem -LiteralPath $scripts -File -Filter '*.ps1' | Sort-Object Name)) {
                $stage = "迁移 $($step.BaseName)"
                $done = Join-Path $state "$($step.BaseName).done"
                if (Test-Path -LiteralPath $done) { continue }
                # A migration may fail by throwing or returning a nonzero exit code.
                # Neither may advance the checkpoint or clear pending.
                $LASTEXITCODE = 0
                & $step.FullName -StateDir $state
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "更新中止。失败步骤：$stage。" -ForegroundColor Red
                    exit $LASTEXITCODE
                }
                [IO.File]::WriteAllText($done, $after)
            }
        }
        $stage = '处理更新公告'
        if (Test-Path -LiteralPath 'updates/notices.json') {
            $notices = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'updates/notices.json')) | ConvertFrom-Json
            $oldIds = @()
            if ($changes -contains 'updates/notices.json' -and (Invoke-UpdateGit ls-tree --name-only $base -- updates/notices.json)) {
                $originalEncoding = [Console]::OutputEncoding
                try {
                    [Console]::OutputEncoding = [Text.Encoding]::UTF8
                    $oldIds = @(((Invoke-UpdateGit show "${base}:updates/notices.json") -join "`n" | ConvertFrom-Json) | ForEach-Object { $_.id })
                } finally { [Console]::OutputEncoding = $originalEncoding }
            }
            foreach ($notice in $notices) {
                if ($oldIds -contains $notice.id) { continue }
                if ($notice.id -notmatch '^[a-z0-9.-]+$') { throw 'Invalid notice ID' }
                $marker = Join-Path $state "notices/$($notice.id).new"
                if ($base -ne $after -and $changes -contains 'updates/notices.json' -and !(Test-Path -LiteralPath $marker) -and !(Test-Path -LiteralPath ([IO.Path]::ChangeExtension($marker, 'read')))) {
                    Write-Host "[$($notice.id)]" -ForegroundColor Cyan
                    foreach ($line in $notice.lines) { Write-Host "  $line" }
                    [IO.File]::WriteAllText($marker, $after)
                }
            }
        }
        $stage = '完成更新记录'
        Remove-Item -LiteralPath $pending
        Write-Host '更新完成' -ForegroundColor Green
        Write-Host "3D 皮肤已刷新（6 个文件）  插件 $plugin  Bot $bot" -ForegroundColor Green
    }
} catch {
    Write-Host "更新中止。失败步骤：$stage。" -ForegroundColor Red
    exit 1
} finally {
    Pop-Location
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
}

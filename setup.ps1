#Requires -Version 5.1
param(
    [string]$Proxy = "",
    [switch]$SkipModelDownload,
    [switch]$SkipPiExtensions,
    [switch]$SkipResourcePack,
    [switch]$SkipShaders
)

$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
Write-Host "=== MC Gemini Companion 环境初始化 ===" -ForegroundColor Cyan

if ($Proxy) {
    $env:HTTP_PROXY = $Proxy
    $env:HTTPS_PROXY = $Proxy
    $env:ALL_PROXY = $Proxy
    Write-Host "[代理] 已启用代理: $Proxy" -ForegroundColor DarkGray
}

Write-Host "`n[1/8] 检查运行环境..." -ForegroundColor Yellow
Write-Host "  Node.js: $(node -v) (建议 >= v22.19.0)"
Write-Host "  Python : $(python --version) (建议 >= 3.10)"

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "  已生成 .env，请填写 OWNER_USERNAME / MC_HOST / MC_PORT" -ForegroundColor Green
}

Write-Host "`n[2/8] 安装 bot (Mineflayer) Node.js 依赖..." -ForegroundColor Yellow
Push-Location "bot"
try {
    npm install
} finally {
    Pop-Location
}

Write-Host "`n[3/8] 配置 gatekeeper (Python MediaPipe Decision Maker) 虚拟环境..." -ForegroundColor Yellow
Push-Location "gatekeeper"
try {
    if (-not (Test-Path ".venv")) {
        python -m venv .venv
    }
    & .\.venv\Scripts\python.exe -m pip install --upgrade pip
    & .\.venv\Scripts\python.exe -m pip install -r requirements.txt
} finally {
    Pop-Location
}

if (-not $SkipModelDownload) {
    Write-Host "`n[4/8] 下载 EmbeddingGemma 2 270M 模型 (~165 MB)..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path "models" | Out-Null
    $modelFile = "models/embeddinggemma-2-text-270m.litertlm"
    if (-not (Test-Path $modelFile)) {
        & .\gatekeeper\.venv\Scripts\python.exe -c @"
from huggingface_hub import hf_hub_download
import shutil
p = hf_hub_download(
    repo_id='litert-community/embeddinggemma-2-text-270m-litert-lm',
    filename='embeddinggemma-2-text-270m.litertlm',
)
shutil.copy2(p, r'$modelFile')
print('Downloaded to:', r'$modelFile')
"@
    } else {
        Write-Host "  模型已存在: $modelFile" -ForegroundColor Green
    }
}

if (-not $SkipPiExtensions) {
    Write-Host "`n[5/8] 检查 agy CLI 与 pi 扩展..." -ForegroundColor Yellow
    if (-not (Get-Command agy -ErrorAction SilentlyContinue)) {
        Write-Host "  未检测到 agy CLI，可执行以下命令安装:" -ForegroundColor Magenta
        Write-Host "    irm https://antigravity.google/cli/install.ps1 | iex"
    } else {
        Write-Host "  agy CLI 已就绪: $(agy --version)" -ForegroundColor Green
    }

    if (Get-Command pi -ErrorAction SilentlyContinue) {
        Write-Host "  安装/更新 pi-agy-acp 与 pi-agy-mode..."
        pi install git:github.com/fdkevin0/pi-agy-acp
        pi install git:github.com/ahati/pi-agy-mode@main
    } else {
        Write-Host "  未检测到 pi，请先安装 @earendil-works/pi-coding-agent (1.5.x)" -ForegroundColor Magenta
    }
}

$CompanionParent = Split-Path -Parent $PSScriptRoot
$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)

foreach ($paperCand in @((Join-Path $PSScriptRoot "paper_server_1.21.11"), (Join-Path $CompanionParent "paper_server_1.21.11"))) {
    $paperGlobalYml = Join-Path $paperCand "config\paper-global.yml"
    if (Test-Path $paperGlobalYml) {
        $ymlContent = [System.IO.File]::ReadAllText($paperGlobalYml, $Utf8NoBom)
        if ($ymlContent -match '(?m)^(\s*disable-noteblock-updates:\s*)false\b') {
            $updatedYml = [System.Text.RegularExpressions.Regex]::Replace(
                $ymlContent,
                '(?m)^(\s*disable-noteblock-updates:\s*)false\b',
                '${1}true'
            )
            [System.IO.File]::WriteAllText($paperGlobalYml, $updatedYml, $Utf8NoBom)
            Write-Host "  已将 paper-global.yml 中 disable-noteblock-updates 修正为 true: $paperGlobalYml" -ForegroundColor Green
        }
    }
}

if (-not $SkipResourcePack) {
    Write-Host "`n[6/8] 生成千年村庄 1.21.11 自定义方块与美食资源包 (Millenaire_Heritage_1.21.11.zip)..." -ForegroundColor Yellow
    $RpScript = Join-Path $PSScriptRoot "bot\scripts\build_millenaire_resourcepack.py"
    $RpTarget = $null
    $RpCandidates = @(
        (Join-Path $PSScriptRoot "开玩点这里\.minecraft\versions\1.21.11-Fabric\resourcepacks\Millenaire_Heritage_1.21.11.zip"),
        (Join-Path $CompanionParent "开玩点这里\.minecraft\versions\1.21.11-Fabric\resourcepacks\Millenaire_Heritage_1.21.11.zip"),
        (Join-Path $PSScriptRoot "开玩点这里\.minecraft\resourcepacks\Millenaire_Heritage_1.21.11.zip"),
        (Join-Path $CompanionParent "开玩点这里\.minecraft\resourcepacks\Millenaire_Heritage_1.21.11.zip")
    )
    foreach ($cand in $RpCandidates) {
        if (Test-Path $cand) {
            $RpTarget = $cand
            break
        }
    }
    if (-not $RpTarget) {
        foreach ($base in @((Join-Path $PSScriptRoot "开玩点这里"), (Join-Path $CompanionParent "开玩点这里"))) {
            $verDir = Join-Path $base ".minecraft\versions\1.21.11-Fabric"
            if (Test-Path $verDir) {
                $RpTarget = Join-Path $verDir "resourcepacks\Millenaire_Heritage_1.21.11.zip"
                break
            }
            if (Test-Path $base) {
                $RpTarget = Join-Path $base ".minecraft\resourcepacks\Millenaire_Heritage_1.21.11.zip"
                break
            }
        }
    }
    if (-not $RpTarget) {
        $RpTarget = Join-Path $PSScriptRoot "开玩点这里\.minecraft\resourcepacks\Millenaire_Heritage_1.21.11.zip"
    }
    if (Test-Path $RpTarget) {
        Write-Host "  资源包已存在: $RpTarget" -ForegroundColor Green
    } elseif (Test-Path $RpScript) {
        $PyExe = if (Test-Path ".\gatekeeper\.venv\Scripts\python.exe") { ".\gatekeeper\.venv\Scripts\python.exe" } else { "python" }
        $RpArgs = @($RpScript, "--download", "--no-update-registry", "--out", $RpTarget)
        if ($Proxy) { $RpArgs += @("--proxy", $Proxy) }
        try {
            & $PyExe @RpArgs
            Write-Host "  资源包已生成: $RpTarget (进游戏后请在 选项 -> 资源包 中启用)" -ForegroundColor Green
        } catch {
            Write-Host "  [提示] 资源包自动下载失败（可稍后手动运行 python bot\scripts\build_millenaire_resourcepack.py --download）: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

if (-not $SkipShaders) {
    Write-Host "`n[7/8] 下载并配置客户端光影（Iris + Sodium + Complementary Unbound 流畅预设 + BSL 备用）..." -ForegroundColor Yellow
    $ShaderScript = Join-Path $PSScriptRoot "bot\scripts\setup_shaders.py"
    if (Test-Path $ShaderScript) {
        $PyExe = if (Test-Path ".\gatekeeper\.venv\Scripts\python.exe") { ".\gatekeeper\.venv\Scripts\python.exe" } else { "python" }
        $ShaderArgs = @($ShaderScript)
        if ($Proxy) { $ShaderArgs += @("--proxy", $Proxy) }
        try {
            & $PyExe @ShaderArgs
            Write-Host "  光影已就绪：默认启用 Complementary Unbound 流畅预设（进游戏按 K 开关光影、按 O 切换光影或调参数）" -ForegroundColor Green
        } catch {
            Write-Host "  [提示] 光影自动配置失败（可稍后手动运行 python bot\scripts\setup_shaders.py）: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

Write-Host "`n[8/8] 生成/刷新「开玩点这里」快捷启动脚本..." -ForegroundColor Yellow
$PlayDir = Join-Path $PSScriptRoot "开玩点这里"
$SiblingPlay = Join-Path $CompanionParent "开玩点这里"
if (!(Test-Path -LiteralPath $PlayDir) -and (Test-Path -LiteralPath $SiblingPlay)) {
    $PlayDir = $SiblingPlay
}
New-Item -ItemType Directory -Force -Path $PlayDir | Out-Null
$MinecraftDir = Join-Path $PlayDir ".minecraft"
$FabricDir = Join-Path $MinecraftDir "versions\1.21.11-Fabric"
$VoiceDir = if (Test-Path -LiteralPath $FabricDir) { $FabricDir } else { $MinecraftDir }
& node (Join-Path $PSScriptRoot "bot\scripts\setup_voicechat.mjs") $VoiceDir
$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$BatEntries = @(
    @{ Name = "0_GeminiCat控制面板.bat"; Script = "launch_panel.ps1" },
    @{ Name = "1_启动私服与猫猫Bot.bat"; Script = "launch_everything.ps1" },
    @{ Name = "3_一键关闭全部.bat"; Script = "stop_everything.ps1" }
)
foreach ($entry in $BatEntries) {
    $batPath = Join-Path $PlayDir $entry.Name
    $psName = $entry.Script
    $batLines = @(
        "@echo off",
        "chcp 65001 >nul",
        "set `"TARGET=%~dp0..\$psName`"",
        "if not exist `"%TARGET%`" set `"TARGET=%~dp0..\mc-gemini-companion\$psName`"",
        "powershell -NoProfile -ExecutionPolicy Bypass -File `"%TARGET%`""
    )
    [System.IO.File]::WriteAllText($batPath, (($batLines -join "`r`n") + "`r`n"), $Utf8NoBom)
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "4_一键更新.bat") -Destination $PlayDir -Force
Write-Host "  已就绪: $PlayDir 下的控制面板、启动、关闭和 4_一键更新.bat" -ForegroundColor Green

Write-Host "`n=== 初始化完成！可双击 0_GeminiCat控制面板.bat 或查看 README.md / AGENTS.md ===" -ForegroundColor Cyan
} finally {
    Pop-Location
}

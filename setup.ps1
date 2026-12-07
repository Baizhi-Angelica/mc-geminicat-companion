#Requires -Version 5.1
param(
    [string]$Proxy = "http://127.0.0.1:7890",
    [switch]$SkipModelDownload,
    [switch]$SkipPiExtensions
)

$ErrorActionPreference = "Stop"
Write-Host "=== MC Gemini Companion 环境初始化 ===" -ForegroundColor Cyan

if ($Proxy) {
    $env:HTTP_PROXY = $Proxy
    $env:HTTPS_PROXY = $Proxy
    $env:ALL_PROXY = $Proxy
    Write-Host "[代理] 已启用代理: $Proxy" -ForegroundColor DarkGray
}

Write-Host "`n[1/5] 检查运行环境..." -ForegroundColor Yellow
Write-Host "  Node.js: $(node -v) (建议 >= v22.19.0)"
Write-Host "  Python : $(python --version) (建议 >= 3.10)"

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "  已生成 .env，请填写 OWNER_USERNAME / MC_HOST / MC_PORT" -ForegroundColor Green
}

Write-Host "`n[2/5] 安装 bot (Mineflayer) Node.js 依赖..." -ForegroundColor Yellow
Push-Location "bot"
npm install
Pop-Location

Write-Host "`n[3/5] 配置 gatekeeper (Python MediaPipe Decision Maker) 虚拟环境..." -ForegroundColor Yellow
Push-Location "gatekeeper"
if (-not (Test-Path ".venv")) {
    python -m venv .venv
}
& .\.venv\Scripts\python.exe -m pip install --upgrade pip
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
Pop-Location

if (-not $SkipModelDownload) {
    Write-Host "`n[4/5] 下载 EmbeddingGemma 2 270M 模型 (~165 MB)..." -ForegroundColor Yellow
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
    Write-Host "`n[5/5] 检查 agy CLI 与 pi 扩展..." -ForegroundColor Yellow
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

Write-Host "`n=== 初始化完成！下一步请查看 HANDOFF_AGY.md ===" -ForegroundColor Cyan

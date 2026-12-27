#Requires -Version 5.1
param([switch]$AcceptEula)
$ErrorActionPreference = 'Stop'
if (!$AcceptEula) { throw '使用 ZIP 安装入口确认 Minecraft EULA 后再安装。' }
$root = Split-Path -Parent $PSScriptRoot
$paper = Join-Path $root 'paper_server_1.21.11'
$null = [IO.Directory]::CreateDirectory($paper)
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# Only download into a new installation. Never replace an existing custom JAR.
foreach ($asset in (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'server-files.json') -Raw | ConvertFrom-Json)) {
    $file = Join-Path $paper $asset.path
    if (!(Test-Path -LiteralPath $file)) {
        Write-Host "下载 $($asset.path)"
        $null = [IO.Directory]::CreateDirectory((Split-Path -Parent $file))
        Invoke-WebRequest -UseBasicParsing -Uri $asset.url -OutFile "$file.part" -UserAgent 'GeminiCat/0.5 (https://github.com/Baizhi-Angelica/mc-geminicat-companion)'
        if ((Get-FileHash -LiteralPath "$file.part" -Algorithm SHA256).Hash -ne $asset.sha256) { throw "下载校验失败 $file" }
        Move-Item -LiteralPath "$file.part" -Destination $file
    } elseif ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $asset.sha256) {
        throw "已保留不匹配的文件 $file"
    }
}
function Write-New([string]$Name, [string]$Content) {
    $file = Join-Path $paper $Name
    if (!(Test-Path -LiteralPath $file)) { [IO.File]::WriteAllText($file, $Content, [Text.UTF8Encoding]::new($false)) }
}
Write-New 'eula.txt' "eula=true`n"
Write-New 'server.properties' @"
server-ip=127.0.0.1
server-port=25565
online-mode=false
enforce-secure-profile=false
spawn-protection=0
enable-rcon=true
rcon.port=25575
rcon.password=$([Guid]::NewGuid().ToString('N'))
"@
# Seed only new files. The normal launcher corrects an existing false value
# but Paper has no global config yet on first boot (1.21.11 build 133).
$null = [IO.Directory]::CreateDirectory((Join-Path $paper 'config'))
Write-New 'config/paper-global.yml' "_version: 31`nblock-updates:`n  disable-noteblock-updates: true`n"
Write-New 'permissions.yml' @'
companion.default:
  default: true
  children:
    essentials.tpa: true
    essentials.tpahere: true
    essentials.tpaccept: true
    essentials.tpdeny: true
    essentials.home: true
    essentials.sethome: true
    essentials.delhome: true
    essentials.back: true
    essentials.back.ondeath: true
    essentials.disposal: true
    essentials.trash: true
    chestsort.use: true
'@
Write-New 'start_paper_server.ps1' @'
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
& java -Xms1G -Xmx4G -jar (Join-Path $PSScriptRoot 'paper-1.21.11.jar') nogui
exit $LASTEXITCODE
'@
Push-Location -LiteralPath $paper
try {
    # Materialize libraries for javac without leaving a temporary server running.
    & java '-Dpaperclip.patchonly=true' -jar paper-1.21.11.jar nogui
    if ($LASTEXITCODE -ne 0) { throw 'Paper 解包失败' }
} finally { Pop-Location }
& (Join-Path $root 'paper_plugin_wand/build_plugin.ps1') -ServerDir $paper
& (Join-Path $root 'setup.ps1') -SkipPiExtensions -SkipResourcePack -SkipShaders

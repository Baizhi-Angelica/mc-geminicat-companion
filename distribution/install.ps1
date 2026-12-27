#Requires -Version 5.1
# Generated ZIPs pin the reviewed merge commit. No token, system changes or admin rights required.
$ErrorActionPreference = 'Stop'
$version = '__COMMIT__'
$source = 'https://github.com/Baizhi-Angelica/mc-geminicat-companion.git'
$root = Join-Path $PSScriptRoot 'mc-gemini-companion'
$play = Join-Path $PSScriptRoot '开玩点这里'
$progressFile = Join-Path $root '.git/companion-installing'
function Git-Checked {
    & git.exe @args
    if ($LASTEXITCODE -ne 0) { throw 'Git 操作失败，请检查网络、目标目录和可用磁盘空间。' }
}
if ($version -notmatch '^[0-9a-f]{40}$') { throw '请下载 Release 附件并完整解压。' }
foreach ($tool in 'git.exe','node','npm.cmd','java','javac','jar') {
    if (!(Get-Command $tool -ErrorAction SilentlyContinue)) { throw "缺少 $tool，请安装 Git、Node.js 22.19+ 和 JDK 21，并重新打开安装入口。" }
}
if ([version](& node -p 'process.versions.node') -lt [version]'22.19.0') { throw '请升级到 Node.js 22.19 或更高版本。' }
# Java reports its version on stderr. PS 5.1 can turn it into a terminating error.
$ErrorActionPreference = 'Continue'
$javaInfo = & java -XshowSettings:properties -version 2>&1 | Out-String
$javacInfo = & javac -version 2>&1 | Out-String
$ErrorActionPreference = 'Stop'
if ($javaInfo -notmatch 'java.version = 21[.\s]' -or $javacInfo -notmatch 'javac 21[.\s]') { throw '请先安装并使用 JDK 21。' }
if ((Test-Path -LiteralPath $root) -and !(Test-Path -LiteralPath $progressFile)) {
    throw '已有安装，请使用开玩点这里中的 4_一键更新.bat。新安装请解压到独立空目录。'
}
if ((Read-Host '请先阅读 https://aka.ms/MinecraftEULA 。同意并安装本地 Paper 私服请输入 YES') -ne 'YES') {
    throw '已取消安装。'
}
if (!(Test-Path -LiteralPath $root)) {
    if (Test-Path -LiteralPath $play) { throw '发现旧快捷目录，请在独立空目录解压。' }
    Git-Checked clone --no-checkout --single-branch --branch main -- $source $root
    # checkout -B is limited to this brand new, empty clone.
    Git-Checked -C $root checkout -B main $version
    Git-Checked -C $root branch --set-upstream-to=origin/main main
    [IO.File]::WriteAllText($progressFile, $version)
}
if ((Git-Checked -C $root rev-parse HEAD) -ne $version -or [IO.File]::ReadAllText($progressFile) -ne $version) {
    throw '版本不匹配，已保留本地文件。'
}
$null = [IO.Directory]::CreateDirectory($play)
& (Join-Path $root 'distribution/setup-local.ps1') -AcceptEula
Remove-Item -LiteralPath $progressFile
Write-Host "安装完成。打开 $play，先用 0 配置主脑，再用 1 启动，游戏地址 127.0.0.1。" -ForegroundColor Green

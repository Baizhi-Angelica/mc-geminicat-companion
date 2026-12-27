param(
    [string]$ServerDir = ""
)

$ErrorActionPreference = "Stop"

$PluginRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$CompanionRoot = Split-Path -Parent $PluginRoot
$McRoot = Split-Path -Parent $CompanionRoot

# 同时兼容仓库内子目录布局 (.\paper_server_1.21.11) 与同级目录布局 (..\paper_server_1.21.11)
if (-not $ServerDir) {
    $CandidateInRepo = Join-Path $CompanionRoot "paper_server_1.21.11"
    $CandidateSibling = Join-Path $McRoot "paper_server_1.21.11"
    if (Test-Path $CandidateInRepo) {
        $ServerDir = $CandidateInRepo
    } elseif (Test-Path $CandidateSibling) {
        $ServerDir = $CandidateSibling
    } else {
        throw "Paper server directory not found. Checked: $CandidateInRepo and $CandidateSibling (or pass -ServerDir)."
    }
}

$LibsDir = Join-Path $ServerDir "libraries"
$OutJar = Join-Path $ServerDir "plugins\GeminiVillageWand.jar"

$BuildDir = Join-Path $PluginRoot "build"
$ClassesDir = Join-Path $BuildDir "classes"
if (Test-Path $BuildDir) {
    Remove-Item -Recurse -Force $BuildDir
}
New-Item -ItemType Directory -Force -Path $ClassesDir | Out-Null

$JarFiles = @(Get-ChildItem -Path $LibsDir -Recurse -Filter "*.jar" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
if ($JarFiles.Count -eq 0) {
    throw "No dependency JARs found under $LibsDir. Please start Paper 1.21.11 once to generate libraries/ first."
}
$Classpath = ($JarFiles -join [IO.Path]::PathSeparator)

$JavaSources = @(Get-ChildItem -Path (Join-Path $PluginRoot "src\main\java") -Recurse -Filter "*.java" | Select-Object -ExpandProperty FullName)
if ($JavaSources.Count -eq 0) {
    throw "No Java sources found under src/main/java"
}

# 优先顺序：便携 jdk21/jre21 目录内的 javac -> JAVA_HOME -> 系统 JDK 21+ -> PATH 中的 javac -> ECJ 回退
# 注意：Paper 1.21.11 API 使用 Java 21 字节码 (class file version 65.0)，必须过滤掉 JDK 17 等旧版本 javac
function Test-JavacAtLeast21 {
    param([string]$JavacPath)
    if (-not $JavacPath -or -not (Test-Path $JavacPath)) { return $false }
    try {
        $verOut = (& $JavacPath -version 2>&1) -join " "
        if ($verOut -match 'javac\s+(\d+)') {
            return ([int]$Matches[1] -ge 21)
        }
    } catch {
        return $false
    }
    return $false
}

$JavacCandidates = @()
foreach ($sub in @("jdk21", "jre21")) {
    $subPath = Join-Path $ServerDir $sub
    if (Test-Path $subPath) {
        $JavacCandidates += Get-ChildItem -Path $subPath -Recurse -Filter "javac.exe" -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty FullName
    }
}
if ($env:JAVA_HOME) {
    $envJavac = Join-Path $env:JAVA_HOME "bin\javac.exe"
    if (Test-Path $envJavac) { $JavacCandidates += $envJavac }
}
foreach ($sysRoot in @("C:\Program Files\Java", "C:\Program Files\Eclipse Adoptium", "C:\Program Files\Microsoft")) {
    if (Test-Path $sysRoot) {
        $JavacCandidates += Get-ChildItem -Path $sysRoot -Directory -Filter "jdk-2*" -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName "bin\javac.exe" } |
            Where-Object { Test-Path $_ }
    }
}
$PathJavac = Get-Command javac -ErrorAction SilentlyContinue
if ($PathJavac) { $JavacCandidates += $PathJavac.Source }

$Jdk21Javac = $JavacCandidates | Where-Object { Test-JavacAtLeast21 $_ } | Select-Object -First 1

$ArgFile = Join-Path $BuildDir "javac_args.txt"
$ArgLines = @(
    "-encoding", "UTF-8",
    "-cp", "`"$($Classpath.Replace('\', '/'))`"",
    "-d", "`"$($ClassesDir.Replace('\', '/'))`""
) + ($JavaSources | ForEach-Object { "`"$($_.Replace('\', '/'))`"" })

if ($Jdk21Javac) {
    Write-Host "[build_plugin] Using javac: $Jdk21Javac" -ForegroundColor Cyan
    $AllArgs = @("--release", "21") + $ArgLines
    [System.IO.File]::WriteAllLines($ArgFile, $AllArgs, (New-Object System.Text.UTF8Encoding($false)))
    & $Jdk21Javac "@$ArgFile"
} else {
    $Jre21Java = Get-ChildItem -Path (Join-Path $ServerDir "jre21") -Recurse -Filter "java.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
    if (-not $Jre21Java) {
        throw "Neither JDK 21 javac nor bundled jre21 java.exe was found. Download Adoptium JDK 21 into $ServerDir\jre21 (or install JDK 21)."
    }
    $EcjJar = Join-Path $PluginRoot "tools\ecj-3.39.0.jar"
    if (-not (Test-Path $EcjJar)) {
        throw "JDK 21 javac not found and ECJ compiler jar is missing at $EcjJar. Please download portable Adoptium JDK 21 (image_type=jdk) into $ServerDir\jre21."
    }
    $AllArgs = @("-21", "-nowarn") + $ArgLines
    [System.IO.File]::WriteAllLines($ArgFile, $AllArgs, (New-Object System.Text.UTF8Encoding($false)))
    & $Jre21Java -jar $EcjJar "@$ArgFile"
}

if ($LASTEXITCODE -ne 0) {
    throw "Java compilation failed with exit code $LASTEXITCODE"
}

$ResourcesDir = Join-Path $PluginRoot "src\main\resources"
if (Test-Path $ResourcesDir) {
    Copy-Item -Path (Join-Path $ResourcesDir "*") -Destination $ClassesDir -Recurse -Force
}

# 打包内置三套 3D CPM 猫娘 Base64 皮肤资源（供 /geminicat_skin 零延迟服务端直推）
$AssetsCpmDir = Join-Path $CompanionRoot "assets\cpm"
$CpmSkinsOut = Join-Path $ClassesDir "cpm_skins"
$CpmSkinMap = @{
    "gemini_cat_model.b64"        = "kimono.b64"
    "gemini_cat_starry_dress.b64" = "starry_dress.b64"
    "gemini_cat_winter_cloak.b64" = "winter_cloak.b64"
}
foreach ($srcName in $CpmSkinMap.Keys) {
    $srcPath = Join-Path $AssetsCpmDir $srcName
    if (Test-Path $srcPath) {
        New-Item -ItemType Directory -Force -Path $CpmSkinsOut | Out-Null
        Copy-Item -Path $srcPath -Destination (Join-Path $CpmSkinsOut $CpmSkinMap[$srcName]) -Force
        Copy-Item -Path $srcPath -Destination (Join-Path $CpmSkinsOut $srcName) -Force
    }
}

$OutDir = Split-Path -Parent $OutJar
if (-not (Test-Path $OutDir)) {
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
}
if (Test-Path $OutJar) {
    Remove-Item -Force $OutJar
}

# 优先使用同目录 jar.exe 或 PATH 中的 jar，否则纯 PowerShell .NET ZipFile 打包（零 JDK 17 依赖）
$JarExe = $null
if ($Jdk21Javac) {
    $SiblingJar = Join-Path (Split-Path -Parent $Jdk21Javac) "jar.exe"
    if (Test-Path $SiblingJar) { $JarExe = $SiblingJar }
}
if (-not $JarExe) {
    $PathJar = Get-Command jar -ErrorAction SilentlyContinue
    if ($PathJar) { $JarExe = $PathJar.Source }
}

if ($JarExe) {
    & $JarExe --create --file $OutJar -C $ClassesDir .
    if ($LASTEXITCODE -ne 0) {
        throw "jar failed with exit code $LASTEXITCODE"
    }
} else {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::Open($OutJar, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $baseFull = (Resolve-Path $ClassesDir).Path.TrimEnd('\', '/')
        Get-ChildItem -Path $ClassesDir -Recurse -File | ForEach-Object {
            $rel = $_.FullName.Substring($baseFull.Length + 1).Replace('\', '/')
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zip,
                $_.FullName,
                $rel,
                [System.IO.Compression.CompressionLevel]::Optimal
            ) | Out-Null
        }
    } finally {
        $zip.Dispose()
    }
}

Write-Host "Built $OutJar successfully." -ForegroundColor Green

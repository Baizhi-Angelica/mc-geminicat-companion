$ErrorActionPreference = "Stop"

$Jdk17Bin = "C:\Program Files\Java\jdk-17.0.4.1\bin"
$Jar = Join-Path $Jdk17Bin "jar.exe"
if (-not (Test-Path $Jar)) {
    $Jar = "jar"
}

$PluginRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$CompanionRoot = Split-Path -Parent $PluginRoot
$McRoot = Split-Path -Parent $CompanionRoot

$ServerDir = Join-Path $McRoot "paper_server_1.21.11"
$LibsDir = Join-Path $ServerDir "libraries"
$OutJar = Join-Path $ServerDir "plugins\GeminiVillageWand.jar"

$BuildDir = Join-Path $PluginRoot "build"
$ClassesDir = Join-Path $BuildDir "classes"
if (Test-Path $BuildDir) {
    Remove-Item -Recurse -Force $BuildDir
}
New-Item -ItemType Directory -Force -Path $ClassesDir | Out-Null

$JarFiles = @(Get-ChildItem -Path $LibsDir -Recurse -Filter "*.jar" | Select-Object -ExpandProperty FullName)
if ($JarFiles.Count -eq 0) {
    throw "No dependency JARs found under $LibsDir"
}
$Classpath = ($JarFiles -join ";")

$JavaSources = @(Get-ChildItem -Path (Join-Path $PluginRoot "src\main\java") -Recurse -Filter "*.java" | Select-Object -ExpandProperty FullName)
if ($JavaSources.Count -eq 0) {
    throw "No Java sources found under src/main/java"
}

# Paper 1.21.11 API classes use Java 21 bytecode (65.0). Prefer JDK 21+ javac if present,
# otherwise invoke Eclipse ECJ 3.39.0 on the bundled Paper JRE 21 to emit Java 17 bytecode.
$Jdk21Javac = Get-ChildItem -Path "C:\Program Files\Java" -Directory -Filter "jdk-2*" -ErrorAction SilentlyContinue |
    Sort-Object Name -Descending |
    ForEach-Object { Join-Path $_.FullName "bin\javac.exe" } |
    Where-Object { Test-Path $_ } |
    Select-Object -First 1

$ArgFile = Join-Path $BuildDir "javac_args.txt"
$ArgLines = @(
    "-encoding", "UTF-8",
    "-cp", "`"$($Classpath.Replace('\', '/'))`"",
    "-d", "`"$($ClassesDir.Replace('\', '/'))`""
) + ($JavaSources | ForEach-Object { "`"$($_.Replace('\', '/'))`"" })

if ($Jdk21Javac) {
    $AllArgs = @("--release", "17") + $ArgLines
    [System.IO.File]::WriteAllLines($ArgFile, $AllArgs, (New-Object System.Text.UTF8Encoding($false)))
    & $Jdk21Javac "@$ArgFile"
} else {
    $Jre21Java = Get-ChildItem -Path (Join-Path $ServerDir "jre21") -Recurse -Filter "java.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
    if (-not $Jre21Java) {
        throw "Neither JDK 21 javac nor bundled jre21 java.exe was found."
    }
    $EcjJar = Join-Path $PluginRoot "tools\ecj-3.39.0.jar"
    if (-not (Test-Path $EcjJar)) {
        throw "Missing ECJ compiler jar at $EcjJar"
    }
    $AllArgs = @("-17", "-nowarn") + $ArgLines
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

$OutDir = Split-Path -Parent $OutJar
if (-not (Test-Path $OutDir)) {
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
}

& $Jar --create --file $OutJar -C $ClassesDir .
if ($LASTEXITCODE -ne 0) {
    throw "jar failed with exit code $LASTEXITCODE"
}

Write-Host "Built $OutJar successfully."

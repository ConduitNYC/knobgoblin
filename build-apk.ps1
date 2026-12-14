$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$androidDir = Join-Path $root 'android'
$assetsDir = Join-Path $androidDir 'app\src\main\assets'

Write-Host '1. Rebuilding KnobGoblin-Mobile.html...'
& powershell -ExecutionPolicy Bypass -File (Join-Path $root 'build-mobile.ps1')
if ($LASTEXITCODE -ne 0) { throw "build-mobile.ps1 failed ($LASTEXITCODE)" }

Write-Host '2. Copying KnobGoblin-Mobile.html into Android assets...'
New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null
Copy-Item -Force (Join-Path $root 'KnobGoblin-Mobile.html') (Join-Path $assetsDir 'KnobGoblin-Mobile.html')

$jbr = 'C:\Program Files\Android\Android Studio\jbr'
if (-not $env:JAVA_HOME -and (Test-Path $jbr)) {
  $env:JAVA_HOME = $jbr
  $env:Path = "$jbr\bin;$env:Path"
}
$sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
if (-not $env:ANDROID_HOME -and (Test-Path $sdk)) {
  $env:ANDROID_HOME = $sdk
  $env:ANDROID_SDK_ROOT = $sdk
}
$localProps = Join-Path $androidDir 'local.properties'
if (-not (Test-Path $localProps) -and (Test-Path $sdk)) {
  $escaped = $sdk.Replace('\', '\\')
  [System.IO.File]::WriteAllText($localProps, "sdk.dir=$escaped`n", (New-Object System.Text.UTF8Encoding($false)))
}

Write-Host '3. Compiling Debug APK with Gradle...'
Push-Location $androidDir
try {
  & .\gradlew.bat assembleDebug --no-daemon
  if ($LASTEXITCODE -ne 0) { throw "Gradle assembleDebug failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}

$apkSrc = Join-Path $androidDir 'app\build\outputs\apk\debug\app-debug.apk'
$apkDst = Join-Path $root 'KnobGoblin-debug.apk'
Copy-Item -Force $apkSrc $apkDst
$size = (Get-Item $apkDst).Length
Write-Host "Built $apkDst ($size bytes)"

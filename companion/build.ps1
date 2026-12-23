param(
    [switch]$SkipInstall,
    [string]$Serial = ""
)
# Builds the D-Argo Agent APK using only Android SDK build-tools + Android Studio JBR.
$ErrorActionPreference = "Continue"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

$sdkCandidates = @(
    (Join-Path $env:LOCALAPPDATA "Android\Sdk"),
    (Join-Path $env:USERPROFILE "AppData\Local\Android\Sdk")
)
$sdk = $sdkCandidates | Where-Object { Test-Path (Join-Path $_ "build-tools") } | Select-Object -First 1
if (-not $sdk) { throw "Android SDK not found" }

$bt = Get-ChildItem (Join-Path $sdk "build-tools") -Directory | Sort-Object Name -Descending | Select-Object -First 1
$bt = $bt.FullName
$platforms = Get-ChildItem (Join-Path $sdk "platforms") -Directory | Sort-Object Name -Descending
$androidJar = $null
foreach ($pf in $platforms) {
    $jar = Join-Path $pf.FullName "android.jar"
    if (Test-Path $jar) { $androidJar = $jar; break }
}
$jdk = "C:\Program Files\Android\Android Studio\jbr"
if (-not (Test-Path $jdk)) {
    $jh = Get-Command java -ErrorAction SilentlyContinue
    if ($jh) { $jdk = Split-Path -Parent (Split-Path -Parent $jh.Source) }
}
$adb = Join-Path $sdk "platform-tools\adb.exe"
if (-not (Test-Path $adb)) {
    $cmd = Get-Command adb -ErrorAction SilentlyContinue
    if ($cmd) { $adb = $cmd.Source }
}

$env:JAVA_HOME = $jdk
$env:Path = "$jdk\bin;$env:Path"

foreach ($p in @($bt, $androidJar, $jdk)) {
    if (-not (Test-Path $p)) { throw "Missing required path: $p" }
}

$build = Join-Path $root "build"
if (Test-Path $build) { Remove-Item $build -Recurse -Force }
New-Item -ItemType Directory -Path $build, "$build\gen", "$build\classes", "$build\dex" -Force | Out-Null

$aapt2 = Join-Path $bt "aapt2.exe"
$d8 = Join-Path $bt "d8.bat"
$zipalign = Join-Path $bt "zipalign.exe"
$apksigner = Join-Path $bt "apksigner.bat"
$javac = Join-Path $jdk "bin\javac.exe"
$keytool = Join-Path $jdk "bin\keytool.exe"

Write-Host "[1/7] aapt2 compile resources"
& $aapt2 compile --dir res -o "$build\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed ($LASTEXITCODE)" }

Write-Host "[2/7] aapt2 link"
& $aapt2 link -o "$build\base.apk" -I $androidJar --manifest AndroidManifest.xml --java "$build\gen" --min-sdk-version 26 --target-sdk-version 34 "$build\res.zip" --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed ($LASTEXITCODE)" }

Write-Host "[3/7] javac"
$sources = @()
$sources += (Get-ChildItem -Recurse -Filter *.java (Join-Path $root "src") | ForEach-Object { $_.FullName })
$sources += (Get-ChildItem -Recurse -Filter *.java "$build\gen" | ForEach-Object { $_.FullName })
& $javac -source 8 -target 8 -bootclasspath $androidJar -d "$build\classes" $sources
if ($LASTEXITCODE -ne 0) { throw "javac failed ($LASTEXITCODE)" }

Write-Host "[4/7] d8 -> classes.dex"
$classes = @(Get-ChildItem -Recurse -Filter *.class "$build\classes" | ForEach-Object { $_.FullName })
& $d8 --min-api 26 --lib $androidJar --output "$build\dex" $classes
if ($LASTEXITCODE -ne 0) { throw "d8 failed ($LASTEXITCODE)" }

Write-Host "[5/7] package classes.dex into APK"
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "adddex.ps1") "$build\base.apk" "$build\dex\classes.dex"
if ($LASTEXITCODE -ne 0) { throw "adddex failed ($LASTEXITCODE)" }

Write-Host "[6/7] zipalign"
& $zipalign -f -p 4 "$build\base.apk" "$build\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign failed ($LASTEXITCODE)" }

Write-Host "[7/7] sign"
$ks = Join-Path $root "agent.keystore"
if (-not (Test-Path $ks)) {
    & $keytool -genkeypair -keystore $ks -storepass android -keypass android -alias agent -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=D-Argo Agent, O=Local, C=IN" 2>$null
    if ($LASTEXITCODE -ne 0) { throw "keytool failed ($LASTEXITCODE)" }
}
$out = Join-Path $root "DArgoAgent.apk"
if (Test-Path $out) { Remove-Item $out -Force }
& $apksigner sign --ks $ks --ks-pass pass:android --key-pass pass:android --ks-key-alias agent --out $out "$build\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner failed ($LASTEXITCODE)" }
& $apksigner verify --print-certs $out | Select-Object -First 3
Write-Host "Built: $out"

if (-not $SkipInstall) {
    Write-Host "Installing on device..."
    $target = @()
    if ($Serial -ne "") { $target = @("-s", $Serial) }
    $instOut = (& $adb @target install -r $out 2>&1 | Out-String)
    Write-Host $instOut.Trim()
    if ($LASTEXITCODE -ne 0) {
        if ($instOut -match 'UPDATE_INCOMPATIBLE|signatures do not match|INSTALL_FAILED_UPDATE_INCOMPATIBLE') {
            Write-Host "Existing agent has a different signature - uninstalling and reinstalling..."
            & $adb @target uninstall com.pramod.androidcommander.agent | Out-Null
            & $adb @target install $out
            if ($LASTEXITCODE -ne 0) { throw "adb install failed ($LASTEXITCODE)" }
        } elseif ($instOut -match 'USER_RESTRICTED') {
            throw "Install blocked by MIUI/Xiaomi: enable Developer options > Install via USB, keep the phone unlocked, and tap Install on the phone when prompted."
        } else {
            throw "adb install failed ($LASTEXITCODE)"
        }
    }
}

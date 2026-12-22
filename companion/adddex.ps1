param(
    [Parameter(Mandatory = $true)][string]$Apk,
    [Parameter(Mandatory = $true)][string]$Dex
)
# Adds (or replaces) classes.dex inside an APK without needing Python.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($Apk, [System.IO.Compression.ZipArchiveMode]::Update)
try {
    $existing = $zip.GetEntry("classes.dex")
    if ($existing) { $existing.Delete() }
    $entry = $zip.CreateEntry("classes.dex", [System.IO.Compression.CompressionLevel]::Optimal)
    $out = $entry.Open()
    try {
        $bytes = [System.IO.File]::ReadAllBytes($Dex)
        $out.Write($bytes, 0, $bytes.Length)
    } finally {
        $out.Close()
    }
} finally {
    $zip.Dispose()
}
Write-Host "added classes.dex to $Apk"

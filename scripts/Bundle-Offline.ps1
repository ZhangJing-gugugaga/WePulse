# Package a fresh Tauri x64 skip-mode staging build with a locally verified Microsoft runtime.
param(
    [Parameter(Mandatory)][string]$Runtime,
    [Parameter(Mandatory)][string]$Compiler
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root 'src-tauri/target/x86_64-pc-windows-msvc/release'
$version = (Get-Content -Raw -Encoding UTF8 (Join-Path $root 'src-tauri/tauri.conf.json') | ConvertFrom-Json).version
$runtimeFile = (Resolve-Path -LiteralPath $Runtime).Path
$signature = Get-AuthenticodeSignature -FilePath $runtimeFile
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,' -or
    (Split-Path -Leaf $runtimeFile) -ne 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe' -or $runtimeFile.Contains('$')) {
    throw 'Expected a signed Microsoft WebView2 x64 offline installer'
}
Get-FileHash -LiteralPath $runtimeFile
$dir = Join-Path $target 'nsis/x64'
$source = Get-Content -Raw -Encoding UTF8 (Join-Path $dir 'installer.nsi')
if (!$source.Contains('!define INSTALLWEBVIEW2MODE ""') -or !$source.Contains('!define WEBVIEW2INSTALLERPATH ""') -or
    !$source.Contains('!define OUTFILE "nsis-output.exe"') -or !$source.Contains('!define VERSION "'+$version+'"') -or
    !$source.Contains('!define BUNDLEID "com.wepulse.desktop"')) {
    throw 'Expected the Tauri skip-mode staging script for the current release'
}
$name = "WePulse_${version}_x64-offline.exe"
$source = $source.Replace('!define INSTALLWEBVIEW2MODE ""','!define INSTALLWEBVIEW2MODE "offlineInstaller"')
$source = $source.Replace('!define WEBVIEW2INSTALLERPATH ""','!define WEBVIEW2INSTALLERPATH "'+$runtimeFile+'"')
$source = $source.Replace('!define OUTFILE "nsis-output.exe"','!define OUTFILE "'+$name+'"')
$nsi = Join-Path $dir 'installer-offline.nsi'
[IO.File]::WriteAllText($nsi,$source,[Text.UTF8Encoding]::new($false))
& $Compiler -INPUTCHARSET UTF8 -OUTPUTCHARSET UTF8 -V3 $nsi
if ($LASTEXITCODE -ne 0) { throw "NSIS failed: $LASTEXITCODE" }
$file = Get-Item -LiteralPath (Join-Path $dir $name)
if ($file.Length -lt (Get-Item -LiteralPath $runtimeFile).Length * 0.95) { throw 'Runtime payload missing' }
$dest = Join-Path $root "src-tauri/target/WePulse-$version"
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Copy-Item -LiteralPath $file.FullName -Destination $dest
Get-FileHash -LiteralPath (Join-Path $dest $name)

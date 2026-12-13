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
# The pinned Tauri template leaves product placeholders in four Chinese dialogs.
# Work on a separate language file so the staging files stay reproducible.
$lang = Join-Path $dir 'SimpChinese.nsh'
$offlineLang = Join-Path $dir 'SimpChinese-offline.nsh'
$messages = Get-Content -LiteralPath $lang -Raw -Encoding UTF8
if (!$source.Contains('!include "'+$lang+'"') -or !$messages.Contains('LangString chooseHowToInstall ')) {
    throw 'Unexpected Tauri Simplified Chinese language layout'
}
$messages = $messages.Replace('{{product_name}}','${PRODUCTNAME}')
$messages = $messages -replace '(?m)^LangString dontUninstall .*$', 'LangString dontUninstall ${LANG_SIMPCHINESE} "直接覆盖安装"'
$messages = $messages -replace '(?m)^LangString olderOrUnknownVersionInstalled .*$', 'LangString olderOrUnknownVersionInstalled ${LANG_SIMPCHINESE} "已安装 ${PRODUCTNAME}。请选择升级方式。升级时请保留本机数据。"'
$messages = $messages -replace '(?m)^LangString uninstallBeforeInstalling .*$', 'LangString uninstallBeforeInstalling ${LANG_SIMPCHINESE} "先卸载当前版本，再安装"'
$messages = $messages -replace '(?m)^LangString deleteAppData .*$', 'LangString deleteAppData ${LANG_SIMPCHINESE} "同时删除待办、设置和本机消息副本（无法撤销）"'
[IO.File]::WriteAllText($offlineLang,$messages,[Text.UTF8Encoding]::new($false))
$source = $source.Replace('!include "'+$lang+'"','!include "'+$offlineLang+'"')
$source = $source.Replace('LangString choowHowToInstall 0 ""','LangString choowHowToInstall ${LANG_SIMPCHINESE} "选择安装方式"')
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

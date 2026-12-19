param(
  [string]$Source = $env:WEFLOW_INSTALL_DIR,
  [string]$Destination = (Join-Path $PSScriptRoot '..\src-tauri\resources\weflow')
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Source)) {
  throw 'WEFLOW_INSTALL_DIR must point to a WeFlow Lite Windows x64 installation directory.'
}
$Source = (Resolve-Path -LiteralPath $Source.Trim()).Path
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'weflow-windows.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$files = @($manifest.files.PSObject.Properties)
if ($files.Count -eq 0) { throw 'Empty WeFlow release manifest.' }

function Test-WeFlowReleaseFiles([string]$Root) {
  foreach ($entry in $files) {
    $path = Join-Path $Root $entry.Name
    if (!(Test-Path -LiteralPath $path -PathType Leaf) -or
        (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $entry.Value) {
      throw "Missing or mismatched WeFlow Lite $($manifest.version) file: $($entry.Name)"
    }
  }
}

# Check the entire source before touching the working bundle. Never copy a user profile.
Test-WeFlowReleaseFiles $Source
New-Item -ItemType Directory -Force -Path $Destination | Out-Null
$Destination = (Resolve-Path -LiteralPath $Destination).Path
$allowed = @($files.Name) + @('.gitignore', 'README.md', 'WEFLOW-NOTICE.txt')
foreach ($item in Get-ChildItem -LiteralPath $Destination -Force -Recurse -File) {
  $relative = $item.FullName.Substring($Destination.Length + 1).Replace('\','/')
  if ($relative -notin $allowed) { throw "Unexpected file in WeFlow bundle: $relative" }
}
if ($Source -ne $Destination) {
  foreach ($entry in $files) {
    $target = Join-Path $Destination $entry.Name
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Copy-Item -LiteralPath (Join-Path $Source $entry.Name) -Destination $target -Force
  }
  Test-WeFlowReleaseFiles $Destination
}
Write-Host "WeFlow Lite $($manifest.version): verified $($files.Count) Windows x64 release files."

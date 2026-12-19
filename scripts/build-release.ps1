param(
  [switch]$SkipNpmBuild
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Pkg = Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
$Version = [string]$Pkg.version
if (-not $Version) { $Version = '1.0.0' }

$ReleaseDir = Join-Path $Root 'release'
$StageInstall = Join-Path $ReleaseDir 'stage-install'
$StagePortable = Join-Path $ReleaseDir 'stage-portable'

Push-Location $Root
try {
  if (-not $SkipNpmBuild) {
    Write-Output '[1/5] Building production frontend...'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed ($LASTEXITCODE)" }
  } elseif (-not (Test-Path (Join-Path $Root 'dist\index.html'))) {
    throw "dist\index.html is missing. Run 'npm.cmd run build' first or omit -SkipNpmBuild."
  }

  Write-Output '[2/5] Compiling native Windows launcher (DGC_RigPulse.exe)...'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root 'scripts\build-exe.ps1')
  if ($LASTEXITCODE -ne 0) { throw "build-exe.ps1 failed ($LASTEXITCODE)" }

  # Locate x64 Node.js runtime to bundle (zero external dependencies at runtime)
  $NodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
  $NodeExe = if ($NodeCmd) { $NodeCmd.Source } else { 'C:\Program Files\nodejs\node.exe' }
  if (-not (Test-Path $NodeExe)) {
    throw "Could not find node.exe to bundle for zero-prerequisite release."
  }

  $NodeMeta = (& $NodeExe -p "process.arch + ' ' + process.versions.node" 2>$null)
  if ($LASTEXITCODE -ne 0 -or -not $NodeMeta) {
    throw "Failed to inspect Node.js architecture and version at $NodeExe"
  }
  $NodeParts = $NodeMeta.Trim().Split(' ')
  $NodeArch = $NodeParts[0]
  $NodeVerStr = if ($NodeParts.Count -ge 2) { $NodeParts[1] } else { '' }
  $NodeMajor = 0
  if ($NodeVerStr -match '^(\d+)\.') { $NodeMajor = [int]$Matches[1] }
  if ($NodeArch -ne 'x64' -or $NodeMajor -lt 20) {
    throw "Bundled node.exe must be x64 Node.js >= 20 (found arch='$NodeArch', version='$NodeVerStr' at $NodeExe)."
  }

  Write-Output "[3/5] Staging self-contained app payload (bundling $NodeExe)..."
  if (Test-Path $ReleaseDir) { Remove-Item $ReleaseDir -Recurse -Force }
  New-Item -ItemType Directory -Path $StageInstall, $StagePortable | Out-Null

  function Copy-AppPayload([string]$TargetDir, [bool]$PortableMode) {
    New-Item -ItemType Directory -Path (Join-Path $TargetDir 'runtime') -Force | Out-Null
    Copy-Item (Join-Path $Root 'DGC_RigPulse.exe') (Join-Path $TargetDir 'DGC_RigPulse.exe')
    Copy-Item $NodeExe (Join-Path $TargetDir 'runtime\node.exe')

    # Include Node.js LICENSE notice alongside bundled node.exe for open-source compliance
    $NodeLicense = Join-Path (Split-Path -Parent $NodeExe) 'LICENSE'
    $OutNodeLicense = Join-Path $TargetDir 'runtime\NODEJS-LICENSE.txt'
    if (Test-Path $NodeLicense) {
      Copy-Item $NodeLicense $OutNodeLicense
    } else {
      $NodeVer = (& $NodeExe -v 2>$null).Trim()
      @"
Node.js $NodeVer — Third-Party Runtime Notice
============================================

DGC_RigPulse bundles the official Node.js runtime (runtime\node.exe) unmodified
for zero-prerequisite execution on Windows.

Node.js is licensed under the MIT License (Copyright Node.js contributors and
the OpenJS Foundation) and includes third-party open-source components (V8,
libuv, OpenSSL, zlib, etc.).

Full license text and bundled dependency notices:
https://github.com/nodejs/node/blob/$NodeVer/LICENSE
"@ | Set-Content -Path $OutNodeLicense -Encoding UTF8
    }

    Copy-Item (Join-Path $Root 'dist') (Join-Path $TargetDir 'dist') -Recurse
    Copy-Item (Join-Path $Root 'server') (Join-Path $TargetDir 'server') -Recurse

    # Remove test files from packaged runtime
    $TestDir = Join-Path $TargetDir 'server\test'
    if (Test-Path $TestDir) { Remove-Item $TestDir -Recurse -Force }

    foreach ($doc in @('package.json', 'LICENSE', 'README.md', 'SECURITY.md')) {
      $srcDoc = Join-Path $Root $doc
      if (Test-Path $srcDoc) { Copy-Item $srcDoc (Join-Path $TargetDir $doc) }
    }

    if ($PortableMode) {
      Set-Content -Path (Join-Path $TargetDir 'portable.txt') -Value 'DGC_RigPulse portable mode marker: stores audit logs, driver backups, and app-profile inside .\data.' -Encoding UTF8
    }
  }

  Copy-AppPayload $StageInstall $false
  Copy-AppPayload $StagePortable $true

  Write-Output '[4/5] Creating zero-prerequisite portable ZIP...'
  $ZipName = "DGC_RigPulse-v$Version-win-x64-portable.zip"
  $ZipPath = Join-Path $ReleaseDir $ZipName
  Compress-Archive -Path (Join-Path $StagePortable '*') -DestinationPath $ZipPath -CompressionLevel Optimal

  # Optional Inno Setup Windows Installer (.exe)
  $IsccCandidates = @(
    (Get-Command ISCC.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
    'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
    'C:\Program Files\Inno Setup 6\ISCC.exe',
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
  ) | Where-Object { $_ -and (Test-Path $_) }

  $IsccExe = $IsccCandidates | Select-Object -First 1
  if ($IsccExe) {
    Write-Output "[4b/5] Building Windows Installer via Inno Setup ($IsccExe)..."
    & $IsccExe "/DMyAppVersion=$Version" "/DStageDir=$StageInstall" "/DOutputDir=$ReleaseDir" (Join-Path $Root 'scripts\DGC_RigPulse.iss')
    if ($LASTEXITCODE -ne 0) { throw "ISCC.exe failed ($LASTEXITCODE)" }
  } else {
    Write-Output '[4b/5] Inno Setup (ISCC.exe) not installed locally — skipped Setup.exe (CI release workflow builds both).'
  }

  Write-Output '[5/5] Generating SHA256SUMS.txt...'
  $Artifacts = Get-ChildItem $ReleaseDir -File | Where-Object { $_.Extension -in @('.zip', '.exe') }
  $HashLines = foreach ($f in $Artifacts) {
    $hash = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $($f.Name)"
  }
  $sumsPath = Join-Path $ReleaseDir 'SHA256SUMS.txt'
  [System.IO.File]::WriteAllText($sumsPath, ($HashLines -join "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))

  # Clean staging dirs after packaging
  Remove-Item $StageInstall, $StagePortable -Recurse -Force

  Write-Output ''
  Write-Output 'Release artifacts created:'
  Get-ChildItem $ReleaseDir -File | ForEach-Object {
    Write-Output ("  - {0} ({1:N2} MB)" -f $_.Name, ($_.Length / 1MB))
  }
} finally {
  Pop-Location
}

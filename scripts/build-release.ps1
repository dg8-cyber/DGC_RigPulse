param(
  [switch]$SkipNpmBuild,
  [switch]$SkipExeBuild,
  [switch]$RequireInstaller,
  [switch]$AllowUnsignedNode
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Pkg = Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
$Version = [string]$Pkg.version
if (-not $Version) { $Version = '1.0.0' }
$WinVersion = '1.0.0.0'
if ($Version -match '^(\d+)\.(\d+)\.(\d+)') {
  $WinVersion = "$($Matches[1]).$($Matches[2]).$($Matches[3]).0"
}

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

  if (-not $SkipExeBuild) {
    Write-Output '[2/5] Compiling native Windows launcher (DGC_RigPulse.exe)...'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root 'scripts\build-exe.ps1')
    if ($LASTEXITCODE -ne 0) { throw "build-exe.ps1 failed ($LASTEXITCODE)" }
  } elseif (-not (Test-Path (Join-Path $Root 'DGC_RigPulse.exe'))) {
    throw "DGC_RigPulse.exe is missing. Run 'npm.cmd run build:exe' first or omit -SkipExeBuild."
  } else {
    Write-Output '[2/5] Using pre-built DGC_RigPulse.exe (-SkipExeBuild)...'
  }

  # Locate x64 Node.js runtime to bundle (zero external dependencies at runtime)
  $NodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
  $NodeExe = if ($NodeCmd) { $NodeCmd.Source } else { 'C:\Program Files\nodejs\node.exe' }
  if (-not (Test-Path $NodeExe)) {
    throw "Could not find node.exe to bundle for zero-prerequisite release."
  }

  function Test-TrustedNodeSignerSubject([string]$Subject) {
    if ([string]::IsNullOrWhiteSpace($Subject) -or $Subject -match '[\r\n]') {
      return $false
    }
    $trustedNames = @('OpenJS Foundation', 'Node.js Foundation')
    $segments = New-Object System.Collections.Generic.List[string]
    $sb = New-Object System.Text.StringBuilder
    $inQuotes = $false
    for ($i = 0; $i -lt $Subject.Length; $i++) {
      $ch = $Subject[$i]
      if ($inQuotes) {
        if ($ch -eq '\' -and ($i + 1) -lt $Subject.Length) {
          [void]$sb.Append($ch)
          [void]$sb.Append($Subject[$i + 1])
          $i++
          continue
        }
        if ($ch -eq '"') {
          if (($i + 1) -lt $Subject.Length -and $Subject[$i + 1] -eq '"') {
            [void]$sb.Append('""')
            $i++
            continue
          }
          $inQuotes = $false
        }
        [void]$sb.Append($ch)
      } else {
        if ($ch -eq '\' -and ($i + 1) -lt $Subject.Length) {
          [void]$sb.Append($ch)
          [void]$sb.Append($Subject[$i + 1])
          $i++
          continue
        }
        if ($ch -eq '"') {
          $inQuotes = $true
          [void]$sb.Append($ch)
          continue
        }
        if ($ch -eq ',') {
          $segments.Add($sb.ToString())
          [void]$sb.Clear()
          continue
        }
        [void]$sb.Append($ch)
      }
    }
    if ($inQuotes) { return $false }
    $segments.Add($sb.ToString())

    $hasTrustedOrg = $false
    $hasTrustedCn = $false
    foreach ($seg in $segments) {
      $eqIdx = $seg.IndexOf('=')
      if ($eqIdx -le 0) { continue }
      $key = $seg.Substring(0, $eqIdx).Trim().ToUpperInvariant()
      $rawVal = $seg.Substring($eqIdx + 1).Trim()
      $val = $rawVal
      if ($rawVal.Length -ge 2 -and $rawVal.StartsWith('"') -and $rawVal.EndsWith('"')) {
        $inner = $rawVal.Substring(1, $rawVal.Length - 2)
        $vsb = New-Object System.Text.StringBuilder
        for ($j = 0; $j -lt $inner.Length; $j++) {
          $vc = $inner[$j]
          if ($vc -eq '\' -and ($j + 1) -lt $inner.Length) {
            [void]$vsb.Append($inner[$j + 1])
            $j++
          } elseif ($vc -eq '"' -and ($j + 1) -lt $inner.Length -and $inner[$j + 1] -eq '"') {
            [void]$vsb.Append('"')
            $j++
          } else {
            [void]$vsb.Append($vc)
          }
        }
        $val = $vsb.ToString().Trim()
      }
      if ($key -eq 'O' -or $key -eq 'OID.2.5.4.10') {
        if ($trustedNames -ccontains $val) { $hasTrustedOrg = $true }
        else { return $false }
      } elseif ($key -eq 'CN' -or $key -eq 'OID.2.5.4.3') {
        if ($trustedNames -ccontains $val) { $hasTrustedCn = $true }
        else { return $false }
      }
    }
    return ($hasTrustedOrg -and $hasTrustedCn)
  }

  # Verify Authenticode signature BEFORE executing $NodeExe
  if (-not $AllowUnsignedNode) {
    $NodeSig = Get-AuthenticodeSignature -FilePath $NodeExe
    $SignerSubject = if ($NodeSig.SignerCertificate) { [string]$NodeSig.SignerCertificate.Subject } else { '' }
    if ($NodeSig.Status -ne 'Valid' -or -not (Test-TrustedNodeSignerSubject $SignerSubject)) {
      throw "Refusing to bundle unverified node.exe at $NodeExe (Status=$($NodeSig.Status), Signer='$SignerSubject'). Pass -AllowUnsignedNode only for local unsigned builds."
    }
  }
  $NodeExeHash = (Get-FileHash -LiteralPath $NodeExe -Algorithm SHA256).Hash

  $NodeMeta = (& $NodeExe -p "process.arch + ' ' + process.versions.node" 2>$null)
  if ($LASTEXITCODE -ne 0 -or -not $NodeMeta) {
    throw "Failed to inspect Node.js architecture and version at $NodeExe"
  }
  $NodeParts = $NodeMeta.Trim().Split(' ')
  $NodeArch = $NodeParts[0]
  $NodeVerStr = if ($NodeParts.Count -ge 2) { $NodeParts[1] } else { '' }
  $NodeMajor = 0
  $NodeMinor = 0
  if ($NodeVerStr -match '^(\d+)\.(\d+)\.') {
    $NodeMajor = [int]$Matches[1]
    $NodeMinor = [int]$Matches[2]
  }
  if ($NodeArch -ne 'x64' -or $NodeMajor -lt 22 -or ($NodeMajor -eq 22 -and $NodeMinor -lt 15)) {
    throw "Bundled node.exe must be x64 Node.js >= 22.15 (found arch='$NodeArch', version='$NodeVerStr' at $NodeExe)."
  }

  Write-Output "[3/5] Staging self-contained app payload (bundling $NodeExe)..."
  if (Test-Path $ReleaseDir) { Remove-Item $ReleaseDir -Recurse -Force }
  New-Item -ItemType Directory -Path $StageInstall, $StagePortable | Out-Null

  function Copy-AppPayload([string]$TargetDir, [bool]$PortableMode) {
    New-Item -ItemType Directory -Path (Join-Path $TargetDir 'runtime') -Force | Out-Null
    Copy-Item (Join-Path $Root 'DGC_RigPulse.exe') (Join-Path $TargetDir 'DGC_RigPulse.exe')
    $CopiedNodeExe = Join-Path $TargetDir 'runtime\node.exe'
    Copy-Item $NodeExe $CopiedNodeExe
    if ((Get-FileHash -LiteralPath $CopiedNodeExe -Algorithm SHA256).Hash -ne $NodeExeHash) {
      throw "Copied runtime\node.exe SHA-256 mismatch against verified $NodeExe"
    }

    # Include Node.js LICENSE notice alongside bundled node.exe for open-source compliance
    $NodeLicense = Join-Path (Split-Path -Parent $NodeExe) 'LICENSE'
    $OutNodeLicense = Join-Path $TargetDir 'runtime\NODEJS-LICENSE.txt'
    if (Test-Path $NodeLicense) {
      Copy-Item $NodeLicense $OutNodeLicense
    } else {
      $RawNodeVer = (& $NodeExe -v 2>$null)
      if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace([string]$RawNodeVer)) {
        throw "Failed to determine Node.js version string from $NodeExe"
      }
      $NodeVer = ([string]$RawNodeVer).Trim()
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
  # Build ZIP with POSIX '/' entry names for cross-platform unzip compatibility
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $stageFull = ([System.IO.Path]::GetFullPath($StagePortable)).TrimEnd('\', '/') + '\'
  $zipArchive = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    Get-ChildItem -Path $StagePortable -Recurse -File -Force | ForEach-Object {
      $relEntry = $_.FullName.Substring($stageFull.Length).Replace('\', '/')
      [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zipArchive,
        $_.FullName,
        $relEntry,
        [System.IO.Compression.CompressionLevel]::Optimal
      )
    }
  } finally {
    $zipArchive.Dispose()
  }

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
    & $IsccExe "/DMyAppVersion=$Version" "/DMyAppWinVersion=$WinVersion" "/DStageDir=$StageInstall" "/DOutputDir=$ReleaseDir" (Join-Path $Root 'scripts\DGC_RigPulse.iss')
    if ($LASTEXITCODE -ne 0) { throw "ISCC.exe failed ($LASTEXITCODE)" }
  } elseif ($RequireInstaller) {
    throw 'Inno Setup (ISCC.exe) is required when -RequireInstaller is set, but was not found.'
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

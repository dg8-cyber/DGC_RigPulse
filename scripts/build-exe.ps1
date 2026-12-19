$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$LauncherDir = Join-Path $Root 'launcher'
$IconPath = Join-Path $LauncherDir 'rigpulse.ico'
$CsPath = Join-Path $LauncherDir 'RigPulseLauncher.cs'
$ManifestPath = Join-Path $LauncherDir 'app.manifest'
$OutExe = Join-Path $Root 'RigPulse.exe'
$CscExe = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path $CscExe)) {
  throw "C# compiler not found at $CscExe"
}

# 1. Generate crisp multi-size RigPulse.ico (Charcoal rounded square + Emerald pulse line)
Add-Type -AssemblyName System.Drawing

function New-RigPulseBitmap([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  $pad = [float]($size * 0.06)
  $rectSize = [float]($size - $pad * 2)
  $radius = [float]($size * 0.24)

  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $radius * 2
  $path.AddArc($pad, $pad, $d, $d, 180, 90)
  $path.AddArc($pad + $rectSize - $d, $pad, $d, $d, 270, 90)
  $path.AddArc($pad + $rectSize - $d, $pad + $rectSize - $d, $d, $d, 0, 90)
  $path.AddArc($pad, $pad + $rectSize - $d, $d, $d, 90, 90)
  $path.CloseFigure()

  $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 24, 25, 29))
  $g.FillPath($bgBrush, $path)

  $penWidth = [math]::Max(1.6, $size * 0.085)
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 16, 185, 129), $penWidth)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

  $pts = [System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF(($size * 0.20), ($size * 0.54))),
    (New-Object System.Drawing.PointF(($size * 0.35), ($size * 0.54))),
    (New-Object System.Drawing.PointF(($size * 0.44), ($size * 0.31))),
    (New-Object System.Drawing.PointF(($size * 0.57), ($size * 0.69))),
    (New-Object System.Drawing.PointF(($size * 0.65), ($size * 0.54))),
    (New-Object System.Drawing.PointF(($size * 0.80), ($size * 0.54)))
  )
  $g.DrawLines($pen, $pts)

  $pen.Dispose()
  $bgBrush.Dispose()
  $path.Dispose()
  $g.Dispose()
  return $bmp
}

# Write PNG-compressed multi-resolution ICO (16, 32, 48, 256)
$sizes = @(16, 32, 48, 256)
$pngBlobs = @()
foreach ($sz in $sizes) {
  $bmp = New-RigPulseBitmap $sz
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngBlobs += ,($ms.ToArray())
  $ms.Dispose()
  $bmp.Dispose()
}

$fs = [System.IO.File]::Open($IconPath, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)
# ICONDIR header
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$sizes.Count)

$offset = 6 + ($sizes.Count * 16)
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $sz = $sizes[$i]
  $blob = $pngBlobs[$i]
  $bw.Write([byte]($(if ($sz -eq 256) { 0 } else { $sz })))
  $bw.Write([byte]($(if ($sz -eq 256) { 0 } else { $sz })))
  $bw.Write([byte]0)
  $bw.Write([byte]0)
  $bw.Write([uint16]1)
  $bw.Write([uint16]32)
  $bw.Write([uint32]$blob.Length)
  $bw.Write([uint32]$offset)
  $offset += $blob.Length
}
foreach ($blob in $pngBlobs) {
  $bw.Write($blob)
}
$bw.Dispose()
$fs.Dispose()

# 2. Compile native Windows winexe with UAC requireAdministrator manifest & embedded icon
& $CscExe `
  /nologo `
  /target:winexe `
  /platform:x64 `
  /optimize+ `
  "/out:$OutExe" `
  "/win32manifest:$ManifestPath" `
  "/win32icon:$IconPath" `
  /reference:System.dll `
  /reference:System.Windows.Forms.dll `
  $CsPath

if ($LASTEXITCODE -ne 0) {
  throw "csc.exe failed with exit code $LASTEXITCODE"
}

$info = Get-Item $OutExe
Write-Output ("Built {0} ({1:N1} KB)" -f $info.FullName, ($info.Length / 1KB))

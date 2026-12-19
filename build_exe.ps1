# Builds Verriera Notes.exe using Windows' built-in .NET Framework C# compiler (no extra SDKs needed).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$launcherDir = Join-Path $root 'launcher'
$ico = Join-Path $launcherDir 'verriera-notes.ico'
$src = Join-Path $launcherDir 'VerrieraNotesLauncher.cs'
$exe = Join-Path $root 'Verriera Notes.exe'

if (-not (Test-Path -LiteralPath $csc)) {
    throw "csc.exe not found at $csc"
}

# Generate crisp architectural Verriera Notes V icon (gold wings + diamond, 16..256 PNG-in-ICO).
Add-Type -AssemblyName System.Drawing
$pngs = @()
foreach ($n in 16, 24, 32, 48, 192, 256, 512) {
    $bmp = New-Object System.Drawing.Bitmap $n, $n
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.Clear([System.Drawing.Color]::Transparent)

    $scale = $n / 64.0
    $g.ScaleTransform($scale, $scale)

    # Dark obsidian rounded square base plate (for taskbar contrast)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $r = 12.0; $s = 60.0; $o = 2.0
    $path.AddArc($o, $o, $r * 2, $r * 2, 180, 90)
    $path.AddArc($o + $s - $r * 2, $o, $r * 2, $r * 2, 270, 90)
    $path.AddArc($o + $s - $r * 2, $o + $s - $r * 2, $r * 2, $r * 2, 0, 90)
    $path.AddArc($o, $o + $s - $r * 2, $r * 2, $r * 2, 90, 90)
    $path.CloseFigure()
    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(13, 16, 23))
    $g.FillPath($bgBrush, $path)
    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 229, 169, 76), 1.5)
    $g.DrawPath($borderPen, $path)

    function Pt([float]$x, [float]$y) { New-Object System.Drawing.PointF($x, $y) }

    # Subtle daylight shaft from the open skylight (flush with wing apex)
    $rayPts = [System.Drawing.PointF[]]@( (Pt 29.5 53), (Pt 34.5 53), (Pt 41 27), (Pt 23 27) )
    $rayBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (Pt 32 53.5), (Pt 32 26.5),
        [System.Drawing.Color]::FromArgb(115, 255, 232, 173),
        [System.Drawing.Color]::FromArgb(0, 229, 169, 76)
    )
    $rayBrush.WrapMode = [System.Drawing.Drawing2D.WrapMode]::TileFlipXY
    $g.FillPolygon($rayBrush, $rayPts)

    # Left wing
    $lPts = [System.Drawing.PointF[]]@( (Pt 10 11), (Pt 24 53), (Pt 29.5 53), (Pt 19.5 11) )
    $lBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (Pt 18 11), (Pt 22 53),
        [System.Drawing.Color]::FromArgb(243, 230, 202),
        [System.Drawing.Color]::FromArgb(166, 108, 26)
    )
    $lBrush.WrapMode = [System.Drawing.Drawing2D.WrapMode]::TileFlipXY
    $g.FillPolygon($lBrush, $lPts)

    # Right wing
    $rPts = [System.Drawing.PointF[]]@( (Pt 54 11), (Pt 40 53), (Pt 34.5 53), (Pt 44.5 11) )
    $rBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (Pt 46 11), (Pt 42 53),
        [System.Drawing.Color]::FromArgb(250, 232, 190),
        [System.Drawing.Color]::FromArgb(132, 82, 18)
    )
    $rBrush.WrapMode = [System.Drawing.Drawing2D.WrapMode]::TileFlipXY
    $g.FillPolygon($rBrush, $rPts)

    # Central diamond
    $gPts = [System.Drawing.PointF[]]@( (Pt 32 36), (Pt 41.5 23.5), (Pt 32 11), (Pt 22.5 23.5) )
    $gBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (Pt 32 11), (Pt 32 36),
        [System.Drawing.Color]::FromArgb(255, 240, 200),
        [System.Drawing.Color]::FromArgb(190, 120, 25)
    )
    $g.FillPolygon($gBrush, $gPts)

    # Center keystone pin
    $kPts = [System.Drawing.PointF[]]@( (Pt 32 28), (Pt 35.5 23.5), (Pt 32 19), (Pt 28.5 23.5) )
    $kBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(190, 13, 16, 23))
    $g.FillPolygon($kBrush, $kPts)

    $kBrush.Dispose(); $gBrush.Dispose(); $rBrush.Dispose(); $lBrush.Dispose(); $rayBrush.Dispose()
    $borderPen.Dispose(); $bgBrush.Dispose(); $path.Dispose(); $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    if ($n -in 192, 512) {
        [System.IO.File]::WriteAllBytes((Join-Path $root "app\public\icon-$n.png"), $ms.ToArray())
    } else {
        $pngs += , @($n, $ms.ToArray())
    }
    $ms.Dispose()
}

$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$pngs.Count)
$off = 6 + 16 * $pngs.Count
foreach ($x in $pngs) {
    $d = [byte]($x[0] % 256)
    $w.Write($d); $w.Write($d); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([uint16]1); $w.Write([uint16]32)
    $w.Write([uint32]$x[1].Length); $w.Write([uint32]$off)
    $off += $x[1].Length
}
foreach ($x in $pngs) { $w.Write([byte[]]$x[1]) }
[System.IO.File]::WriteAllBytes($ico, $out.ToArray())
$w.Dispose(); $out.Dispose()

# Compile native x64 GUI executable (no console flash; icon only in .rsrc, not duplicated in .text)
& $csc /nologo /target:winexe /platform:x64 /optimize+ /warn:3 `
    "/out:$exe" `
    "/win32icon:$ico" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Core.dll /r:System.dll `
    "$src"

if ($LASTEXITCODE -ne 0) {
    throw "Build failed ($LASTEXITCODE)"
}

$info = Get-Item -LiteralPath $exe
Write-Output ("Built {0} ({1:N0} bytes)" -f $info.FullName, $info.Length)

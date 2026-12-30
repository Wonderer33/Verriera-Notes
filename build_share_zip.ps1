# Creates a clean, privacy-safe Verriera Notes-Share.zip (excludes your personal vault/, logs/, node_modules/, .venv/).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$distHtml = Join-Path $root 'app\dist\index.html'
$exe = Join-Path $root 'Verriera Notes.exe'
$zipOut = Join-Path $root 'Verriera Notes-Share.zip'
$stage = Join-Path $env:TEMP ('verriera_notes_share_stage_' + [Guid]::NewGuid().ToString('N').Substring(0, 8))

if (-not (Test-Path -LiteralPath $distHtml)) {
    throw "Frontend not built. Run npm.cmd run build in app/ first."
}
if (-not (Test-Path -LiteralPath $exe)) {
    throw "Verriera Notes.exe missing. Run build_exe.ps1 first."
}

New-Item -ItemType Directory -Force -Path $stage | Out-Null
try {
    # Copy runtime essentials ONLY — never vault/, logs/, cloud_key.json, node_modules/, or .venv/
    Copy-Item -LiteralPath (Join-Path $root 'Verriera Notes.exe') -Destination $stage
    Copy-Item -LiteralPath (Join-Path $root 'server.py') -Destination $stage
    # Backend package: Python sources only (no __pycache__)
    Get-ChildItem -LiteralPath (Join-Path $root 'verriera_notes') -Recurse -Filter '*.py' | ForEach-Object {
        $dest = Join-Path $stage $_.FullName.Substring($root.Length).TrimStart('\')
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $dest
    }
    Copy-Item -LiteralPath (Join-Path $root 'Setup.cmd') -Destination $stage
    Copy-Item -LiteralPath (Join-Path $root 'setup.ps1') -Destination $stage
    Copy-Item -LiteralPath (Join-Path $root 'StartVerrieraNotes.cmd') -Destination $stage
    Copy-Item -LiteralPath (Join-Path $root 'SHARE_README.md') -Destination (Join-Path $stage 'README.md')

    foreach ($name in 'LICENSE', 'THIRD_PARTY_NOTICES.txt', 'requirements.txt') {
        Copy-Item -LiteralPath (Join-Path $root $name) -Destination $stage
    }
    $stageDist = Join-Path $stage 'app\dist'
    New-Item -ItemType Directory -Force -Path $stageDist | Out-Null
    foreach ($name in 'index.html', 'manifest.json', 'favicon.svg', 'icon-192.png', 'icon-512.png', 'sw.js', 'pcm-worklet.js') {
        Copy-Item -LiteralPath (Join-Path $root "app\dist\$name") -Destination $stageDist
    }
    $assets = Join-Path $stageDist 'assets'
    New-Item -ItemType Directory -Path $assets | Out-Null
    $refs = [regex]::Matches([IO.File]::ReadAllText($distHtml), '/assets/(index-[\w-]+\.(js|css))"')
    if ($refs.Count -ne 2) { throw "Expected one JS and one CSS bundle. Check app/dist/index.html." }
    foreach ($asset in $refs) {
        Copy-Item -LiteralPath (Join-Path $root ('app\dist\assets\' + $asset.Groups[1].Value)) -Destination $assets
    }

    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zipOut -CompressionLevel Optimal -Force
    $info = Get-Item -LiteralPath $zipOut
    Write-Output ("Created {0} ({1:N1} KB)" -f $info.FullName, ($info.Length / 1KB))
} finally {
    if (Test-Path -LiteralPath $stage) {
        Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
}

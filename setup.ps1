# Verriera Notes - Hardware-Aware One-Time Setup
# Detects GPU / CPU / RAM and installs only what makes sense for this PC.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$venvDir = Join-Path $root '.venv'
$venvPy = Join-Path $venvDir 'Scripts\python.exe'

Write-Host ""
Write-Host "=== Verriera Notes One-Time Setup ===" -ForegroundColor Yellow
Write-Host ""

# Check the actual interpreter, including existing environments and Windows aliases.
function Test-Interpreter([string]$command) {
    try {
        & $command -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) and sys.maxsize > 2**32 else 1)" 2>$null
        return $LASTEXITCODE -eq 0
    } catch { return $false }
}

if (Test-Path -LiteralPath $venvPy) {
    if (-not (Test-Interpreter $venvPy)) { throw "The existing .venv needs 64-bit Python 3.10+." }
} else {
    $sysPy = $null
    $interpreters = Get-Command python.exe, py.exe -CommandType Application -ErrorAction SilentlyContinue
    foreach ($found in $interpreters) {
        if (Test-Interpreter $found.Source) {
            $sysPy = $found.Source
            break
        }
    }
    if (-not $sysPy) {
        throw "Install 64-bit Python 3.12 from https://www.python.org/downloads/ with Add Python to PATH, then run Setup.cmd again."
    }
    & $sysPy -m venv "$venvDir"
    if ($LASTEXITCODE -ne 0) { throw "Failed to create virtual environment." }
}

Write-Host "Installing Verriera Notes server dependencies..." -ForegroundColor Cyan
& $venvPy -m pip install -r (Join-Path $root 'requirements.txt') --quiet
if ($LASTEXITCODE -ne 0) { throw "Core dependency install failed." }

# 4. Detect hardware profile
$hasGpu = $false
$gpuInfo = ""
try {
    $out = & nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) {
        $hasGpu = $true
        $gpuInfo = ($out | Select-Object -First 1).Trim()
    }
} catch {}

$cores = [Environment]::ProcessorCount
$ramGb = 0
try {
    $mem = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
    $ramGb = [math]::Round($mem / 1GB, 1)
} catch {}

Write-Host ""
$memory = if ($ramGb -gt 0) { "$ramGb GB RAM" } else { "RAM size unavailable" }
Write-Host ("Hardware detected: {0} logical processors, {1}" -f $cores, $memory) -ForegroundColor Gray
if ($hasGpu) {
    Write-Host ("NVIDIA GPU found:  {0}" -f $gpuInfo) -ForegroundColor Green
    Write-Host ""
    Write-Host "Recommended: Install local GPU Whisper for fast, private, offline voice dictation in any of Whisper's ~100 languages."
    $ans = Read-Host "Install local faster-whisper + CUDA libraries now? (y/N)"
    if ($ans -match '^[Yy]') {
        Write-Host "Installing faster-whisper + CUDA runtime..." -ForegroundColor Cyan
        & $venvPy -m pip install faster-whisper==1.2.1 'nvidia-cublas-cu12==12.9.2.10' 'nvidia-cudnn-cu12>=9,<10'
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Whisper install had warnings/errors - Verriera Notes will still work using Live Voice, Voice Clips, and Cloud API." -ForegroundColor Yellow
        }
    }
} else {
    Write-Host "No dedicated NVIDIA GPU detected - running Verriera Notes in Light / Laptop mode." -ForegroundColor Yellow
    Write-Host ""
    Write-Host "Already ready with ZERO heavy downloads:" -ForegroundColor Green
    Write-Host "  - Offline Voice Clips (record & replay in any room)"
    Write-Host "  - Live Browser Dictation + Windows Win+H"
    Write-Host "  - Text-to-Speech Read Aloud"
    Write-Host "  - Optional Cloud Whisper API (paste a Groq/OpenAI key in Settings)"
    Write-Host ""
    $ans = Read-Host "Optional: install lightweight CPU faster-whisper (base/small, ~200-500MB later)? (y/N)"
    if ($ans -match '^[Yy]') {
        Write-Host "Installing CPU-friendly faster-whisper..." -ForegroundColor Cyan
        & $venvPy -m pip install faster-whisper==1.2.1
        if ($LASTEXITCODE -ne 0) { Write-Warning "Local transcription was not installed." }
    }
}

Write-Host ""
Write-Host "Setup complete. Start the built app with StartVerrieraNotes.cmd." -ForegroundColor Green

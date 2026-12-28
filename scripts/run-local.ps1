<#
.SYNOPSIS
    Run RxBridge AI locally on Windows PowerShell 5.1.
.DESCRIPTION
    Builds frontend/dist if missing (or when -Build is passed), ensures
    backend\.venv exists with dependencies installed, and launches FastAPI
    serving the built React app, REST API, and WebSocket proxy on one port.
.PARAMETER Build
    Force rebuilding frontend/dist and reinstalling Python requirements.
.PARAMETER Dev
    Start only the FastAPI backend with --reload and print the Vite dev server
    command for frontend hot reloading on http://localhost:5173.
.PARAMETER Port
    TCP port for the FastAPI server. Defaults to 8080.
#>
[CmdletBinding()]
param(
    [switch]$Build,
    [switch]$Dev,
    [int]$Port = 8080
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"
$VenvDir = Join-Path $BackendDir ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$VenvPip = Join-Path $VenvDir "Scripts\pip.exe"
$DistDir = Join-Path $FrontendDir "dist"

Write-Host "RxBridge AI workspace: $RepoRoot"

if (-not (Test-Path $BackendDir)) {
    throw "Missing backend directory at $BackendDir"
}

if (-not (Test-Path $VenvPython)) {
    Write-Host "Creating Python virtual environment at $VenvDir"
    python -m venv $VenvDir
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to create Python virtual environment."
    }
}

$RequirementsFile = Join-Path $BackendDir "requirements.txt"
$NeedPipInstall = $Build.IsPresent
if (-not $NeedPipInstall) {
    & $VenvPython -c "import fastapi, uvicorn" 2>$null
    if ($LASTEXITCODE -ne 0) {
        $NeedPipInstall = $true
    }
}

if ($NeedPipInstall -and (Test-Path $RequirementsFile)) {
    Write-Host "Installing backend dependencies from $RequirementsFile"
    & $VenvPip install --no-cache-dir -r $RequirementsFile
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install backend dependencies."
    }
}

if (-not $Dev.IsPresent) {
    $NeedFrontendBuild = $Build.IsPresent -or (-not (Test-Path (Join-Path $DistDir "index.html")))
    if ($NeedFrontendBuild) {
        if (-not (Test-Path (Join-Path $FrontendDir "package.json"))) {
            throw "Missing frontend/package.json at $FrontendDir"
        }
        Push-Location $FrontendDir
        try {
            if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
                Write-Host "Installing frontend dependencies with npm ci"
                npm ci
                if ($LASTEXITCODE -ne 0) {
                    throw "npm ci failed."
                }
            }
            Write-Host "Building frontend production bundle into $DistDir"
            npm run build
            if ($LASTEXITCODE -ne 0) {
                throw "npm run build failed."
            }
        }
        finally {
            Pop-Location
        }
    }
}

if (-not $env:DATA_DIR) {
    $env:DATA_DIR = Join-Path $RepoRoot "tmp_data"
}
if (-not (Test-Path $env:DATA_DIR)) {
    New-Item -ItemType Directory -Path $env:DATA_DIR -Force | Out-Null
}
$env:PORT = "$Port"
$env:STATIC_DIR = $DistDir

if ([string]::IsNullOrWhiteSpace($env:GOOGLE_API_KEY) -and [string]::IsNullOrWhiteSpace($env:GEMINI_API_KEY)) {
    Write-Host "Mode: Offline Judge Demo Mode (GEMINI_API_KEY and GOOGLE_API_KEY are unset)"
} else {
    Write-Host "Mode: Live Gemini Mode (API key configured)"
}

if ([string]::IsNullOrWhiteSpace($env:GOOGLE_CLOUD_PROJECT)) {
    Write-Host "Storage: Local SQLite and disk ($env:DATA_DIR)"
} else {
    Write-Host "Storage: Cloud Firestore and GCS (project $env:GOOGLE_CLOUD_PROJECT)"
}

Push-Location $BackendDir
try {
    if ($Dev.IsPresent) {
        Write-Host "Starting FastAPI backend with reload on http://127.0.0.1:$Port"
        Write-Host "In a second PowerShell window, run: cd frontend; npm run dev"
        & $VenvPython -m uvicorn app.main:app --host 127.0.0.1 --port $Port --reload
    } else {
        Write-Host "Starting RxBridge AI on http://127.0.0.1:$Port"
        & $VenvPython -m uvicorn app.main:app --host 127.0.0.1 --port $Port
    }
}
finally {
    Pop-Location
}

<#
.SYNOPSIS
    Deploy RxBridge AI from source to Google Cloud Run.
.DESCRIPTION
    Follows the 4-step gcloud validation workflow: validates leaf-level syntax
    with `gcloud help run deploy`, verifies flags and prints the exact command,
    warns before executing, and runs `gcloud run deploy` with explicit project,
    region, port, --no-invoker-iam-check, and --quiet. Never hardcodes secrets.
.PARAMETER ProjectId
    Target Google Cloud project ID.
.PARAMETER Region
    Cloud Run region. Defaults to asia-south1.
.PARAMETER ServiceName
    Cloud Run service name (49 characters or fewer). Defaults to rxbridge-ai.
.PARAMETER GeminiSecretName
    Optional Secret Manager secret name holding GOOGLE_API_KEY. Wired via
    --set-secrets=GOOGLE_API_KEY=<name>:latest.
.PARAMETER GcsBucket
    Optional GCS bucket name. When set, enables Cloud Firestore and GCS mode
    by setting GOOGLE_CLOUD_PROJECT and GCS_BUCKET.
.PARAMETER ServiceAccount
    Optional runtime service account email with least-privilege IAM roles.
.PARAMETER WhatIfDeploy
    Print and validate the command without running the deployment.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$ProjectId,

    [string]$Region = "asia-south1",
    [string]$ServiceName = "rxbridge-ai",
    [string]$GeminiSecretName = "",
    [string]$GcsBucket = "",
    [string]$ServiceAccount = "",
    [switch]$WhatIfDeploy
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

if (-not (Get-Command gcloud -ErrorAction SilentlyContinue)) {
    throw "gcloud CLI is not installed or not on PATH. Install it manually before deploying."
}

Write-Host "Step 1: Validating leaf-level syntax with 'gcloud help run deploy'"
$HelpOutput = gcloud help run deploy 2>&1
if ($LASTEXITCODE -ne 0) {
    throw "gcloud help run deploy failed: $HelpOutput"
}

$RequiredFlags = @("--source", "--region", "--project", "--port", "--no-invoker-iam-check", "--quiet")
foreach ($Flag in $RequiredFlags) {
    if (-not ($HelpOutput | Select-String -SimpleMatch -Quiet $Flag)) {
        throw "Expected flag '$Flag' was not found in 'gcloud help run deploy' output."
    }
}
Write-Host "Step 2: Confirmed required flags are supported by this gcloud CLI version."

$DeployArgs = @(
    "run", "deploy", $ServiceName,
    "--source", ".",
    "--region", $Region,
    "--project", $ProjectId,
    "--port", "8080",
    "--no-invoker-iam-check",
    "--quiet"
)

$EnvVars = @(
    "GEMINI_MODEL=gemini-helium",
    "GEMINI_LIVE_MODEL=gemini-live-1",
    "EPHEMERAL_TTL_SECONDS=1800",
    "STATIC_DIR=/app/frontend/dist",
    "DATA_DIR=/app/tmp_data"
)
if (-not [string]::IsNullOrWhiteSpace($GcsBucket)) {
    $EnvVars += "GOOGLE_CLOUD_PROJECT=$ProjectId"
    $EnvVars += "GCS_BUCKET=$GcsBucket"
}
$DeployArgs += "--set-env-vars=$($EnvVars -join ',')"

if (-not [string]::IsNullOrWhiteSpace($GeminiSecretName)) {
    $DeployArgs += "--set-secrets=GOOGLE_API_KEY=${GeminiSecretName}:latest"
}

if (-not [string]::IsNullOrWhiteSpace($ServiceAccount)) {
    $DeployArgs += "--service-account=$ServiceAccount"
}

Write-Host ""
Write-Host "Step 3: Deployment command preview (note: gcloud run deploy does not support --dry-run):"
Write-Host "  gcloud $($DeployArgs -join ' ')"
Write-Host ""
Write-Host "WARNING: This command deploys a publicly accessible Cloud Run service (--no-invoker-iam-check)"
Write-Host "         in project '$ProjectId' and region '$Region', and may incur Google Cloud charges."
Write-Host "         Ensure .gcloudignore excludes .env, backend/.venv, frontend/node_modules, and tmp_data."

if ($WhatIfDeploy.IsPresent) {
    Write-Host "WhatIfDeploy was specified. Exiting without deploying."
    exit 0
}

$Confirmation = Read-Host "Type YES to continue with deployment"
if ($Confirmation -ne "YES") {
    Write-Host "Deployment cancelled."
    exit 0
}

Write-Host "Step 4: Deploying $ServiceName to Cloud Run..."
Push-Location $RepoRoot
try {
    & gcloud @DeployArgs
    if ($LASTEXITCODE -ne 0) {
        throw "gcloud run deploy failed with exit code $LASTEXITCODE."
    }
    Write-Host "Fetching deployed service URL..."
    gcloud run services describe $ServiceName --region $Region --project $ProjectId --format="value(status.url)" --quiet
}
finally {
    Pop-Location
}

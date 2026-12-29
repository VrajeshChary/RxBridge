<#
.SYNOPSIS
    Idempotent GCP infrastructure provisioning for RxBridge AI (gdp-event-5oh2qd / asia-south1).
.DESCRIPTION
    1. Enables all 11 required GCP APIs.
    2. Stores GEMINI_API_KEY (from local .env) into Secret Manager secret 'gemini-api-key'
       and optional GEMINI_INTERACTIONS_API_KEY (or -InteractionsApiKey) into 'gemini-interactions-key'.
    3. Creates a Firestore Native database in asia-south1 ((default) or named rxbridge) + TTL on sessions.expire_at.
    4. Creates private 24h-TTL GCS bucket gs://<BucketName> with uniform IAM and public access prevention.
    5. Creates least-privilege runtime SA rxbridge-run-sa@<ProjectId>.iam.gserviceaccount.com (fallback to default
       compute SA only if IAM blocks SA creation) and binds scoped roles.
    6. Applies Artifact Registry cleanup policy on cloud-run-source-deploy (if the repo already exists).
#>
[CmdletBinding()]
param(
    [string]$ProjectId = "gdp-event-5oh2qd",
    [string]$Region = "asia-south1",
    [string]$BucketName = "rxbridge-uploads-gdp-event-5oh2qd",
    [string]$ArtifactRepo = "cloud-run-source-deploy",
    [string]$SecretName = "gemini-api-key",
    [string]$InteractionsSecretName = "gemini-interactions-key",
    [string]$RunSaId = "rxbridge-run-sa",
    [string]$DefaultComputeSa = "441597538998-compute@developer.gserviceaccount.com",
    [string]$InteractionsApiKey = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$EnvFile = Join-Path $RepoRoot ".env"
$LifecycleFile = Join-Path $PSScriptRoot "lifecycle-24h.json"
$ArPolicyFile = Join-Path $PSScriptRoot "ar-cleanup-policy.json"

if (-not (Get-Command gcloud -ErrorAction SilentlyContinue)) {
    throw "gcloud CLI is not installed or not on PATH."
}

function Set-GcpSecretValue {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$Value
    )
    $CleanVal = $Value.Trim()
    if ([string]::IsNullOrEmpty($CleanVal)) {
        return $false
    }
    $PrevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $Exists = $false
    try {
        $null = gcloud secrets describe $Name --project=$ProjectId --format="value(name)" --quiet 2>&1
        $Exists = ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $PrevEap
    }

    if (-not $Exists) {
        # Create Secret Manager secret container with automatic replication.
        gcloud secrets create $Name --replication-policy="automatic" --project=$ProjectId --quiet
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to create secret '$Name' (exit $LASTEXITCODE)."
        }
    }

    # Write clean UTF-8 bytes without BOM or trailing newline to a temp file, upload, then remove immediately.
    $TmpFile = [System.IO.Path]::GetTempFileName()
    try {
        $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($TmpFile, $CleanVal, $Utf8NoBom)
        gcloud secrets versions add $Name --data-file=$TmpFile --project=$ProjectId --quiet | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to add version to secret '$Name' (exit $LASTEXITCODE)."
        }
    } finally {
        if (Test-Path $TmpFile) {
            Remove-Item -Force $TmpFile
        }
    }
    Write-Host "  Stored secret '$Name' (latest version updated; value never printed)."
    return $true
}

Write-Host "1/6 Enabling required APIs on $ProjectId..."
$RequiredApis = @(
    "run.googleapis.com",
    "cloudbuild.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "firestore.googleapis.com",
    "storage.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "cloudtrace.googleapis.com",
    "generativelanguage.googleapis.com",
    "aiplatform.googleapis.com"
)
# Enable all required Google Cloud APIs in a single idempotent call.
gcloud services enable @RequiredApis --project=$ProjectId --quiet
if ($LASTEXITCODE -ne 0) {
    throw "Failed to enable required APIs (exit $LASTEXITCODE)."
}

Write-Host "2/6 Storing Gemini secret(s) in Secret Manager..."
$EnvMap = @{}
if (Test-Path $EnvFile) {
    foreach ($Line in Get-Content $EnvFile) {
        if ($Line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$') {
            $EnvMap[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
        }
    }
}
$PrimaryKey = $EnvMap["GEMINI_API_KEY"]
if ([string]::IsNullOrWhiteSpace($PrimaryKey)) {
    $PrimaryKey = $EnvMap["GOOGLE_API_KEY"]
}
if ([string]::IsNullOrWhiteSpace($PrimaryKey)) {
    throw "GEMINI_API_KEY (or GOOGLE_API_KEY) not found in local .env."
}
$null = Set-GcpSecretValue -Name $SecretName -Value $PrimaryKey

$SecondaryKey = $InteractionsApiKey
if ([string]::IsNullOrWhiteSpace($SecondaryKey)) {
    $SecondaryKey = $env:GEMINI_INTERACTIONS_API_KEY
}
if ([string]::IsNullOrWhiteSpace($SecondaryKey) -and $EnvMap.ContainsKey("GEMINI_INTERACTIONS_API_KEY")) {
    $SecondaryKey = $EnvMap["GEMINI_INTERACTIONS_API_KEY"]
}
$HasInteractionsSecret = $false
if (-not [string]::IsNullOrWhiteSpace($SecondaryKey)) {
    $HasInteractionsSecret = Set-GcpSecretValue -Name $InteractionsSecretName -Value $SecondaryKey
} else {
    $PrevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $null = gcloud secrets describe $InteractionsSecretName --project=$ProjectId --format="value(name)" --quiet 2>&1
        $HasInteractionsSecret = ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $PrevEap
    }
}

Write-Host "3/6 Inspecting / creating Firestore Native database in $Region..."
# List existing Firestore databases as JSON to detect mode and naming.
$DbListJson = ""
$PrevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $DbListJson = gcloud firestore databases list --project=$ProjectId --format="json" --quiet 2>$null
} finally {
    $ErrorActionPreference = $PrevEap
}
$Databases = @()
if (-not [string]::IsNullOrWhiteSpace($DbListJson)) {
    $Parsed = $DbListJson | ConvertFrom-Json
    if ($Parsed) {
        $Databases = @($Parsed)
    }
}

$DefaultDb = $Databases | Where-Object { $_.name -like "*/databases/(default)" } | Select-Object -First 1
$NamedDb = $Databases | Where-Object { $_.name -like "*/databases/rxbridge" } | Select-Object -First 1
$SelectedDb = "(default)"

if (-not $DefaultDb) {
    Write-Host "Creating (default) Firestore Native database in $Region..."
    # Create the (default) Firestore Native database in asia-south1.
    gcloud firestore databases create --database="(default)" --location=$Region --type=firestore-native --project=$ProjectId --quiet
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to create (default) Firestore Native database (exit $LASTEXITCODE)."
    }
    $SelectedDb = "(default)"
} elseif ($DefaultDb.type -eq "DATASTORE_MODE") {
    Write-Host "(default) database is DATASTORE_MODE; using named Firestore Native database 'rxbridge'."
    $SelectedDb = "rxbridge"
    if (-not $NamedDb) {
        # Create named Firestore Native database rxbridge because (default) uses DATASTORE_MODE.
        gcloud firestore databases create --database=rxbridge --location=$Region --type=firestore-native --project=$ProjectId --quiet
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to create named Firestore Native database rxbridge (exit $LASTEXITCODE)."
        }
    }
} else {
    Write-Host "(default) Firestore Native database already exists."
    $SelectedDb = "(default)"
}

$PrevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    # Enable native 24-hour TTL expiration on the sessions.expire_at timestamp field.
    $null = gcloud firestore fields ttls update expire_at --collection-group=sessions --database=$SelectedDb --enable-ttl --async --project=$ProjectId --quiet 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Firestore TTL update returned exit $LASTEXITCODE (may already be active or creating); continuing."
    }
} finally {
    $ErrorActionPreference = $PrevEap
}

Write-Host "4/6 Ensuring GCS uploads bucket gs://$BucketName in $Region..."
$BucketCheckExit = 0
$PrevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $null = gcloud storage buckets describe "gs://$BucketName" --project=$ProjectId --format="value(name)" --quiet 2>&1
    $BucketCheckExit = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $PrevEap
}

if ($BucketCheckExit -ne 0) {
    # Create private uploads bucket with uniform IAM and 24-hour lifecycle delete rule.
    gcloud storage buckets create "gs://$BucketName" --location=$Region --uniform-bucket-level-access --public-access-prevention --lifecycle-file=$LifecycleFile --project=$ProjectId --quiet
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to create bucket gs://$BucketName (exit $LASTEXITCODE)."
    }
} else {
    # Update existing bucket with uniform IAM, public access prevention, and 24-hour lifecycle delete rule.
    gcloud storage buckets update "gs://$BucketName" --lifecycle-file=$LifecycleFile --uniform-bucket-level-access --public-access-prevention --project=$ProjectId --quiet
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to update bucket gs://$BucketName (exit $LASTEXITCODE)."
    }
}

Write-Host "5/6 Creating least-privilege runtime SA $RunSaId@$ProjectId.iam.gserviceaccount.com..."
$ActiveSaEmail = "$RunSaId@$ProjectId.iam.gserviceaccount.com"
$SaReady = $false
$PrevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $null = gcloud iam service-accounts describe $ActiveSaEmail --project=$ProjectId --format="value(email)" --quiet 2>&1
    if ($LASTEXITCODE -eq 0) {
        $SaReady = $true
        Write-Host "  Service account '$ActiveSaEmail' already exists."
    } else {
        gcloud iam service-accounts create $RunSaId --display-name="RxBridge AI Cloud Run runtime" --project=$ProjectId --quiet
        if ($LASTEXITCODE -eq 0) {
            $SaReady = $true
        } else {
            Write-Warning "Could not create $ActiveSaEmail; falling back to $DefaultComputeSa."
            $ActiveSaEmail = $DefaultComputeSa
        }
    }
} finally {
    $ErrorActionPreference = $PrevEap
}

$SaMember = "serviceAccount:$ActiveSaEmail"
# Bind ONLY least-privilege roles required for runtime operation.
gcloud secrets add-iam-policy-binding $SecretName --member=$SaMember --role="roles/secretmanager.secretAccessor" --project=$ProjectId --quiet | Out-Null
if ($HasInteractionsSecret) {
    gcloud secrets add-iam-policy-binding $InteractionsSecretName --member=$SaMember --role="roles/secretmanager.secretAccessor" --project=$ProjectId --quiet | Out-Null
}
gcloud storage buckets add-iam-policy-binding "gs://$BucketName" --member=$SaMember --role="roles/storage.objectAdmin" --project=$ProjectId --quiet | Out-Null

$PrevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    foreach ($Role in @("roles/datastore.user", "roles/logging.logWriter", "roles/cloudtrace.agent")) {
        # Grant project-scoped least-privilege role to runtime SA.
        $null = gcloud projects add-iam-policy-binding $ProjectId --member=$SaMember --role=$Role --quiet 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "Could not bind $Role to $SaMember (exit $LASTEXITCODE); check IAM."
        }
    }
} finally {
    $ErrorActionPreference = $PrevEap
}

Write-Host "6/6 Checking Artifact Registry cleanup policy on $ArtifactRepo..."
$PrevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $null = gcloud artifacts repositories describe $ArtifactRepo --location=$Region --project=$ProjectId --format="value(name)" --quiet 2>&1
    if ($LASTEXITCODE -eq 0) {
        # Keep 5 newest container tags and delete untagged/old images after 7 days.
        gcloud artifacts repositories set-cleanup-policies $ArtifactRepo --location=$Region --policy=$ArPolicyFile --project=$ProjectId --quiet
    } else {
        Write-Host "  Creating Artifact Registry repo '$ArtifactRepo' in $Region with cleanup policy..."
        gcloud artifacts repositories create $ArtifactRepo --repository-format=docker --location=$Region --project=$ProjectId --quiet
        if ($LASTEXITCODE -eq 0) {
            gcloud artifacts repositories set-cleanup-policies $ArtifactRepo --location=$Region --policy=$ArPolicyFile --project=$ProjectId --quiet
        } else {
            Write-Warning "Could not pre-create Artifact Registry repo (Cloud Run deploy will auto-create it; re-run step 6 afterward)."
        }
    }
} finally {
    $ErrorActionPreference = $PrevEap
}

Write-Host ""
Write-Host "Setup complete."
Write-Host "  PROJECT_ID=$ProjectId"
Write-Host "  RUNTIME_SA=$ActiveSaEmail"
Write-Host "  STORAGE_BACKEND=gcp"
Write-Host "  GCS_BUCKET_NAME=$BucketName"
Write-Host "  FIRESTORE_DATABASE=$SelectedDb"
Write-Host "  HAS_INTERACTIONS_SECRET=$HasInteractionsSecret"
exit 0
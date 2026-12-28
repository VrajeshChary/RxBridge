<#
.SYNOPSIS
    Safe, idempotent teardown for RxBridge AI cloud resources.
.DESCRIPTION
    Requires -Confirm flag before deleting any resources. Purges uploaded files
    in GCS, deletes Artifact Registry images in cloud-run-source-deploy, and
    optionally deletes the Cloud Run service rxbridge-ai when -DeleteService is set.
#>
[CmdletBinding()]
param(
    [switch]$Confirm,
    [switch]$DeleteService,
    [string]$ProjectId = "gemini-sprints26hyd-1338",
    [string]$Region = "asia-south1",
    [string]$ServiceName = "rxbridge-ai",
    [string]$BucketName = "rxbridge-uploads-gemini-sprints26hyd-1338",
    [string]$ArtifactRepo = "cloud-run-source-deploy"
)

$ErrorActionPreference = "Stop"

if (-not $Confirm.IsPresent) {
    Write-Host "Dry stop: pass -Confirm to execute teardown on project '$ProjectId'."
    Write-Host "Planned targets:"
    Write-Host "  - Purge objects: gs://$BucketName/**"
    Write-Host "  - Delete AR images in: $Region-docker.pkg.dev/$ProjectId/$ArtifactRepo/$ServiceName"
    if ($DeleteService.IsPresent) {
        Write-Host "  - Delete Cloud Run service: $ServiceName ($Region)"
    }
    exit 0
}

Write-Host "1/3 Purging GCS objects in gs://$BucketName/**..."
# Remove all uploaded prescription and strip objects from the bucket if present.
$PrevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $null = gcloud storage rm --recursive "gs://$BucketName/**" --project=$ProjectId --quiet 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "No objects purged or bucket inaccessible (exit $LASTEXITCODE)."
    }

    Write-Host "2/3 Removing Artifact Registry images for $ServiceName..."
    # List and delete container images for rxbridge-ai inside Artifact Registry.
    $ImagePath = "$Region-docker.pkg.dev/$ProjectId/$ArtifactRepo/$ServiceName"
    $null = gcloud artifacts docker images delete $ImagePath --delete-tags --project=$ProjectId --quiet 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Image cleanup skipped or package absent (exit $LASTEXITCODE)."
    }

    if ($DeleteService.IsPresent) {
        Write-Host "3/3 Deleting Cloud Run service $ServiceName..."
        # Delete the Cloud Run service if -DeleteService was explicitly passed.
        gcloud run services delete $ServiceName --region=$Region --project=$ProjectId --quiet
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "Cloud Run service deletion returned exit $LASTEXITCODE."
        }
    } else {
        Write-Host "3/3 Skipping Cloud Run service deletion (pass -DeleteService to remove it)."
    }
} finally {
    $ErrorActionPreference = $PrevEap
}

Write-Host "Teardown complete."
exit 0

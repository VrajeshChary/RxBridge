#!/usr/bin/env bash
set -euo pipefail

CONFIRM=0
DELETE_SERVICE=0
PROJECT_ID="${PROJECT_ID:-gemini-sprints26hyd-1338}"
REGION="${REGION:-asia-south1}"
SERVICE_NAME="${SERVICE_NAME:-rxbridge-ai}"
BUCKET_NAME="${BUCKET_NAME:-rxbridge-uploads-gemini-sprints26hyd-1338}"
ARTIFACT_REPO="${ARTIFACT_REPO:-cloud-run-source-deploy}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --confirm)
      CONFIRM=1
      shift
      ;;
    --delete-service)
      DELETE_SERVICE=1
      shift
      ;;
    --project-id)
      PROJECT_ID="$2"
      shift 2
      ;;
    --region)
      REGION="$2"
      shift 2
      ;;
    --help|-h)
      echo "Usage: $0 --confirm [--delete-service] [--project-id ID] [--region REGION]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "${CONFIRM}" -ne 1 ]]; then
  echo "Dry stop: pass --confirm to execute teardown on project '${PROJECT_ID}'."
  echo "Planned targets:"
  echo "  - Purge objects: gs://${BUCKET_NAME}/**"
  echo "  - Delete AR images in: ${REGION}-docker.pkg.dev/${PROJECT_ID}/${ARTIFACT_REPO}/${SERVICE_NAME}"
  if [[ "${DELETE_SERVICE}" -eq 1 ]]; then
    echo "  - Delete Cloud Run service: ${SERVICE_NAME} (${REGION})"
  fi
  exit 0
fi

echo "1/3 Purging GCS objects in gs://${BUCKET_NAME}/**..."
# Remove all uploaded prescription and strip objects from the bucket if present.
gcloud storage rm --recursive "gs://${BUCKET_NAME}/**" --project="${PROJECT_ID}" --quiet || echo "Warning: no objects purged or bucket inaccessible."

echo "2/3 Removing Artifact Registry images for ${SERVICE_NAME}..."
# Delete container images and tags for rxbridge-ai inside Artifact Registry.
IMAGE_PATH="${REGION}-docker.pkg.dev/${PROJECT_ID}/${ARTIFACT_REPO}/${SERVICE_NAME}"
gcloud artifacts docker images delete "${IMAGE_PATH}" --delete-tags --project="${PROJECT_ID}" --quiet || echo "Warning: image cleanup skipped or package absent."

if [[ "${DELETE_SERVICE}" -eq 1 ]]; then
  echo "3/3 Deleting Cloud Run service ${SERVICE_NAME}..."
  # Delete the Cloud Run service when --delete-service is explicitly passed.
  gcloud run services delete "${SERVICE_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet || echo "Warning: service deletion failed."
else
  echo "3/3 Skipping Cloud Run service deletion (pass --delete-service to remove it)."
fi

echo "Teardown complete."
exit 0

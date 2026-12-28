#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID=""
REGION="asia-south1"
SERVICE_NAME="rxbridge-ai"
GEMINI_SECRET_NAME=""
GCS_BUCKET=""
SERVICE_ACCOUNT=""
WHAT_IF=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-id|-p)
      PROJECT_ID="$2"
      shift 2
      ;;
    --region|-r)
      REGION="$2"
      shift 2
      ;;
    --service-name|-s)
      SERVICE_NAME="$2"
      shift 2
      ;;
    --gemini-secret)
      GEMINI_SECRET_NAME="$2"
      shift 2
      ;;
    --gcs-bucket)
      GCS_BUCKET="$2"
      shift 2
      ;;
    --service-account)
      SERVICE_ACCOUNT="$2"
      shift 2
      ;;
    --what-if)
      WHAT_IF=1
      shift
      ;;
    --help|-h)
      echo "Usage: $0 --project-id PROJECT_ID [--region asia-south1] [--service-name rxbridge-ai] [--gemini-secret NAME] [--gcs-bucket BUCKET] [--service-account EMAIL] [--what-if]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${PROJECT_ID}" ]]; then
  echo "Error: --project-id is required." >&2
  exit 1
fi

if ! command -v gcloud >/dev/null 2>&1; then
  echo "Error: gcloud CLI is not installed or not on PATH." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "Step 1: Validating leaf-level syntax with 'gcloud help run deploy'"
HELP_OUTPUT="$(gcloud help run deploy 2>&1)"

for FLAG in "--source" "--region" "--project" "--port" "--no-invoker-iam-check" "--quiet"; do
  if ! grep -Fq -- "${FLAG}" <<<"${HELP_OUTPUT}"; then
    echo "Error: expected flag '${FLAG}' missing from 'gcloud help run deploy'." >&2
    exit 1
  fi
done
echo "Step 2: Confirmed required flags are supported by this gcloud CLI version."

ENV_VARS="GEMINI_MODEL=gemini-helium,GEMINI_LIVE_MODEL=gemini-live-1,EPHEMERAL_TTL_SECONDS=1800,STATIC_DIR=/app/frontend/dist,DATA_DIR=/app/tmp_data"
if [[ -n "${GCS_BUCKET}" ]]; then
  ENV_VARS="${ENV_VARS},GOOGLE_CLOUD_PROJECT=${PROJECT_ID},GCS_BUCKET=${GCS_BUCKET}"
fi

DEPLOY_ARGS=(
  run deploy "${SERVICE_NAME}"
  --source .
  --region "${REGION}"
  --project "${PROJECT_ID}"
  --port 8080
  --no-invoker-iam-check
  --quiet
  "--set-env-vars=${ENV_VARS}"
)

if [[ -n "${GEMINI_SECRET_NAME}" ]]; then
  DEPLOY_ARGS+=("--set-secrets=GOOGLE_API_KEY=${GEMINI_SECRET_NAME}:latest")
fi

if [[ -n "${SERVICE_ACCOUNT}" ]]; then
  DEPLOY_ARGS+=("--service-account=${SERVICE_ACCOUNT}")
fi

echo ""
echo "Step 3: Deployment command preview (note: gcloud run deploy does not support --dry-run):"
echo "  gcloud ${DEPLOY_ARGS[*]}"
echo ""
echo "WARNING: This command deploys a publicly accessible Cloud Run service (--no-invoker-iam-check)"
echo "         in project '${PROJECT_ID}' and region '${REGION}', and may incur Google Cloud charges."
echo "         Verify .gcloudignore excludes .env, backend/.venv, frontend/node_modules, and tmp_data."

if [[ "${WHAT_IF}" -eq 1 ]]; then
  echo "Flag --what-if set. Exiting without deploying."
  exit 0
fi

read -r -p "Type YES to continue with deployment: " CONFIRMATION
if [[ "${CONFIRMATION}" != "YES" ]]; then
  echo "Deployment cancelled."
  exit 0
fi

echo "Step 4: Deploying ${SERVICE_NAME} to Cloud Run..."
cd "${REPO_ROOT}"
gcloud "${DEPLOY_ARGS[@]}"
echo "Fetching deployed service URL..."
gcloud run services describe "${SERVICE_NAME}" --region "${REGION}" --project "${PROJECT_ID}" --format="value(status.url)" --quiet

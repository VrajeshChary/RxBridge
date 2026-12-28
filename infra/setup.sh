#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-gemini-sprints26hyd-1338}"
REGION="${REGION:-asia-south1}"
BUCKET_NAME="${BUCKET_NAME:-rxbridge-uploads-gemini-sprints26hyd-1338}"
ARTIFACT_REPO="${ARTIFACT_REPO:-cloud-run-source-deploy}"
SECRET_NAME="${SECRET_NAME:-gemini-api-key}"
DEFAULT_COMPUTE_SA="${DEFAULT_COMPUTE_SA:-897211380135-compute@developer.gserviceaccount.com}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIFECYCLE_FILE="${SCRIPT_DIR}/lifecycle-24h.json"
AR_POLICY_FILE="${SCRIPT_DIR}/ar-cleanup-policy.json"

if ! command -v gcloud >/dev/null 2>&1; then
  echo "Error: gcloud CLI is not installed or not on PATH." >&2
  exit 1
fi

echo "1/6 Enabling Firestore API (if not already enabled)..."
# Enable Cloud Firestore API for session persistence.
gcloud services enable firestore.googleapis.com --project="${PROJECT_ID}" --quiet

echo "2/6 Inspecting Firestore databases in ${PROJECT_ID}..."
# List existing Firestore databases as JSON to detect mode and naming.
DB_LIST_JSON="$(gcloud firestore databases list --project="${PROJECT_ID}" --format=json --quiet)"
SELECTED_DB="$(python3 -c '
import json, sys
dbs = json.loads(sys.argv[1] or "[]")
default_db = next((d for d in dbs if d.get("name", "").endswith("/databases/(default)")), None)
named_db = next((d for d in dbs if d.get("name", "").endswith("/databases/rxbridge")), None)
if not default_db:
    print("CREATE_DEFAULT")
elif default_db.get("type") == "DATASTORE_MODE":
    print("EXISTS_NAMED" if named_db else "CREATE_NAMED")
else:
    print("EXISTS_DEFAULT")
' "${DB_LIST_JSON}")"

case "${SELECTED_DB}" in
  CREATE_DEFAULT)
    echo "Creating (default) Firestore Native database in ${REGION}..."
    # Create the (default) Firestore Native database in asia-south1.
    gcloud firestore databases create --database="(default)" --location="${REGION}" --type=firestore-native --project="${PROJECT_ID}" --quiet
    FIRESTORE_DATABASE="(default)"
    ;;
  CREATE_NAMED)
    echo "(default) database is DATASTORE_MODE; creating named Firestore Native database rxbridge..."
    # Create named Firestore Native database rxbridge because (default) uses DATASTORE_MODE.
    gcloud firestore databases create --database=rxbridge --location="${REGION}" --type=firestore-native --project="${PROJECT_ID}" --quiet
    FIRESTORE_DATABASE="rxbridge"
    ;;
  EXISTS_NAMED)
    echo "Named Firestore Native database rxbridge already exists."
    FIRESTORE_DATABASE="rxbridge"
    ;;
  *)
    echo "(default) Firestore Native database already exists."
    FIRESTORE_DATABASE="(default)"
    ;;
esac
echo "FIRESTORE_DATABASE=${FIRESTORE_DATABASE}"

echo "2b/6 Enabling native Firestore TTL on sessions.expire_at..."
# Enable native 24-hour TTL expiration on the sessions.expire_at timestamp field.
gcloud firestore fields ttls update expire_at --collection-group=sessions --database="${FIRESTORE_DATABASE}" --enable-ttl --async --project="${PROJECT_ID}" --quiet >/dev/null 2>&1 || echo "Warning: Firestore TTL update skipped (may already be active or creating); continuing."

echo "3/6 Ensuring GCS uploads bucket gs://${BUCKET_NAME} in ${REGION}..."
# Check whether the GCS uploads bucket already exists.
if gcloud storage buckets describe "gs://${BUCKET_NAME}" --project="${PROJECT_ID}" --format="value(name)" --quiet >/dev/null 2>&1; then
  # Update existing bucket with uniform IAM, public access prevention, and 24-hour lifecycle delete rule.
  gcloud storage buckets update "gs://${BUCKET_NAME}" --lifecycle-file="${LIFECYCLE_FILE}" --uniform-bucket-level-access --public-access-prevention --project="${PROJECT_ID}" --quiet
else
  # Create private uploads bucket with uniform IAM and 24-hour lifecycle delete rule.
  gcloud storage buckets create "gs://${BUCKET_NAME}" --location="${REGION}" --uniform-bucket-level-access --public-access-prevention --lifecycle-file="${LIFECYCLE_FILE}" --project="${PROJECT_ID}" --quiet
fi

echo "4/6 Binding bucket-level storage.objectAdmin to runtime SA and checking secret IAM..."
# Grant bucket-scoped object read/write/delete access to the active Cloud Run runtime identity.
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET_NAME}" --member="serviceAccount:${DEFAULT_COMPUTE_SA}" --role="roles/storage.objectAdmin" --project="${PROJECT_ID}" --quiet || echo "Warning: bucket IAM binding failed; continuing."

# Verify IAM policy on Secret Manager secret without printing secret payload.
gcloud secrets get-iam-policy "${SECRET_NAME}" --project="${PROJECT_ID}" --format="json(bindings.role,bindings.members)" --quiet || echo "Warning: could not read IAM policy for ${SECRET_NAME}."

echo "5/6 Applying Artifact Registry cleanup policy to ${ARTIFACT_REPO}..."
# Keep 5 newest container tags and delete untagged/old images after 7 days.
gcloud artifacts repositories set-cleanup-policies "${ARTIFACT_REPO}" --location="${REGION}" --policy="${AR_POLICY_FILE}" --project="${PROJECT_ID}" --quiet || echo "Warning: AR cleanup policy failed; continuing."

echo "6/6 Checking optional dedicated service account rxbridge-run-sa..."
# Attempt optional dedicated service account creation (may fail in restricted sandboxes).
if gcloud iam service-accounts create rxbridge-run-sa --display-name="RxBridge AI Cloud Run runtime" --project="${PROJECT_ID}" --quiet >/dev/null 2>&1; then
  RUN_SA="serviceAccount:rxbridge-run-sa@${PROJECT_ID}.iam.gserviceaccount.com"
  for ROLE in roles/datastore.user roles/storage.objectAdmin roles/secretmanager.secretAccessor roles/logging.logWriter; do
    # Attempt least-privilege role binding for rxbridge-run-sa.
    gcloud projects add-iam-policy-binding "${PROJECT_ID}" --member="${RUN_SA}" --role="${ROLE}" --quiet >/dev/null 2>&1 || echo "Warning: could not bind ${ROLE} to rxbridge-run-sa. See DECISIONS.md ADR-005."
  done
else
  echo "Warning: skipping rxbridge-run-sa creation (insufficient IAM or already exists). See DECISIONS.md ADR-005."
fi

echo ""
echo "Setup complete."
echo "  STORAGE_BACKEND=gcp"
echo "  GCS_BUCKET_NAME=${BUCKET_NAME}"
echo "  FIRESTORE_DATABASE=${FIRESTORE_DATABASE}"
exit 0

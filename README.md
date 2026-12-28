# RxBridge AI

RxBridge AI converts prescription photos, discharge PDFs, and medicine blister strips into human-verified medication schedules, safety alerts, ABDM-ready FHIR R4 bundles, and multilingual voice guidance. The system runs offline in Judge Demo Mode when `GOOGLE_API_KEY` is unset. It switches to live Gemini 4 Vision, isolated Google ADK Search grounding, OpenFDA, and Gemini Live API audio streaming when you configure credentials.

> **Clinical safety notice.** RxBridge AI is a non-diagnostic safety assistant. Every risk alert cites a source and displays **"Verify with Doctor or Pharmacist"**. Do not treat outputs as a medical diagnosis or as an instruction to stop a prescription.

## Product pillars

Six capabilities work together under the safety rules in [docs/EDGE_CASES.md](docs/EDGE_CASES.md):

1. **Grounded multimodal extraction.** Extracts brand names, dosages, frequencies, and normalized `box_2d` coordinates `[ymin, xmin, ymax, xmax]` in `0..1000`. Rejects blurry, rotated, or non-medical uploads with HTTP `422` and a retake prompt (`INV-04`).
2. **Human-in-the-loop hard gate.** Blocks verification with HTTP `409` and `unconfirmed_item_ids` whenever any item has `confidence < 0.85` or missing dosage or frequency (`INV-01`).
3. **FDC molecule decomposition.** Breaks fixed-dose combination brands such as `Combiflam`, `Augmentin 625`, and `Pan-D` into active molecules and sums daily milligram totals (`INV-03`).
4. **Blister-strip cross-matching.** Compares confirmed prescriptions against uploaded physical blister strip photos to detect `STRENGTH_MISMATCH` and unprescribed strips.
5. **Accessible schedule and regional voice guidance.** Routes `SOS`, `PRN`, and missing frequencies to `"As Needed / Confirm Timing"` (`INV-05`). Supports English (`en`), Telugu (`te`), Hindi (`hi`), Tamil (`ta`), Tenglish, and Hinglish through Gemini Live API with grounded text chat fallback (`INV-07`, `INV-08`).
6. **FHIR R4 export and zero-retention purge.** Exports a valid ABDM-ready FHIR R4 `Bundle` of `MedicationRequest` resources after verification (`INV-09`). One-click wipe deletes uploaded files and database rows so the next `GET` returns `404` (`INV-10`).

## Judge Demo scenarios

You can test every core flow without uploading files or setting API keys:

| Scenario ID | Title | What it proves |
| :--- | :--- | :--- |
| `scenario-a` | The Duplicate Trap | Extracts `Dolo 650`, `Calpol 500`, and `Combiflam`, decomposes FDC molecules, and flags duplicate daily Paracetamol load (`INV-03`). |
| `scenario-b` | Messy Handwriting HITL Gate | Returns an antibiotic line item at `confidence: 0.62`, blocking confirmation with HTTP `409` until a human confirms the bounding box (`INV-01`). |
| `scenario-c` | Pharmacy Strip Mismatch | Pairs a `Metformin 500mg BD` prescription with a `Metformin 1000mg` blister strip photo, raising `STRENGTH_MISMATCH`. |

## System architecture

A single container serves the built React SPA, FastAPI REST API, and WebSocket voice proxy on port `8080`. See [docs/ADR-001-architecture.md](docs/ADR-001-architecture.md) for the full design record and [contracts/openapi.json](contracts/openapi.json) for the locked API specification.

```mermaid
flowchart LR
    Browser["Browser (Senior, Caregiver, or Judge)"] -->|"HTTP and Multipart"| FastAPI["FastAPI Server (Port 8080)"]
    Browser -->|"WS /ws/voice/{session_id}"| VoiceProxy["Gemini Live WS Proxy"]
    FastAPI -->|"Serves static dist/"| SPA["React + Vite + Tailwind SPA"]

    FastAPI --> Quality["Quality Guard (INV-04) and Dedup (INV-06)"]
    Quality --> Extractor["Extractor Service"]
    Extractor -->|"GOOGLE_API_KEY set"| GeminiVision["Gemini 4 Vision (gemini-helium / gemini-4-neon)"]
    Extractor -->|"Offline default"| DemoEngine["Judge Demo Mode"]

    FastAPI --> Gate["HITL Hard Gate (INV-01, HTTP 409)"]
    Gate --> Verifier["Verifier Pipeline"]
    Verifier --> FDC["Deterministic FDC Catalog and Strip Matcher (INV-03)"]
    Verifier --> ADK["Isolated ADK Agent (google_search)"]
    Verifier --> OpenFDA["OpenFDA Label API"]

    FastAPI --> FHIR["FHIR R4 Bundle Builder (INV-09)"]
    VoiceProxy -->|"v1beta"| GeminiLive["Gemini Live API (gemini-live-1)"]
    VoiceProxy -->|"Fallback event (INV-07)"| Chat["Grounded Chat (/api/chat)"]

    FastAPI --> Storage["Storage Layer (INV-10 Purge)"]
    Storage -->|"GOOGLE_CLOUD_PROJECT set"| GCP["Cloud Firestore and GCS"]
    Storage -->|"Local default"| Local["SQLite and tmp_data/"]
```

## Quickstart (local)

### Prerequisites

- Python 3.12 or 3.13 (tested locally with Python 3.13.11 inside `backend\.venv`)
- Node.js 20 or newer with npm (tested locally with Node v26.13.0 and npm 11.7.0)
- Optional: copy `.env.example` to `.env` if you want to configure live keys

### Run on Windows PowerShell 5.1

Run the local launcher script to create `backend\.venv`, build `frontend\dist`, and start FastAPI on `http://127.0.0.1:8080`:

```powershell
Copy-Item .env.example .env
.\scripts\run-local.ps1
```

Pass `-Build` to force a fresh frontend build and dependency install. Pass `-Dev` to run FastAPI with `--reload` while running `npm run dev` in `frontend` on port `5173`.

### Run on Bash (macOS, Linux, or WSL)

Run the shell launcher script from the repository root:

```bash
cp .env.example .env
bash scripts/run-local.sh
```

Pass `--build` to force a fresh build, `--dev` to enable backend reload for Vite development, or `--port 9000` to change the port.

### Run with Docker Compose

When Docker is installed, run the single-container image on port `8080`:

```bash
cp .env.example .env
docker compose up --build
```

Verify service health at `http://127.0.0.1:8080/healthz`.

## Environment variables

Copy [.env.example](.env.example) to `.env` for local overrides. Never commit `.env` or bake secrets into container images.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `GOOGLE_API_KEY` | Empty | Enables live Gemini 4 Vision, ADK `google_search`, OpenFDA, and Gemini Live API. Leave empty for offline Judge Demo Mode. |
| `GEMINI_MODEL` | `gemini-helium` | Vision extraction model. Override with `gemini-4-neon` if needed. |
| `GEMINI_LIVE_MODEL` | `gemini-live-1` | Bidirectional voice model pinned to `api_version="v1beta"`. |
| `GOOGLE_CLOUD_PROJECT` | Empty | Enables Cloud Firestore and GCS storage when set. Leave empty for SQLite and local disk storage. |
| `GCS_BUCKET` | Empty | Target Google Cloud Storage bucket for uploaded files when `GOOGLE_CLOUD_PROJECT` is set. |
| `EPHEMERAL_TTL_SECONDS` | `1800` | Time to live for sessions flagged with ephemeral auto-wipe (`INV-10`). |
| `DATA_DIR` | `./tmp_data` | Local folder for the SQLite database and uploaded files when Cloud Storage is disabled. |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Allowed CORS origins for local Vite development. |
| `PORT` | `8080` | Listening port bound on `0.0.0.0` in containers and Cloud Run. |

## Deploy to Google Cloud Run

The `Dockerfile` uses a multi-stage build (Node 22 build into Python 3.13 slim runtime) running as non-root user `appuser` (UID `10000`). The container binds `0.0.0.0:${PORT:-8080}` and probes `/healthz` with Python standard library `urllib.request`.

### Four-step gcloud validation and deployment

Follow this sequence before deploying to Cloud Run:

1. **Syntax validation.** Run `gcloud help run deploy` on the target machine to verify leaf-level flags supported by your installed CLI version.
2. **Parameter verification.** Confirm `--project`, `--region`, `--source`, `--port=8080`, `--no-invoker-iam-check`, and `--quiet` are present. Confirm whether `--dry-run` or `--validate-only` is supported (the current `gcloud run deploy` command omits both flags).
3. **Preview command.** Print and inspect the exact deployment command before execution. Use `--what-if` (`deploy-cloudrun.sh`) or `-WhatIfDeploy` (`deploy-cloudrun.ps1`) to stop before mutating cloud resources.
4. **Authorized deployment.** Run deployment after confirming project ID, region, billing status, and `.gcloudignore` exclusions.

On Windows PowerShell 5.1:

```powershell
# Preview only
.\scripts\deploy-cloudrun.ps1 -ProjectId YOUR_PROJECT_ID -Region asia-south1 -WhatIfDeploy

# Deploy interactively (prompts for YES)
.\scripts\deploy-cloudrun.ps1 -ProjectId YOUR_PROJECT_ID -Region asia-south1 -GeminiSecretName google-api-key -GcsBucket YOUR_BUCKET
```

On Bash:

```bash
# Preview only
bash scripts/deploy-cloudrun.sh --project-id YOUR_PROJECT_ID --region asia-south1 --what-if

# Deploy interactively (prompts for YES)
bash scripts/deploy-cloudrun.sh --project-id YOUR_PROJECT_ID --region asia-south1 --gemini-secret google-api-key --gcs-bucket YOUR_BUCKET
```

### Cloud Build CI/CD

The [cloudbuild.yaml](cloudbuild.yaml) file builds and pushes the image to Artifact Registry and deploys it to Cloud Run with `CLOUD_LOGGING_ONLY` and `VERIFIED` build options. For manual submissions outside a Git trigger, pass `SHORT_SHA`:

```bash
gcloud builds submit --config cloudbuild.yaml --substitutions=SHORT_SHA=manual --project YOUR_PROJECT_ID .
```

### Least-privilege IAM roles

Attach a dedicated runtime service account to the Cloud Run service instead of downloading service account keys or using the default Compute Engine service account.

| Principal | Role | Scope and purpose |
| :--- | :--- | :--- |
| Deploying principal | `roles/run.admin` | Deploy Cloud Run services and manage `--no-invoker-iam-check` (use `roles/run.developer` if IAM flags do not change). |
| Deploying principal | `roles/run.sourceDeveloper` | Upload and trigger source-based builds (`--source .`). |
| Deploying principal | `roles/iam.serviceAccountUser` | Attach the runtime service account to the Cloud Run revision. |
| Deploying principal | `roles/serviceusage.serviceUsageConsumer` | Consume enabled APIs in the target project. |
| Cloud Build service account | `roles/run.builder` | Build container images in Cloud Build for `--source .` deployments. |
| Cloud Run runtime service account | `roles/storage.objectAdmin` | Read, write, and delete uploaded files on the single uploads bucket (`GCS_BUCKET`). |
| Cloud Run runtime service account | `roles/datastore.user` | Read, write, and delete session documents in Cloud Firestore. |
| Cloud Run runtime service account | `roles/secretmanager.secretAccessor` | Read `GOOGLE_API_KEY` from the single Secret Manager secret when live mode is enabled. |

To generate an exact additive IAM policy fragment from finalized Python code, run the `iam-helper-for-code-aware-access` pipeline (`analyzer.py` and `policy.py`) against `backend/app` using `backend/.venv/Scripts/python.exe` after enabling `policyassist.googleapis.com` in your quota project.

## Safety disclaimer

RxBridge AI parses prescriptions and checks active ingredients. It does not diagnose medical conditions, prescribe therapy, or replace clinical judgment. Always **Verify with Doctor or Pharmacist** before starting, changing, or stopping any medication.

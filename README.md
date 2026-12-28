# RxBridge AI

RxBridge AI converts prescription photos, discharge PDFs, and medicine blister strips into human-verified medication schedules, safety alerts, ABDM-ready FHIR R4 bundles, and multilingual voice guidance. The app runs offline in Judge Demo Mode when `GEMINI_API_KEY` and `GOOGLE_API_KEY` are unset. It switches to live Gemini 4 Vision (`gemini-helium`), isolated Google ADK Search grounding, OpenFDA, and Gemini Live API (`gemini-live-1`) audio streaming when you configure credentials.

**Tech stack:** React, Vite and Tailwind CSS; Python and FastAPI; Gemini 4 Vision and Live API; Google ADK Search and OpenFDA; Cloud Run, Firestore and Cloud Storage.

**Three-step local run**

1. Install Python 3.12 or 3.13 and Node.js 20+, then clone this repository and open its root.
2. If `.env` does not already exist, copy `.env.example` to `.env`. Configure keys only for live Gemini mode; without them, Judge Demo Mode works offline.
3. Run `.\scripts\run-local.ps1` on Windows or `bash scripts/run-local.sh` on macOS/Linux/WSL, then open http://127.0.0.1:8080.

- **Live production URL.** [https://rxbridge-ai-584502847106.asia-south1.run.app](https://rxbridge-ai-584502847106.asia-south1.run.app) (canonical alias: `https://rxbridge-ai-srmiuytwza-el.a.run.app`)
- **Active Cloud Run revision.** `rxbridge-ai-00002-9bs` (`100%` traffic, project `gdp-event-j2xxpm`, region `asia-south1`, dedicated least-privilege SA `rxbridge-run-sa@gdp-event-j2xxpm.iam.gserviceaccount.com`, `STORAGE_BACKEND=gcp`, Firestore Native `(default)` with native `sessions.expire_at` TTL, GCS `gs://rxbridge-uploads-gdp-event-j2xxpm`)
- **Live health probe.** `GET https://rxbridge-ai-584502847106.asia-south1.run.app/health` (`200`, `gemini_mode: "live"`, `storage_backend: "gcp"`)
- **Production signoff and architecture decisions.** See [docs/E2E_PRODUCTION_SIGNOFF.md](docs/E2E_PRODUCTION_SIGNOFF.md), [docs/ADR-001-architecture.md](docs/ADR-001-architecture.md), and [DECISIONS.md](DECISIONS.md) (`ADR-002` through `ADR-006`).

> **Health endpoint note.** Always probe `/health` on Cloud Run. Google Front End reserves `/healthz` on `*.run.app` domains and returns HTTP `404` before traffic reaches FastAPI. FastAPI keeps `/healthz` for local OpenAPI parity (`ADR-006`).

> **Clinical safety notice.** RxBridge AI is a non-diagnostic safety assistant. Every risk alert cites a source and displays **"Verify with Doctor or Pharmacist"**. Do not treat outputs as a medical diagnosis or as an instruction to stop a prescription.

## 90-second judge demo

Open [https://rxbridge-ai-584502847106.asia-south1.run.app](https://rxbridge-ai-584502847106.asia-south1.run.app) and run these six steps in order:

1. **Duplicate molecule trap (20 seconds).** Click **`scenario-a`**. Inspect the pixel-aligned bounding boxes for `Dolo 650`, `Calpol 500`, and `Combiflam`. Confirm all entries, open the **Duplicate Active Ingredient** drawer, and verify the exact Paracetamol equation (`650x2 + 500x3 + 325x3 = 3,775 mg / 4,000 mg daily ceiling`) plus clickable OpenFDA citations (`INV-03`).
2. **Human-in-the-loop hard gate (20 seconds).** Start **`scenario-b`**. Click confirm without checking the faint handwritten antibiotic (`confidence: 0.62`). The backend rejects the request with HTTP `409` and highlights the unconfirmed box (`INV-01`). Confirm the entry to unlock the schedule and verify `SOS` pain relief routes to **"As Needed / Confirm Timing"** (`INV-05`).
3. **Blister strip strength mismatch (15 seconds).** Start **`scenario-c`**. Confirm `Metformin 500mg BD` paired with the `Metformin 1000mg` physical strip photo. Check the `STRENGTH_MISMATCH` alert on the Care Plan.
4. **Printable summary and FHIR R4 export (10 seconds).** Click **Copy Caregiver Summary** or **Print Summary** (compact 1-page A4 sheet). Export the verified regimen as an ABDM-ready FHIR R4 `Bundle` (`INV-09`).
5. **Multilingual voice and chat (15 seconds).** Open **Voice Guide**, switch to Telugu (`te`), Hindi (`hi`), Tamil (`ta`), or English (`en`), and tap a quick-ask chip (including `"Ee tablets kalipi vesukovacha?"` or `"Kya main yeh khali pet le sakta hoon?"`). Verify Gemini Live audio or neutral **Text + TTS Fallback** with clean plain-text replies and source chips (`INV-07`, `INV-08`).
6. **Zero-retention purge (10 seconds).** Click **Wipe Patient Data**. FastAPI deletes uploaded images and session records (`INV-10`), and the next `GET` returns `404`.

## Product pillars

Six capabilities operate under the safety rules in [docs/EDGE_CASES.md](docs/EDGE_CASES.md):

1. **Grounded multimodal extraction.** Extracts brand names, dosages, frequencies, and normalized `box_2d` coordinates `[ymin, xmin, ymax, xmax]` in `0..1000`. Applies EXIF orientation normalization, strips GPS and camera metadata, rejects spoofed executables or markup with HTTP `415`, enforces `10 MB` per file and `25 MB` total request limits with HTTP `413`, and rejects blurry or non-medical uploads with HTTP `422` (`INV-04`).
2. **Human-in-the-loop hard gate.** Blocks verification with HTTP `409` and `unconfirmed_item_ids` whenever any item has `confidence < 0.85` or missing dosage or frequency (`INV-01`). Clamps submitted confidence to the stored server score so forged payloads cannot bypass confirmation.
3. **FDC molecule decomposition.** Breaks fixed-dose combination brands such as `Combiflam`, `Augmentin 625`, and `Pan-D` into active molecules and sums daily milligram totals (`INV-03`).
4. **Blister-strip cross-matching.** Compares confirmed prescriptions against uploaded physical blister strip photos to detect `STRENGTH_MISMATCH`, `EXPIRED_STRIP`, and `UNPRESCRIBED_STRIP`.
5. **Accessible schedule and regional voice guidance.** Routes `SOS`, `PRN`, and missing frequencies to `"As Needed / Confirm Timing"` (`INV-05`). Supports English (`en`), Telugu (`te`), Hindi (`hi`), Tamil (`ta`), Kannada (`kn`), Malayalam (`ml`), Tenglish, and Hinglish through Gemini Live API (`gemini-live-1`) with `429`/`503` backoff, graceful `SIGTERM` shutdown, and grounded text chat fallback (`INV-07`, `INV-08`).
6. **FHIR R4 export and zero-retention purge.** Exports a valid ABDM-ready FHIR R4 `Bundle` of `MedicationRequest` resources after verification (`INV-09`). One-click wipe deletes uploaded files and database rows so the next `GET` returns `404` (`INV-10`).

## Security and prompt-injection hardening

RxBridge AI enforces defense in depth across API, model, and browser boundaries (see `ADR-003` in [DECISIONS.md](DECISIONS.md)):

- **Dedicated safety validator (`backend/app/services/safety_validator.py`).** Isolates untrusted text inside `<untrusted_prescription_text>`, `<untrusted_user_query>`, and `<untrusted_grounding_snippet>` delimiters. Blocks diagnostic phrasing, unilateral stop or dose-change commands, and secret or system-prompt leaks. Ensures every risk flag carries citations and **"Verify with Doctor or Pharmacist"**.
- **HITL confidence forgery guard.** `POST /api/prescriptions/{session_id}/confirm` clamps submitted `drug.confidence` to the stored server confidence and sanitizes submitted text fields.
- **Upload and metadata guards.** Returns HTTP `415` on spoofed executable or markup payloads, HTTP `413` above `10 MB` per file or `25 MB` total, and strips EXIF GPS and camera metadata on both frontend JPEG prep and backend Pillow preflight.
- **Rightmost-hop rate limiting.** Uses the rightmost untrusted `X-Forwarded-For` IP appended by Cloud Run GFE (`RATE_LIMIT_PER_MINUTE=20`) so clients cannot spoof rate-limit buckets. Leaves `/health`, `/healthz`, and `/api/demo/*` unthrottled.
- **HTTP security headers and zero-PII logging.** Tightens CORS (`allow_credentials=False`), emits `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Content-Security-Policy` headers, and writes structured JSON logs (`severity`, `request_id`, `endpoint`, `status_code`, `latency_ms`, `mode`) with secret scrubbing and zero patient text.

## System architecture

One container serves the built React SPA, FastAPI REST API, and WebSocket voice proxy on port `8080`. See [docs/ADR-001-architecture.md](docs/ADR-001-architecture.md), [DECISIONS.md](DECISIONS.md), and [contracts/openapi.json](contracts/openapi.json) for details.

```mermaid
flowchart LR
    Browser["Browser (Senior, Caregiver, or Judge)"] -->|"HTTP and Multipart (/health, /api)"| FastAPI["FastAPI Server (Cloud Run Port 8080)"]
    Browser -->|"WS /ws/voice/{session_id}"| VoiceProxy["Gemini Live WS Proxy (SIGTERM 1001)"]
    FastAPI -->|"Serves static dist/"| SPA["React + Vite + Tailwind SPA"]

    FastAPI --> RateLimit["Rightmost-Hop Rate Limiter (20 req/min/IP)"]
    RateLimit --> Quality["EXIF Strip, 413/415 Guard, Quality (INV-04), Dedup (INV-06)"]
    Quality --> Extractor["Extractor Service and pipeline_timings_ms"]
    Extractor -->|"API key set"| GeminiVision["Gemini 4 Vision (gemini-helium)"]
    Extractor -->|"Offline default"| DemoEngine["Judge Demo Mode"]

    FastAPI --> Gate["HITL Hard Gate (INV-01, Confidence Clamp)"]
    Gate --> Verifier["Verifier Pipeline"]
    Verifier --> FDC["Deterministic FDC Catalog and Strip Matcher (INV-03)"]
    Verifier --> ADK["Isolated ADK Agent (google_search)"]
    Verifier --> OpenFDA["OpenFDA Label API"]
    Verifier --> Safety["Safety Validator (safety_validator.py)"]

    FastAPI --> FHIR["FHIR R4 Bundle Builder (INV-09)"]
    VoiceProxy -->|"v1beta + backoff"| GeminiLive["Gemini Live API (gemini-live-1)"]
    VoiceProxy -->|"Fallback event (INV-07)"| Chat["Grounded Chat (/api/chat)"]

    FastAPI --> Storage["Pluggable Storage (backend/app/storage/)"]
    Storage -->|"gcp / auto with project"| GCP["Firestore Native + GCS (24h TTL, UUID keys)"]
    Storage -->|"local fallback"| Local["SQLite WAL and tmp_data/"]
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

Pass `-Build` to force a fresh frontend build and dependency install. Pass `-Dev` to run FastAPI with `--reload` while you run `npm run dev` in `frontend` on port `5173`.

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

Verify service health at `http://127.0.0.1:8080/health`.

## Environment variables

Copy [.env.example](.env.example) to `.env` for local overrides. Never commit `.env` or bake secrets into container images.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Empty | Primary Secret Manager key on Cloud Run. Enables live Gemini 4 Vision, ADK `google_search`, OpenFDA, and Gemini Live API. |
| `GOOGLE_API_KEY` | Empty | Alternate key name accepted by the backend. Leave both keys empty for offline Judge Demo Mode. |
| `GEMINI_MODEL` | `gemini-helium` | Vision extraction model. Override with `gemini-4-neon` if needed. |
| `GEMINI_LIVE_MODEL` | `gemini-live-1` | Bidirectional voice model pinned to `api_version="v1beta"`. |
| `STORAGE_BACKEND` | `auto` (`local` in `.env.example`) | Storage selector: `local` (SQLite), `gcp` (Firestore Native and GCS), or `auto` (`gcp` when `GOOGLE_CLOUD_PROJECT` is set). |
| `GOOGLE_CLOUD_PROJECT` | Empty | Target Google Cloud project for Cloud Firestore and GCS when `STORAGE_BACKEND` is `auto` or `gcp`. |
| `GCS_BUCKET_NAME` | Empty | Target Google Cloud Storage bucket for uploaded files (`GCS_BUCKET` accepted as a legacy alias). |
| `EPHEMERAL_TTL_SECONDS` | `1800` | Time to live for sessions flagged with ephemeral auto-wipe (`INV-10`). |
| `RATE_LIMIT_PER_MINUTE` | `20` | Sliding-window per-IP request limit on live Gemini endpoints. Set to `0` to disable locally. |
| `DATA_DIR` | `./tmp_data` | Local folder for the SQLite database and uploaded files when Cloud Storage is disabled. |
| `ALLOWED_ORIGINS` | Localhost + `rxbridge-ai` `*.run.app` origins | Comma-separated CORS origins (override in `.env` when testing custom domains). |
| `PORT` | `8080` | Listening port bound on `0.0.0.0` in containers and Cloud Run. |

## Deploy to Google Cloud Run

The `Dockerfile` uses a multi-stage build (Node 22 build into Python 3.13 slim runtime) running as non-root user `appuser` (UID `10000`). The runtime image installs `fonts-dejavu-core` for crisp sample PNG text on Linux, pre-generates sample PNGs at build time, and compiles Python bytecode with `compileall` to reduce cold-start latency. The container binds `0.0.0.0:${PORT:-8080}` and probes `/health` with Python standard library `urllib.request`.

### Live production infrastructure (`gdp-event-j2xxpm`)

Revision **`rxbridge-ai-00002-9bs`** runs on **`gdp-event-j2xxpm`** (`asia-south1`) with full stateless Google Cloud persistence, lifecycle cleanup, scaling bounds, and dedicated least-privilege IAM:

- **Firestore Native.** Database `(default)` in `asia-south1` (`freeTier: true`), writing UTC `ttl_expires_at` and `expire_at` (`+24h`) on sessions, with native Firestore TTL enabled on `collectionGroups/sessions/fields/expire_at`.
- **GCS uploads bucket.** `gs://rxbridge-uploads-gdp-event-j2xxpm` in `asia-south1` with uniform bucket-level access, public access prevention, and 24-hour delete lifecycle (`infra/lifecycle-24h.json`).
- **Artifact Registry cleanup.** Policy `infra/ar-cleanup-policy.json` applied to `cloud-run-source-deploy` (`asia-south1`, dry run disabled): keeps 5 latest tags and deletes images older than 7 days.
- **Secrets & dual live Gemini resilience.** `GEMINI_API_KEY` (`gemini-api-key:latest`) and `GEMINI_INTERACTIONS_API_KEY` (`gemini-interactions-key:latest` for `gemini-4-hydrogen` `v1beta/interactions` fallback).
- **CORS (`ALLOWED_ORIGINS`).** `https://rxbridge-ai-584502847106.asia-south1.run.app,https://rxbridge-ai-srmiuytwza-el.a.run.app`.
- **Scaling and probes.** `min-instances=0`, `max-instances=5`, `1Gi` RAM, `timeout=300`, `sessionAffinity: true`, `cpu-boost`, `RATE_LIMIT_PER_MINUTE=20`, and HTTP startup/liveness probes on port `8080/healthz`.
- **Bootstrap and teardown scripts.** Run `infra/setup.ps1` (or `infra/setup.sh`) for idempotent provisioning. Run `infra/teardown.ps1 -Confirm` (or `infra/teardown.sh --confirm`) to purge GCS objects and AR images; add `-DeleteService` to delete `rxbridge-ai`.

### Instant rollback commands

```bash
# Roll back to initial gdp-event-j2xxpm revision
gcloud run services update-traffic rxbridge-ai --to-revisions=rxbridge-ai-00001-vjm=100 --region=asia-south1 --project=gdp-event-j2xxpm --quiet
```

### Storage and scaling trade-off

Live traffic uses `STORAGE_BACKEND=gcp` (Cloud Firestore Native `(default)` and GCS `gs://rxbridge-uploads-gdp-event-j2xxpm`). For local development (`STORAGE_BACKEND=local`, SQLite on disk), scale-to-zero clears active sessions and multi-instance scale-out splits state across containers. See `ADR-002` and `ADR-007` in [DECISIONS.md](DECISIONS.md).

### FinOps cost estimate (<= $5 USD per month)

Operating controls target `$5 USD/month` or less without requiring the Billing Budgets API (`PERMISSION_DENIED` on organizer billing account `019339-F397EE-C0779D`; see `ADR-004` in [DECISIONS.md](DECISIONS.md) for 100-run token math):

| Service | Configuration | Estimated monthly cost (USD) |
| :--- | :--- | :--- |
| Cloud Run (`rxbridge-ai`) | `asia-south1`, `1 vCPU`, `1 GiB`, `min=0`, `max=5`, ~10k requests | `$0.00` (free tier) to `$1.20` |
| Gemini API (`gemini-helium` and `gemini-live-1`) | Rate-limited (`20 req/min/IP`), ~100 to 500 live runs; demos offline | `$0.56` to `$2.82` |
| Cloud Firestore Native | `asia-south1`, 24-hour TTL (`ttl_expires_at` / `expire_at`), <10k docs | `$0.00` (free tier) |
| Cloud Storage | Regional `asia-south1` (`GCS_BUCKET_NAME`), 24-hour lifecycle delete | `$0.00` to `$0.05` |
| Artifact Registry | Keep 5 latest tags, delete older than 7 days (<2 GB) | `$0.10` to `$0.25` |
| Secret Manager and Cloud Logging | 1 active secret (`gemini-api-key`), structured JSON logs | `$0.00` (free tier) |
| **Total estimated** | | **`$0.66` to `$4.32`** |

### Four-step gcloud validation and deployment

Run this sequence before you deploy to Cloud Run:

1. **Syntax validation.** Run `gcloud help run deploy` on the target machine to verify leaf-level flags supported by your installed CLI version.
2. **Parameter verification.** Confirm `--source`, `--region`, `--project`, `--port`, `--allow-unauthenticated`, `--session-affinity`, `--cpu-boost`, `--memory`, `--timeout`, `--set-secrets`, and `--quiet` are present. Note that `gcloud run deploy` omits `--dry-run` and `--validate-only`.
3. **Preview command.** Print and inspect the exact deployment command before execution. Use `--what-if` (`deploy-cloudrun.sh`) or `-WhatIfDeploy` (`deploy-cloudrun.ps1`) to stop before mutating cloud resources.
4. **Authorized deployment.** Run deployment after confirming the project ID, region, billing status, and `.gcloudignore` exclusions.

On Windows PowerShell 5.1:

```powershell
# Preview only
.\scripts\deploy-cloudrun.ps1 -ProjectId gdp-event-j2xxpm -Region asia-south1 -WhatIfDeploy

# Deploy interactively (prompts for YES; defaults to GEMINI_API_KEY=gemini-api-key:latest)
.\scripts\deploy-cloudrun.ps1 -ProjectId gdp-event-j2xxpm -Region asia-south1

# Optional: enable Firestore + GCS persistence
.\scripts\deploy-cloudrun.ps1 -ProjectId gdp-event-j2xxpm -Region asia-south1 -GcsBucket rxbridge-uploads-gdp-event-j2xxpm
```

On Bash:

```bash
# Preview only
bash scripts/deploy-cloudrun.sh --project-id gdp-event-j2xxpm --region asia-south1 --what-if

# Deploy interactively (prompts for YES; defaults to GEMINI_API_KEY=gemini-api-key:latest)
bash scripts/deploy-cloudrun.sh --project-id gdp-event-j2xxpm --region asia-south1
```

### Cloud Build CI/CD

The [cloudbuild.yaml](cloudbuild.yaml) file builds and pushes the image to Artifact Registry and deploys it to Cloud Run with `CLOUD_LOGGING_ONLY` and `VERIFIED` build options. It binds `GEMINI_API_KEY=gemini-api-key:latest` and configures `--allow-unauthenticated`, `--session-affinity`, `--cpu-boost`, `--memory=1Gi`, and `--timeout=300`. For manual submissions outside a Git trigger, pass `SHORT_SHA`:

```bash
gcloud builds submit --config cloudbuild.yaml --region=asia-south1 --substitutions=SHORT_SHA=manual --project gdp-event-j2xxpm .
```

### Least-privilege IAM roles

Live revision **`rxbridge-ai-00002-9bs`** on **`gdp-event-j2xxpm`** runs under the dedicated least-privilege service account **`rxbridge-run-sa@gdp-event-j2xxpm.iam.gserviceaccount.com`** (see `ADR-007` in [DECISIONS.md](DECISIONS.md)).

| Principal | Role | Scope and purpose |
| :--- | :--- | :--- |
| Deploying principal | `roles/run.admin` | Deploy Cloud Run services and manage public invocation flags (`roles/run.developer` suffices when IAM flags do not change). |
| Deploying principal | `roles/run.sourceDeveloper` | Upload and trigger source-based builds (`--source .`). |
| Deploying principal | `roles/iam.serviceAccountUser` | Attach the runtime service account to the Cloud Run revision. |
| Deploying principal | `roles/serviceusage.serviceUsageConsumer` | Consume enabled APIs in the target project. |
| Cloud Build service account | `roles/run.builder` | Build container images in Cloud Build for `--source .` deployments. |
| Cloud Run runtime service account (`rxbridge-run-sa`) | `roles/secretmanager.secretAccessor` | Read `GEMINI_API_KEY` from the single `gemini-api-key` Secret Manager secret. |
| Cloud Run runtime service account (`rxbridge-run-sa`) | `roles/storage.objectAdmin` | Read, write, and delete uploaded files on `GCS_BUCKET_NAME` when GCS storage is enabled. |
| Cloud Run runtime service account (`rxbridge-run-sa`) | `roles/datastore.user` | Read, write, and delete session documents in Cloud Firestore when Firestore storage is enabled. |
| Cloud Run runtime service account (`rxbridge-run-sa`) | `roles/logging.logWriter` | Emit structured JSON logs with Cloud Logging `severity` fields. |

To generate an exact additive IAM policy fragment from the Python codebase, run the `iam-helper-for-code-aware-access` pipeline (`analyzer.py` and `policy.py`) against `backend/app` with `backend/.venv/Scripts/python.exe` after enabling `policyassist.googleapis.com` in your quota project.

## Safety disclaimer

RxBridge AI parses prescriptions and checks active ingredients. It does not diagnose medical conditions, prescribe therapy, or replace clinical judgment. Always **Verify with Doctor or Pharmacist** before starting, changing, or stopping any medication.

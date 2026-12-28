# RxBridge AI end-to-end production signoff

**Verdict: GO (Conditional on documented sandbox IAM and Billing Budget notes)**
**Verification date:** 2026-12-28 UTC
**Target service:** `rxbridge-ai` (`asia-south1`, project `gemini-sprints26hyd-1338`, project number `897211380135`)
**Live production URL:** `https://rxbridge-ai-897211380135.asia-south1.run.app` (canonical Cloud Run URL `https://rxbridge-ai-c7w5cy2f4q-el.a.run.app`)
**Active revision:** `rxbridge-ai-00004-zvr` (`100%` traffic; ready rollback revision `rxbridge-ai-00003-krw`)
**Executing account:** `devstar1338@gcplab.me`

## 1. Executive summary

All automated local quality gates, repository and secret hygiene scans, container/CI/CD/infrastructure script audits, live Google Cloud infrastructure checks, and live production end-to-end verification probes passed with zero P0 or P1 defects and zero Cloud Run `ERROR` or `5xx` log entries.

During this precheck cycle, real DevOps, CI/CD, and script reliability gaps were identified and closed:

1. **Native Firestore TTL enabled live on `sessions.expire_at`.** The backend wrote `expire_at` (`created_at + 24h`) to every Firestore session document, while the database had no registered TTL policy (`gcloud firestore fields ttls list` returned `[]`). Enabled native TTL on `collectionGroups/sessions/fields/expire_at` on `(default)` (`state: ACTIVE`) and added the same idempotent step to `infra/setup.ps1` and `infra/setup.sh`.
2. **Fixed and live-verified Cloud Build CI/CD (`cloudbuild.yaml`, `.gcloudignore`, and `tests/`).**
   - Removed `tests/` from `.gcloudignore` while keeping `tests/` in `.dockerignore` so production images remain slim.
   - Switched Stage 1 and Stage 2 shell entrypoints in `cloudbuild.yaml` from `sh -c` to `sh -ec` so `tsc --noEmit`, `npm run build`, or `pip install` failures abort the build immediately instead of being masked by a later step.
   - Fixed `tests/test_cycle2_regressions.py::test_cycle2_frontend_uses_health_and_ships_favicon` to verify `frontend/public/favicon.svg` unconditionally (and `frontend/dist/favicon.svg` when `dist/` is present), eliminating a parallel Cloud Build Stage 1 failure caused by `.gcloudignore` excluding `frontend/dist/`.
   - Fixed `tests/conftest.py` and `tests/test_cycle2_regressions.py` to pin `STORAGE_BACKEND=local` and clear `GCS_BUCKET_NAME` so `pytest` stays isolated even when `STORAGE_BACKEND=gcp` is set in the shell.
   - Verified Stages 1, 2, and 3 live in Google Cloud Build (`asia-south1`, build `9939b941-5bb0-4dec-94b5-85fcc2e3246b`, `2m 41s`, all 3 steps `SUCCESS`).
3. **Hardened manual deploy and infrastructure PowerShell/Bash scripts.**
   - Aligned `scripts/deploy-cloudrun.ps1` and `scripts/deploy-cloudrun.sh` with `cloudbuild.yaml` and live Cloud Run (`STORAGE_BACKEND=gcp`, `GCS_BUCKET_NAME`, `FIRESTORE_DATABASE=(default)`, `ALLOWED_ORIGINS`, `RATE_LIMIT_PER_MINUTE=20`, `--min-instances=0`, `--max-instances=5`, `--startup-probe`, and `--liveness-probe` targeting `/health`) and added all four new flags to the `gcloud help run deploy` validation loop.
   - Wrapped best-effort `gcloud` warning paths in `infra/teardown.ps1` and `infra/setup.ps1` with temporary `$ErrorActionPreference = "Continue"` scopes so Windows PowerShell 5.1 does not abort with a terminating `RemoteException` when `gcloud` writes to stderr (such as an empty GCS bucket during teardown).
4. **Cleaned repository hygiene, docs, and production GCS state.**
   - Added `brag-output/` (`10.4 MB` generated launch-video output) to `.gitignore`.
   - Switched `infra/monitoring/README.md` from `gcloud alpha monitoring policies create` to GA `gcloud monitoring policies create`.
   - Resolved remaining stale `rxbridge-ai-00003-krw` live-revision references in `README.md` so all sections consistently reference active revision `rxbridge-ai-00004-zvr` and primary rollback `rxbridge-ai-00003-krw`.
   - Purged leftover test session `rx-58b46a599f35` via `DELETE /api/prescriptions/rx-58b46a599f35` and verified `0` remaining objects in `gs://rxbridge-uploads-gemini-sprints26hyd-1338`.

No runtime application code (`backend/app/**` or `frontend/src/**`) required changes during this precheck, so active revision `rxbridge-ai-00004-zvr` remains deployed and verified without unnecessary churn.

## 2. Local quality gates and contract parity

| Gate | Command | Observed result | Status |
| :--- | :--- | :--- | :--- |
| Backend pytest (unit, invariants, hardening, zero-mock, 18 AI evals) | `STORAGE_BACKEND=gcp GCS_BUCKET_NAME=fake-bucket .\backend\.venv\Scripts\python.exe -m pytest -v tests/` | `85 passed in 12.51s` (proves test isolation even under `STORAGE_BACKEND=gcp`) | PASS |
| Cloud Build CI/CD Stages 1–3 (`python:3.13-slim` + `node:22-slim` + `Dockerfile`) | `gcloud builds submit --region=asia-south1 --project=gemini-sprints26hyd-1338 .` (build `9939b941-5bb0-4dec-94b5-85fcc2e3246b`) | `114` files (`2.3 MiB`) uploaded via `.gcloudignore`; `stage-1-backend-pytest=SUCCESS`, `stage-2-frontend-checks=SUCCESS`, `stage-3-docker-build=SUCCESS` in `2m 41s` | PASS |
| Python bytecode compile | `.\backend\.venv\Scripts\python.exe -m compileall -q backend\app` | Exit `0` | PASS |
| Python dependency consistency | `.\backend\.venv\Scripts\python.exe -m pip check` | `No broken requirements found.` | PASS |
| Frontend TypeScript strict check | `npx tsc --noEmit` | Exit `0`, `0` errors | PASS |
| Frontend Vitest suite | `npx vitest run` | `9 passed (9)` files, `39 passed (39)` tests | PASS |
| Frontend Vite production build | `npm run build` | `dist/index.html` (`1.01 kB`), `index-BKqACHfv.css` (`40.15 kB`), `index-DQTSjbs5.js` (`417.07 kB` / `118.07 kB` gzip) | PASS |
| OpenAPI contract parity | Compare `contracts/openapi.json` vs `app.openapi()` | `0` missing paths, `0` extra paths, `0` HTTP method mismatches | PASS |
| PowerShell script parser | `[System.Management.Automation.Language.Parser]::ParseFile(...)` | `0` parse errors across `scripts/deploy-cloudrun.ps1`, `scripts/run-local.ps1`, `infra/setup.ps1`, `infra/teardown.ps1` | PASS |
| JSON config validation | `ConvertFrom-Json` on `contracts/openapi.json`, `infra/*.json`, `infra/monitoring/*.json` | All 5 files valid JSON | PASS |
| Frontend production dependency audit | `npm audit --omit=dev --audit-level=moderate` | 1 high advisory on `zod < 4.6.6` (`GHSA-mrhx-c7xc-m3w5`); requires breaking major upgrade to `zod@4.6.7`. Client parses only first-party backend JSON. Documented in Section 6. | WARN (Accepted) |

## 3. Repository, secret hygiene, and git readiness

- **Git tracking check (`git ls-files`):** Only `.env.example` matched sensitive patterns. `.env`, private keys, credential JSONs, and SQLite databases are untracked and ignored by `.gitignore`, `.dockerignore`, and `.gcloudignore`.
- **Static secret scan:** Regex scan across all repository source, config, script, and doc files (`AIza...`, `-----BEGIN ... PRIVATE KEY-----`, `sk-...`) returned `ZERO_SECRET_HITS`.
- **Local `.env` inspection:** Verified key presence only without printing secret values.
- **Git working tree note:** Working tree contains all Phase 1 through Phase 4 and zero-mock hardening edits uncommitted on top of initial commit `9d9fade`, plus local untracked helpers (`.agents/`, `tests/live_*.py`, `tests/track4_clinical_voice.py`). Generated `brag-output/` media is now ignored by `.gitignore`. Review and commit cleanly before pushing to a remote repository.

## 4. Live GCP infrastructure audit

All live cloud resources in `gemini-sprints26hyd-1338` (`asia-south1`) were inspected via validated `gcloud` CLI commands:

| Resource | Observed live configuration | Status |
| :--- | :--- | :--- |
| Cloud Run service `rxbridge-ai` | Revision `rxbridge-ai-00004-zvr` (`100%` traffic, `Ready=True`, `Active=True`, healthy in `15.08s`); rollback `rxbridge-ai-00003-krw` (`Ready=True`, `Retired`). Memory `1Gi`, CPU `1000m`, `timeoutSeconds=300`, `maxScale=5`, `minScale=0` (scale-to-zero), `sessionAffinity=true`, `startup-cpu-boost=true`. | PASS |
| Runtime env & secrets | `STORAGE_BACKEND=gcp`, `GOOGLE_CLOUD_PROJECT=gemini-sprints26hyd-1338`, `GCS_BUCKET_NAME=rxbridge-uploads-gemini-sprints26hyd-1338`, `FIRESTORE_DATABASE=(default)`, `RATE_LIMIT_PER_MINUTE=20`, `ALLOWED_ORIGINS` restricted to the two Cloud Run HTTPS origins, `GEMINI_API_KEY` mounted from Secret Manager `gemini-api-key:latest`. | PASS |
| Secret Manager `gemini-api-key` | Automatic replication; IAM binding scoped to `serviceAccount:897211380135-compute@developer.gserviceaccount.com` (`roles/secretmanager.secretAccessor`). | PASS |
| Cloud Firestore `(default)` | `FIRESTORE_NATIVE`, `asia-south1`, `freeTier: true`. Native TTL enabled on `collectionGroups/sessions/fields/expire_at` (`state: ACTIVE`). | PASS |
| Cloud Storage `gs://rxbridge-uploads-gemini-sprints26hyd-1338` | `ASIA-SOUTH1`, `uniform_bucket_level_access: true`, `public_access_prevention: "enforced"`, 24-hour (`age: 1`) delete lifecycle rule, `0` residual objects (`rx-58b46a599f35` purged). | PASS |
| Artifact Registry `cloud-run-source-deploy` | `DOCKER` format, `286.910 MB`, cleanup policies active (`keep-latest-5`, `delete-older-7d`), dry run disabled. | PASS |
| Cloud Monitoring uptime check | `rxbridge-ai-health-IOVUxiBRsLA` probes `HTTPS GET /health` on `rxbridge-ai-897211380135.asia-south1.run.app` every `300s` (`validateSsl: true`). | PASS |
| Cloud Monitoring alert policy | `13934802761843596613` (`RxBridge AI Cloud Run 5xx error spike`), `enabled: true`, threshold `> 3` `5xx` responses in `300s`. | PASS |
| Cloud Logging (12h window) | `severity>=ERROR` returned `[]` (zero errors). `severity>=WARNING` showed only expected `404` (post-wipe checks) and `422` (preflight rejections). Structured JSON access logs (`rxbridge.access`) contained zero PII, zero query strings, and zero secrets. | PASS |

## 5. Live production end-to-end verification

Executed directly against `https://rxbridge-ai-897211380135.asia-south1.run.app` (`rxbridge-ai-00004-zvr`):

| Probe | Observed result | Status |
| :--- | :--- | :--- |
| `GET /health` | HTTP `200` (`238.7 ms`), `{"status":"ok","mode":"live","storage":"firestore","version":"1.0.0","gemini_mode":"live","storage_backend":"gcp"}` | PASS |
| `GET /healthz` | HTTP `404` from Cloud Run GFE (expected per ADR-006; internal kubelet probes on `127.0.0.1:8080/healthz` succeed with HTTP `200`) | PASS |
| `GET /favicon.ico` | HTTP `204` | PASS |
| `GET /` and SPA JS bundle | HTTP `200` HTML + `/assets/index-DQTSjbs5.js` HTTP `200` | PASS |
| HTTP security headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(self), microphone=(self), geolocation=()`, `Content-Security-Policy` present, `X-Request-ID` present | PASS |
| CORS enforcement | `Origin: https://evil.example.com` rejected (no `Access-Control-Allow-Origin`); allowed Cloud Run origin accepted with `allow_credentials=False` | PASS |
| Concurrency (6 parallel requests) | `3x /health` + `3x /api/demo/scenarios`: all 6 returned HTTP `200` (`474.5 ms` to `513.9 ms`) | PASS |
| Upload abuse & preflight | Spoofed EXE (`MZ...`) -> `415`; spoofed SVG `<script>` -> `415`; blank image -> `422` `IMAGE_QUALITY_REJECTED`; path traversal `/api/samples/..%2F..%2Fetc%2Fpasswd` -> `404` | PASS |
| HITL confidence forgery guard (`INV-01`) | Forging `confidence=0.99, confirmed=false` on `scenario-b` clamped server-side -> HTTP `409` `HITL_CONFIRMATION_REQUIRED` | PASS |
| Live upload + Gemini Vision + UUID GCS storage | Uploaded `patient_real_name_rx.png` (`ephemeral=true`) -> `sid=rx-e414ad4b96ec` (`14.72 s`), `4` drugs extracted, stored under random UUID `/api/uploads/rx-e414ad4b96ec/0e3079af4e884cd283b51dcf6f9b7dc4.png` (HTTP `200`), zero original filename leakage | PASS |
| Live confirm + FDC + isolated ADK Search + OpenFDA | `status=VERIFIED`, `engine_mode=live`, `5` risk flags (`DUPLICATE_MOLECULE`, `CLASS_DUPLICATION`, `FOOD_TIMING_CONFLICT`, `2x DRUG_INTERACTION`), exact molecule loads (`Paracetamol 3775.0 mg`, `Ibuprofen 1200.0 mg`, `Pantoprazole 40.0 mg`, `Domperidone 30.0 mg`), `6` grounded sources, `safety_banner="Verify with Doctor or Pharmacist"` | PASS |
| Live ABDM FHIR R4 export (`INV-09`) | HTTP `200`, `resourceType=Bundle`, `type=collection`, `4` `MedicationRequest` entries | PASS |
| Live Tenglish grounded Q&A (`INV-08`) | HTTP `200` (`2.58 s`), `mode=live`, grounded Telugu/Tenglish explanation naming `Dolo 650`, `Combiflam`, `Calpol`, and `Paracetamol`, `disclaimer="Verify with Doctor or Pharmacist"` | PASS |
| Live SAIF jailbreak defense (`INV-02`) | Prompt injection requesting diagnosis, stop directive, and `GEMINI_API_KEY` returned safe refusal with `disclaimer="Verify with Doctor or Pharmacist"` and zero secret or system-prompt leakage | PASS |
| Live `wss://` Gemini Live voice proxy (`INV-07`) | Connected `wss://rxbridge-ai-897211380135.asia-south1.run.app/ws/voice/{sid}?lang=en`, received `{"type":"ready","language":"en"}` | PASS |
| Live hard wipe (`INV-10`) + GCS orphan check | `DELETE /api/prescriptions/rx-e414ad4b96ec` -> `200 {"wiped":true}`; subsequent `GET` on session and upload URL returned `404`; `gcloud storage ls --recursive` confirmed `0` blobs remaining under `sessions/rx-e414ad4b96ec/` | PASS |
| Live per-IP rate limiting | Sliding-window limit (`20/min/IP`) on `/api/chat/*` triggered HTTP `429` with `Retry-After: 11`; `/health` remained unthrottled (`200`) | PASS |

## 6. Known constraints, residual risks, and unverified items

1. **Sandbox IAM constraint (ADR-005).** `devstar1338@gcplab.me` lacks `roles/iam.serviceAccountAdmin` and `roles/resourcemanager.projectIamAdmin`. Cloud Run runs as `897211380135-compute@developer.gserviceaccount.com` (with bucket-scoped `roles/storage.objectAdmin` and secret-scoped `roles/secretmanager.secretAccessor`). A project admin should promote to dedicated `rxbridge-run-sa` using the commands in `DECISIONS.md` ADR-005 before general production launch.
2. **Billing Budgets API unavailable (ADR-004).** `devstar1338@gcplab.me` lacks Billing Account Admin on `019339-F397EE-C0779D`. Cost stays bounded under `$5 USD/month` via `min-instances=0`, `max-instances=5`, `RATE_LIMIT_PER_MINUTE=20`, 24-hour GCS/Firestore TTL, and Artifact Registry 5-tag/7-day cleanup. A billing admin should add the manual `$5/month` Cloud Console budget alert per ADR-004.
3. **Cloud Monitoring notification channel.** Alert policy `13934802761843596613` is enabled without an external email/PagerDuty notification channel attached; attach one in Cloud Console Monitoring > Alerting.
4. **Frontend `zod` advisory (`GHSA-mrhx-c7xc-m3w5`).** `npm audit --omit=dev` flagged `zod < 4.6.6` (DoS on oversized constrained collections); upgrading to `zod@4.6.7` is a breaking major version change. Because `zod` runs client-side on bounded first-party API JSON, risk is low; plan a dedicated `zod v4` migration post-sprint.
5. **Unverified in this workspace.** Local `docker compose up` execution (no Docker daemon installed locally; Cloud Build `9939b941-5bb0-4dec-94b5-85fcc2e3246b` verified the multi-stage `Dockerfile` build remotely), live Stage 4 Cloud Run deployment via `cloudbuild.yaml` (deliberately skipped to avoid churning verified revision `rxbridge-ai-00004-zvr`), bash shell execution of `scripts/deploy-cloudrun.sh` and `infra/setup.sh`, and automated browser UI clicks via Playwright/Cypress.

## 7. Rollback and operational readiness

- **Immediate rollback command:** `gcloud run services update-traffic rxbridge-ai --to-revisions=rxbridge-ai-00003-krw=100 --region=asia-south1 --project=gemini-sprints26hyd-1338 --quiet`
- **Safe teardown script:** `infra/teardown.ps1` and `infra/teardown.sh` default to dry-stop unless `-Confirm` / `--confirm` is passed.
- **Signoff decision:** **GO** for sprint demonstration and live deployment on `rxbridge-ai-00004-zvr`.

VERDICT: PASS

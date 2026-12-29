# RxBridge AI Architecture Decisions (`gdp-event-5oh2qd`)

This file records the production architecture, security, persistence, and FinOps decisions behind [RxBridge AI](README.md).

## ADR-001: Hybrid Deterministic + Multi-Agent ADK + Gemini Live Architecture

RxBridge AI separates strict clinical arithmetic from probabilistic vision and language reasoning:

- **Deterministic Python Core (`fdc_catalog.py`, `strip_matcher.py`, `fhir.py`):** Duplicate active-molecule math (`INV-03`), HITL gating (`INV-01`), and ABDM FHIR R4 schema generation (`INV-09`) run identically across live and offline Judge Demo modes.
- **Gemini 4 Vision (`gemini-helium`):** Extracts handwritten prescriptions, discharge PDFs, and blister strips into strict Pydantic v2 models with normalized `0..1000` bounding boxes, orientation handling (`0/90/180/270°`), cancelled-line detection, and `WEEKLY`/`TAPERING`/`IU` unit support.
- **Isolated Google ADK Search Agent (`google_search` only):** Kept strictly separate from custom tool functions to prevent ADK tool-mixing failures. Combines live Google Search grounding with OpenFDA label lookups for clickable citations.
- **Gemini Live API Proxy (`gemini-live-1`, `api_version="v1beta"`):** Proxied through FastAPI (`wss://`) so `GEMINI_API_KEY` remains server-side, enforces `SIGTERM` graceful close (`1001`) plus backoff, and degrades cleanly to grounded text + browser TTS (`INV-07`).

## ADR-002: Live Production Deployment on `gdp-event-5oh2qd` (`asia-south1`)

- **Status:** Accepted and live on revision `rxbridge-ai-00006-xxq` (`100%` traffic; rollback: `rxbridge-ai-00005-8jv`).
- **Date:** 2026-12-29.
- **Primary URL:** `https://rxbridge-ai-441597538998.asia-south1.run.app`
- **Canonical Alias:** `https://rxbridge-ai-5cdz7uoohq-el.a.run.app`
- **Persistence (`STORAGE_BACKEND=gcp`):**
  - **Firestore Native `(default)`** (`asia-south1`, `freeTier: true`), writing `ttl_expires_at` and `expire_at` (`+24h` UTC) on session documents.
  - **Cloud Storage** `gs://rxbridge-uploads-gdp-event-5oh2qd` (`asia-south1`, uniform IAM, public access prevention, 1-day lifecycle auto-delete via `infra/lifecycle-24h.json`) using random UUID object keys (`sessions/{session_id}/{uuid}{ext}`).
  - **Local fallback (`STORAGE_BACKEND=local`):** SQLite (WAL mode) and local disk under `DATA_DIR` for zero-friction offline development and CI.
- **Hard Wipe (`INV-10`):** `DELETE /api/prescriptions/{session_id}` deletes the Firestore document, subcollections, and every GCS object under `sessions/{session_id}/`. Subsequent `GET` returns `404`.

## ADR-003: Least-Privilege Runtime IAM (`rxbridge-run-sa`)

Cloud Run revision `rxbridge-ai-00006-xxq` runs under the dedicated service account `rxbridge-run-sa@gdp-event-5oh2qd.iam.gserviceaccount.com` with only the minimal permissions required:

| Role | Scope | Purpose |
| :--- | :--- | :--- |
| `roles/secretmanager.secretAccessor` | Secret `gemini-api-key` | Read `GEMINI_API_KEY` at runtime (never logged or baked in image) |
| `roles/storage.objectAdmin` | Bucket `gs://rxbridge-uploads-gdp-event-5oh2qd` | Store and hard-delete uploaded Rx/strip images |
| `roles/datastore.user` | Project `gdp-event-5oh2qd` | Read, write, and delete Firestore session documents |
| `roles/logging.logWriter` | Project `gdp-event-5oh2qd` | Emit zero-PII structured JSON Cloud Logs |
| `roles/cloudtrace.agent` | Project `gdp-event-5oh2qd` | Export latency traces |

## ADR-004: SAIF Prompt-Injection Defense & Clinical Guardrails

1. **XML Delimiter Isolation (`backend/app/services/safety_validator.py`):** Untrusted OCR text, user chat queries, and grounding snippets are wrapped inside `<untrusted_prescription_text>`, `<untrusted_user_query>`, and `<untrusted_grounding_snippet>` tags with strict non-execution instructions.
2. **Post-Generation Output Validator:** Blocks diagnostic claims, unilateral stop/dose-change directives, and credential/system-prompt leaks (`AIza...`, `AQ....`, `GEMINI_API_KEY`). Guarantees clinical citations and **"Verify with Doctor or Pharmacist"** on every risk alert (`INV-02`).
3. **HITL Confidence Forgery Clamp (`INV-01`):** `POST /api/prescriptions/{id}/confirm` clamps submitted `drug.confidence` to the stored server score so crafted payloads cannot bypass `<0.85` locking (`HTTP 409`).
4. **Upload, Metadata & Rate-Limit Hardening:** Magic-byte rejection (`HTTP 415` for spoofed `.exe`/`.html`/`.svg`), size caps (`10 MB` file / `25 MB` request → `HTTP 413`), EXIF GPS stripping, rightmost-hop `X-Forwarded-For` sliding-window rate limiter (`RATE_LIMIT_PER_MINUTE=20`), restricted CORS (`ALLOWED_ORIGINS`), security response headers, and zero-PII structured JSON logs.

## ADR-005: FinOps Controls (`<= $5 USD/month` Target)

- **Cloud Run:** `min-instances=0` (scale to zero when idle), `max-instances=5`, `1Gi` memory, `timeout=300`, `session-affinity`, `cpu-boost`.
- **Artifact Registry (`cloud-run-source-deploy`, `asia-south1`):** Cleanup policy keeps the latest 5 versions and deletes older/untagged images after 7 days (`infra/ar-cleanup-policy.json`).
- **Storage TTL:** 24-hour GCS lifecycle delete + Firestore `expire_at` TTL prevents idle storage growth.
- **Model Tiering:** Flash-class `gemini-helium` default (`~$0.56` per 100 full workflow runs including Vision, ADK Search, 2 chat turns, and 1 min `gemini-live-1` audio).
- **Estimated Monthly Total (low-to-moderate demo traffic):** `$0.66 – $4.32 USD/month`.

## ADR-006: Health Probe Standardization (`/health` vs `/healthz`)

Google Front End intercepts `/healthz` externally on `*.run.app` domains and returns HTTP `404` before traffic reaches FastAPI. External clients and uptime monitors probe `GET /health` (`200 OK`, returning `status`, `mode`, `storage`, `version`, `gemini_mode`, and `storage_backend`). Cloud Run's internal kubelet startup and liveness probes bypass GFE and probe `:8080/healthz` directly (`200 OK`, confirmed in Cloud Run logs).

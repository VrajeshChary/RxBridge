# RxBridge AI architecture decisions (ADR-002 to ADR-007)

This file records the production hardening decisions adopted after [ADR-001](docs/ADR-001-architecture.md).

## ADR-007: Migration to `gdp-event-j2xxpm` with dedicated least-privilege SA & `gemini-4-hydrogen` Interactions resilience

- **Status.** Accepted and live on `rxbridge-ai-00002-9bs`.
- **Date.** 2026-12-28.

### Decision

Migrated RxBridge AI to the Google Builders Hub event project **`gdp-event-j2xxpm`** (Project Number `584502847106`, region `asia-south1`):

- **Live URL:** `https://rxbridge-ai-584502847106.asia-south1.run.app` (canonical alias `https://rxbridge-ai-srmiuytwza-el.a.run.app`), active revision `rxbridge-ai-00002-9bs` (`100%` traffic).
- **Dedicated least-privilege runtime SA:** `rxbridge-run-sa@gdp-event-j2xxpm.iam.gserviceaccount.com` bound to `roles/secretmanager.secretAccessor` (scoped to `gemini-api-key` and `gemini-interactions-key`), `roles/storage.objectAdmin` (scoped to `gs://rxbridge-uploads-gdp-event-j2xxpm`), `roles/datastore.user`, `roles/logging.logWriter`, and `roles/cloudtrace.agent`.
- **Persistence & FinOps guardrails:** Firestore Native `(default)` in `asia-south1` (`freeTier: true`, native TTL on `sessions.expire_at`), GCS bucket `gs://rxbridge-uploads-gdp-event-j2xxpm` (uniform IAM, public access prevention, 24h lifecycle delete), Artifact Registry `cloud-run-source-deploy` cleanup (`keep-latest-5`, `delete-older-7d`), Cloud Run `min-instances=0`, `max-instances=5`, `memory=1Gi`, `timeout=300`, `session-affinity`.
- **Dual live Gemini resilience (`gemini-4-hydrogen`):** Keeps `gemini-helium` + `GoogleSearch` as primary live Vision/ADK/chat engine and `gemini-live-1` for bidirectional voice; adds `https://generativelanguage.googleapis.com/v1beta/interactions` (`gemini-4-hydrogen`) via Secret Manager `gemini-interactions-key` as a 100% live secondary chat resilience path (zero mock fallback) and extends `safety_validator.py` `redact_secrets()` to scrub `AQ.` keys alongside `AIza...`.
- **CORS:** Strictly locked to `ALLOWED_ORIGINS=https://rxbridge-ai-584502847106.asia-south1.run.app,https://rxbridge-ai-srmiuytwza-el.a.run.app`.

---

Each earlier decision below reflects real constraints observed on the prior sandbox project (`gemini-sprints26hyd-1338`, account `devstar1338@gcplab.me`).

## Build-type justification: isolated ADK + Gemini Live + deterministic core

RxBridge AI combines three distinct runtime layers rather than a single monolithic prompt:

- **Deterministic Python core (`fdc_catalog.py`, `strip_matcher`, `fhir.py`).** Duplicate active-molecule arithmetic (`INV-03`), HITL gating (`INV-01`), and FHIR R4 schema generation (`INV-09`) must produce identical results on every run, including offline Judge Demo Mode.
- **Isolated Google ADK search agent (`google_search` only).** Mixing `google_search` with custom function tools triggers ADK constraint conflicts. Running `google_search` inside a dedicated isolated ADK agent and running OpenFDA plus FDC decomposition in Python yields reliable grounding citations alongside deterministic alerts.
- **Gemini Live API proxy (`gemini-live-1`, `api_version="v1beta"`).** Seniors and caregivers benefit from low-latency bidirectional voice in English, Telugu, Hindi, and Tamil. Proxying the WebSocket through FastAPI keeps `GEMINI_API_KEY` server-side, enforces `SIGTERM` graceful shutdown (`1001`) plus `429`/`503` backoff, and triggers structured `fallback_required` events (`INV-07`) when Live voice is unavailable.

## ADR-002: Stateless Cloud Run persistence with explicit backend switching

- **Status.** Accepted and live on `rxbridge-ai-00003-krw`.
- **Date.** 2026-12-28.

### Context

Earlier revisions (`rxbridge-ai-00001-jsf` and `rxbridge-ai-00002-dw7`) ran with local SQLite on ephemeral container disk. Scale-to-zero clears active sessions when an instance stops. Multi-instance scale-out splits session state across containers even with `sessionAffinity: true`.

### Decision

Provision stateless persistence via `infra/setup.ps1` (and `infra/setup.sh`), replace the single `storage.py` module with the pluggable `backend/app/storage/` package (`base.py`, `local_sqlite.py`, `gcp_firestore_gcs.py`, and `__init__.py`), and add `STORAGE_BACKEND` (`auto`, `gcp`, or `local`) in `backend/app/config.py`:

- Live production revision **`rxbridge-ai-00003-krw`** runs with `STORAGE_BACKEND=gcp`, `GOOGLE_CLOUD_PROJECT=gemini-sprints26hyd-1338`, `FIRESTORE_DATABASE=(default)` (Firestore Native, `asia-south1`, `freeTier: true`), and `GCS_BUCKET_NAME=rxbridge-uploads-gemini-sprints26hyd-1338` (`asia-south1`, uniform bucket-level access, public access prevention, 24-hour delete lifecycle rule from `infra/lifecycle-24h.json`).
- `local` selects SQLite (WAL mode, atomic writes) and local disk under `DATA_DIR`.
- `auto` (default) selects `gcp` when `GOOGLE_CLOUD_PROJECT` is non-empty and `local` otherwise.

Store both `ttl_expires_at` and `expire_at` (`created_at + 24 hours`, UTC) on each Firestore session document for native Firestore TTL expiry. Store uploaded media in GCS under random UUID object keys (`sessions/{session_id}/{uuid}{ext}`), never raw patient filenames. In `cleanup_expired_ephemeral`, query only the single field `created_epoch < cutoff` and filter `ephemeral is True` in Python to avoid requiring a composite Firestore index. On `wipe_session`, suppress `NotFound` errors, delete the Firestore document and any subcollections (`doc_ref.collections()`), and delete every GCS blob under `sessions/{session_id}/`.

### Consequences

- Cloud Run scales safely across instances and restarts without losing active sessions.
- Ephemeral wipe and 24-hour TTL enforce `INV-10` across metadata, subcollections, and uploaded media.
- Local development and offline Judge Demo Mode run with zero cloud setup (`STORAGE_BACKEND=local`).

## ADR-003: SAIF prompt-injection defense in depth

- **Status.** Accepted.
- **Date.** 2026-12-28.

### Context

RxBridge AI processes untrusted prescription images, blister strip photos, and free-text patient questions. An attacker can embed prompt-injection text inside an image, PDF, or chat message to request unauthorized diagnoses, suppress duplicate-molecule alerts, or forge high HITL confidence values.

### Decision

Layer deterministic controls aligned with the Google Secure AI Framework (SAIF):

1. **Dedicated safety validator (`backend/app/services/safety_validator.py`).** Consolidate delimiter isolation, adversarial intent detection, safe refusal generation, plain-text sanitization, and post-generation validation into `safety_validator.py` (keeping `safety.py` as a compatibility re-export wrapper). Wrap untrusted text with explicit XML constants: `<untrusted_prescription_text>`, `<untrusted_user_query>`, and `<untrusted_grounding_snippet>`.
2. **Post-generation enforcement.** `validate_clinical_output` blocks diagnostic claims, unilateral stop or dose-change directives, and secret or system-prompt leaks (`AIza...`, `GEMINI_API_KEY`, `VERIFIED CARE PLAN CONTEXT`). `enforce_risk_citations_and_banner` ensures every risk alert includes citations and **"Verify with Doctor or Pharmacist"** (`INV-02`).
3. **HITL confidence forgery guard.** On `POST /api/prescriptions/{session_id}/confirm`, map submitted drugs against stored `session.extracted_drugs` by ID and clamp `drug.confidence = min(drug.confidence, stored_drug.confidence)`. Sanitize submitted `brand_name`, `dosage_strength`, and `frequency_raw` via `sanitize_plain_text`.
4. **Upload and metadata hardening.** Reject spoofed executable or markup files (`MZ`, `\x7fELF`, `<!DOCTYPE`, `<html`, `<svg`, `#!/`, or disallowed script extensions) with HTTP `415`. Enforce a `10 MB` per-file cap and `25 MB` total request cap with HTTP `413`. Strip EXIF metadata on JPEGs, WEBPs, and metadata-bearing PNGs after `ImageOps.exif_transpose` so GPS coordinates and camera metadata never reach disk or GCS.
5. **Transport hardening and structured zero-PII logging.** Set `CORSMiddleware` to `allow_credentials=False`, restricted methods (`GET`, `POST`, `DELETE`, `OPTIONS`), and restricted headers (`Content-Type`, `Accept`). Emit `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(self), microphone=(self), geolocation=()`, and a `Content-Security-Policy` header on non-doc routes. Log structured JSON (`severity`, `request_id`, `endpoint`, `status_code`, `latency_ms`, `mode`) with secret scrubbing and zero OCR text, drug names, or chat transcripts.

### Consequences

- A crafted request body cannot bypass `INV-01` by raising a low confidence score to `0.99`.
- Uploaded photos retain visual accuracy without storing patient location metadata.
- Deterministic Python checks remain authoritative even if an upstream model drifts.

## ADR-004: FinOps target at or under $5 USD per month without Billing Budgets API

- **Status.** Accepted.
- **Date.** 2026-12-28.

### Context

Creating programmatic budgets via the Cloud Billing Budgets API returned `PERMISSION_DENIED` on the organizer billing account (`019339-F397EE-C0779D`) from sandbox account `devstar1338@gcplab.me` on project `gemini-sprints26hyd-1338`. Automated API-based spend alerts cannot be provisioned from this workspace.

### Decision

Enforce a **$5 USD per month or less** operating target through service quotas, runtime configuration, and lifecycle policies:

- **Cloud Run scale bounds.** Keep `min-instances=0` (scale to zero when idle) and `max-instances=5` to cap burst spend.
- **Flash-class model selection.** Default vision extraction and chat to `gemini-helium` and realtime voice to `gemini-live-1`.
- **Rightmost-hop rate limiting.** Apply sliding-window per-IP rate limiting (`RATE_LIMIT_PER_MINUTE=20`) on `/extract`, `/strips`, `/confirm`, `/chat`, and `/ws/voice`. Read the rightmost untrusted hop (`parts[-trusted_proxy_hops]`) from `X-Forwarded-For` appended by Cloud Run GFE to stop leftmost-IP header spoofing. Leave `/health`, `/healthz`, and `/api/demo/*` unthrottled.
- **Storage TTL.** Auto-expire uploaded images after 24 hours via GCS lifecycle policy and expire Firestore sessions with `ttl_expires_at` / `expire_at`.
- **Artifact Registry cleanup.** Applied live via `infra/ar-cleanup-policy.json` to `cloud-run-source-deploy` (`asia-south1`, dry run disabled): `keep-latest-5` (`keepCount: 5`) and `delete-older-7d` (`604800s`).
- **Cloud Monitoring.** Live HTTPS uptime check `projects/gemini-sprints26hyd-1338/uptimeCheckConfigs/rxbridge-ai-health-IOVUxiBRsLA` probes `/health` every 5 minutes, and alert policy `projects/gemini-sprints26hyd-1338/alertPolicies/13934802761843596613` fires when `5xx` responses exceed 3 in 5 minutes (`infra/monitoring/`).

### Itemized token cost math for 100 full runs

Assumes Flash-class indicative pricing of `$0.10 / 1M` input tokens and `$0.40 / 1M` output tokens for `gemini-helium`, and `$0.50 / 1M` text/audio-equivalent input tokens and `$2.00 / 1M` output tokens for `gemini-live-1` (verify current regional pricing in Google Cloud Billing before production budgeting):

| Workflow step (per run) | Model | Input tokens / run | Output tokens / run | 100 runs total (in / out) | Estimated cost (100 runs, USD) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Vision Rx + strip extraction | `gemini-helium` | `3,500` | `800` | `350k / 80k` | `$0.067` |
| Isolated ADK search verification | `gemini-helium` | `2,000` | `600` | `200k / 60k` | `$0.044` |
| Multilingual Q&A chat (2 turns) | `gemini-helium` | `2,400` | `700` | `240k / 70k` | `$0.052` |
| Live voice session (~1 min audio) | `gemini-live-1` | `2,000` | `1,500` | `200k / 150k` | `$0.400` |
| **Token subtotal (100 live runs)** | | **`9,900`** | **`3,600`** | **`990k / 360k`** | **`$0.563`** |

### Monthly cost estimate (low-to-moderate demo traffic)

| Service | Configuration | Estimated monthly cost (USD) |
| :--- | :--- | :--- |
| Cloud Run (`rxbridge-ai`) | `asia-south1`, `1 vCPU`, `1 GiB`, `min=0`, `max=5`, ~10k requests | `$0.00` (free tier) to `$1.20` |
| Gemini API (`gemini-helium` and `gemini-live-1`) | Rate-limited (`20 req/min/IP`), ~100 to 500 live runs; demos offline | `$0.56` to `$2.82` |
| Cloud Firestore Native | `asia-south1`, 24-hour TTL (`ttl_expires_at` / `expire_at`), <10k docs | `$0.00` (free tier) |
| Cloud Storage | Regional `asia-south1` (`GCS_BUCKET_NAME`), 24-hour lifecycle delete | `$0.00` to `$0.05` |
| Artifact Registry | Keep 5 latest tags, delete older than 7 days (<2 GB) | `$0.10` to `$0.25` |
| Secret Manager and Cloud Logging | 1 active secret (`gemini-api-key`), structured JSON logs | `$0.00` (free tier) |
| **Total estimated** | | **`$0.66` to `$4.32`** |

### Manual Cloud Console Billing Budget setup

Because the Billing Budgets API returns `PERMISSION_DENIED` on `019339-F397EE-C0779D`, a billing account administrator should configure a manual budget alert:

1. Open Google Cloud Console and go to **Billing** > **Budgets & alerts**.
2. Select billing account `019339-F397EE-C0779D` and click **Create budget**.
3. Set the scope to project `gemini-sprints26hyd-1338` and set a monthly amount of `$5.00`.
4. Add threshold rules at `50%`, `80%`, and `100%` of actual spend and `100%` of forecasted spend.
5. Enable email notifications for billing admins and project owners, then click **Finish**.

### Consequences

- Cost stays under `$5 USD/month` even without API-driven billing budgets.
- Operators have exact token assumptions and manual steps to close the console alert gap.

## ADR-005: Sandbox IAM constraints and least-privilege production promotion

- **Status.** Accepted.
- **Date.** 2026-12-28.

### Context

In project `gemini-sprints26hyd-1338`, `infra/setup.ps1` created the service account `rxbridge-run-sa@gemini-sprints26hyd-1338.iam.gserviceaccount.com`, but all four project-level `gcloud projects add-iam-policy-binding` calls were denied because sandbox account `devstar1338@gcplab.me` lacks `roles/resourcemanager.projectIamAdmin`. The live Cloud Run revision **`rxbridge-ai-00003-krw`** therefore stays attached to `897211380135-compute@developer.gserviceaccount.com` (with bucket-level `roles/storage.objectAdmin` granted on `gs://rxbridge-uploads-gemini-sprints26hyd-1338`).

### Decision

Document the sandbox limitation explicitly and provide the exact promotion commands for a project administrator to attach a dedicated least-privilege runtime service account (`rxbridge-run-sa`) in production. Do not run these IAM commands automatically from agent sessions.

### Production promotion commands (run by a project admin)

```bash
# 1. Create the dedicated runtime service account
gcloud iam service-accounts create rxbridge-run-sa \
  --display-name="RxBridge AI Cloud Run runtime" \
  --project=gemini-sprints26hyd-1338 \
  --quiet

# 2. Grant least-privilege runtime roles
SA="serviceAccount:rxbridge-run-sa@gemini-sprints26hyd-1338.iam.gserviceaccount.com"

for ROLE in \
  roles/datastore.user \
  roles/storage.objectAdmin \
  roles/secretmanager.secretAccessor \
  roles/logging.logWriter; do
  gcloud projects add-iam-policy-binding gemini-sprints26hyd-1338 \
    --member="${SA}" \
    --role="${ROLE}" \
    --quiet
done

# 3. Redeploy Cloud Run attached to rxbridge-run-sa
gcloud run services update rxbridge-ai \
  --service-account="rxbridge-run-sa@gemini-sprints26hyd-1338.iam.gserviceaccount.com" \
  --region=asia-south1 \
  --project=gemini-sprints26hyd-1338 \
  --quiet
```

For tighter object isolation, bind `roles/storage.objectAdmin` at the single uploads bucket (`GCS_BUCKET_NAME`) instead of the project level. Bind `roles/secretmanager.secretAccessor` at the single `gemini-api-key` secret instead of the project level.

### Consequences

- Production avoids broad default Compute Engine service account permissions.
- The sandbox deployment remains reproducible while awaiting admin promotion.

## ADR-006: Health probe standardization on `/health`

- **Status.** Accepted.
- **Date.** 2026-12-28.

### Context

During live Cloud Run auditing, requests to `/healthz` on both `https://rxbridge-ai-897211380135.asia-south1.run.app/healthz` and `https://rxbridge-ai-c7w5cy2f4q-el.a.run.app/healthz` returned HTTP `404` (`text/html; charset=UTF-8`). Google Front End reserves `/healthz` on `*.run.app` domains and intercepts those requests before they reach FastAPI. Requests to `/health` returned HTTP `200` with the expected JSON payload.

### Decision

Standardize all external uptime checks (`rxbridge-ai-health-IOVUxiBRsLA`), `Dockerfile` `HEALTHCHECK`, `docker-compose.yml` health checks, and frontend `getHealth()` calls on `/health`. Keep `/healthz` registered in FastAPI (returning additive `gemini_mode` and `storage_backend` alongside `status`, `mode`, `storage`, and `version`). Cloud Run's internal kubelet startup and liveness probes on `rxbridge-ai-00003-krw` bypass GFE and pass against `/healthz`, while external `*.run.app` traffic always uses `/health`.

### Consequences

- External monitoring and the frontend health indicator work reliably on `*.run.app`.
- Existing contract tests targeting `/healthz` via local `TestClient` or `127.0.0.1` continue to pass.

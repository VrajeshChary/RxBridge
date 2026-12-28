# AGENTS.md: RxBridge AI workspace rulebook

RxBridge AI converts prescription photos, discharge PDFs, and blister strips into human-verified medication schedules, safety alerts, ABDM-ready FHIR R4 exports, and multilingual voice guidance. Read this file and `contracts/openapi.json` before modifying any file.

## Environment facts

- Workspace root: `c:\Users\vraje\Desktop\RxBridge` (no git repository).
- Python runtime: Python 3.13.11 inside `backend\.venv` (no `uv`).
- Node runtime: Node v26.13.0, npm 11.7.0.
- Shell: Windows PowerShell 5.1 (do not use `&&` or bash utilities).
- Local constraints: no Docker daemon, no `GOOGLE_API_KEY` set locally.
- Mode switching: runs 100% offline in Judge Demo Mode when `GOOGLE_API_KEY` is unset; switches to live Gemini 4 Vision (`gemini-helium` default, `gemini-4-neon` override), isolated ADK `google_search`, OpenFDA, and Gemini Live API (`gemini-live-1`, `api_version="v1beta"`) when configured; switches storage from SQLite and local disk to Cloud Firestore and GCS when `GOOGLE_CLOUD_PROJECT` is set.

## Directory ownership (strict disjoint writes)

| Owner | Allowed paths | Must not touch |
| :--- | :--- | :--- |
| `@architect-pm` | `docs/PRD.md`, `docs/EDGE_CASES.md`, `docs/ADR-001-architecture.md`, `AGENTS.md`, `contracts/openapi.json` | `backend/`, `frontend/`, `tests/`, `Dockerfile`, `scripts/` |
| `@backend-ai` | `backend/**` | `frontend/`, `docs/`, `contracts/`, `Dockerfile`, `tests/` |
| `@frontend-ux` | `frontend/**` | `backend/`, `docs/`, `contracts/`, `Dockerfile`, `tests/` |
| `@devops-infra` | `Dockerfile`, `.dockerignore`, `.env.example`, `cloudbuild.yaml`, `scripts/**`, `README.md`, deployment docs | `backend/app/`, `frontend/src/`, `contracts/`, `tests/` |
| `@qa-verifier` | `tests/**` (read-only on all app code) | `backend/`, `frontend/`, `docs/`, `contracts/`, `Dockerfile` |

## Skill activation table

| Role | Assigned skills |
| :--- | :--- |
| `@architect-pm` | `architect`, `technical-writing`, `not-x-but-y`, `unslop`, `gravitas`, `principle-foundational-thinking`, `principle-model-the-domain`, `principle-type-system-discipline`, `principle-boundary-discipline`, `why` |
| `@backend-ai` | `gemini-api-dev`, `gemini-live-api-dev`, `openfda-database`, `google-cloud-solution-build-deploy-agents`, `google-cloud-solution-agentic-ai-bidirectional-streaming`, `google-cloud-storage-basics`, `cloud-databases-onboarding`, `principle-make-operations-idempotent`, `principle-boundary-discipline`, `gravitas` |
| `@frontend-ux` | `typescript-best-practices`, `aura-check`, `principle-experience-first`, `principle-type-system-discipline`, `principle-boundary-discipline`, `not-x-but-y`, `unslop`, `gravitas` |
| `@devops-infra` | `cloud-run-basics`, `gcloud`, `google-cicd-deploy`, `google-cloud-recipe-auth`, `iam-helper-for-code-aware-access`, `technical-writing`, `unslop` |
| `@qa-verifier` | `tdd`, `gravitas`, `interrogate`, `blast-radius`, `principle-test-behavior-not-implementation`, `principle-prove-it-works`, `principle-fix-root-causes`, `typescript-best-practices` |

## Locked API endpoints (`contracts/openapi.json`)

| Method and path | Purpose | Key contract details |
| :--- | :--- | :--- |
| `GET /healthz`, `GET /health` | Health probe | `{"status": "ok", "mode": "live"|"demo", "storage": "firestore"|"sqlite", "version": "1.0.0"}` |
| `GET /api/demo/scenarios` | List demo presets | Returns `scenario-a`, `scenario-b`, `scenario-c` |
| `POST /api/demo/{scenario_id}` | Start demo session | Returns pre-extracted `SessionState` with `/api/samples/...` URLs and pixel-aligned `box_2d` `[ymin, xmin, ymax, xmax]` normalized `0..1000` |
| `GET /api/samples/{filename}` | Serve demo images | Serves generated SVG/PNG sample Rx and strip images |
| `GET /api/uploads/{session_id}/{filename}` | Serve uploaded images | Serves session files until purged (`404` after `DELETE`) |
| `POST /api/prescriptions/extract` | Extract Rx/PDF + optional strips | Multipart (`files`, optional `strip_files`, optional `ephemeral: bool`). Returns `SessionState` or `422` `QualityRejectError` (`INV-04`) |
| `POST /api/prescriptions/{session_id}/strips` | Append blister strips | Multipart `strip_files`. Returns updated `SessionState` |
| `GET /api/prescriptions/{session_id}` | Fetch session state | Returns `SessionState` or `404` if missing or wiped |
| `POST /api/prescriptions/{session_id}/confirm` | Confirm HITL audit and verify | Enforces `INV-01` (`HTTP 409` with `unconfirmed_item_ids`). Runs FDC engine, strip cross-matcher, and optional ADK Search/OpenFDA |
| `GET /api/prescriptions/{session_id}/fhir` | Export ABDM-ready FHIR R4 | `HTTP 409` if unverified; otherwise valid FHIR R4 `Bundle` (`collection`) of `MedicationRequest` resources (`INV-09`) |
| `DELETE /api/prescriptions/{session_id}` | Immediate data purge (`INV-10`) | Deletes images and DB row; returns `{"wiped": true, "session_id": "..."}`; next `GET` returns `404` |
| `WS /ws/voice/{session_id}?lang=en\|te\|hi\|ta` | Gemini Live voice proxy | 16kHz PCM in, 24kHz PCM + transcripts out (`gemini-live-1`, `v1beta`). Sends JSON `fallback_required` event when offline or on failure (`INV-07`) |
| `POST /api/chat/{session_id}` | Grounded multilingual Q&A | Supports `en`, `te`, `hi`, `ta`, Tenglish, and Hinglish (`INV-08`). Strictly non-diagnostic (`INV-02`) |

### Shared schema conventions

- `box_2d`: integer array `[ymin, xmin, ymax, xmax]` normalized to `0..1000`. Convert to CSS percentages with `top = ymin / 10`, `left = xmin / 10`, `height = (ymax - ymin) / 10`, `width = (xmax - xmin) / 10`.
- `session.status`: `"EXTRACTED"`, `"VERIFIED"`, or `"WIPED"`.
- `schedule.timing_bucket`: `"SCHEDULED"`, `"AS_NEEDED"`, or `"CONFIRM_TIMING"`.
- Safety banner string: `"Verify with Doctor or Pharmacist"`.

## Safety invariants (`docs/EDGE_CASES.md`)

- `INV-01`: HITL Hard Gate (`HTTP 409` with exact `unconfirmed_item_ids` when `confidence < 0.85` or dosage/frequency missing and unconfirmed).
- `INV-02`: Non-Diagnostic Clinical Guardrail (no diagnoses or stop directives; mandatory citation plus `"Verify with Doctor or Pharmacist"` banner).
- `INV-03`: FDC Molecule Decomposition (`Combiflam`, `Augmentin 625`, `Pan-D`, and other Indian FDCs) plus daily molecule load aggregation.
- `INV-04`: Blurry, rotated, or non-medical upload pre-flight check (`HTTP 422` retake prompt, zero hallucinated drugs).
- `INV-05`: `SOS`, `PRN`, and missing frequencies route to `"As Needed / Confirm Timing"` and never default to Morning.
- `INV-06`: Multi-page PDF and duplicate scan deduplication recorded in `dedup_summary`.
- `INV-07`: Exponential backoff on `429`/`503`; Live WS/mic failure degrades to grounded text Q&A plus browser TTS.
- `INV-08`: Regional code-switching (`en`, `te`, `hi`, `ta`, Tenglish, Hinglish) strictly grounded to verified regimen.
- `INV-09`: Valid ABDM-ready FHIR R4 `Bundle` of `MedicationRequest` resources with dosage instructions and active molecule coding.
- `INV-10`: Privacy toggle (`"Ephemeral Session (Auto-Wipe)"`) and one-click `"Wipe Patient Data"` purge.

## Frontend design tokens

Apply a flat, minimalist clinical aesthetic with generous whitespace and zero 3D clutter:

| Token | Value | Usage |
| :--- | :--- | :--- |
| Background | `#FFFFFF` | Primary canvas |
| Soft surface | `#F8FAFC` | Secondary cards, panels, timeline slots |
| Primary ink | `#0F172A` | Deep slate navy headings and body text |
| Clinical teal | `#0D9488` | Verified states, confirmed bounding boxes, primary actions |
| Amber ink / fill | `#D97706` / `#FEF3C7` | Low-confidence HITL review flags and moderate warnings |
| Crimson ink / fill | `#DC2626` / `#FEE2E2` | High/critical duplicate-molecule and mismatch alerts |
| Font stack | `Inter, "Noto Sans Telugu", "Noto Sans Devanagari", "Noto Sans Tamil", system-ui, sans-serif` | Consistent multilingual legibility |
| Senior Large-Text Mode | One-click toggle scaling root `rem` typography, minimum `44px` tap targets | Accessible reading for seniors and caregivers |

## Code conventions

- **Python (`backend/`).** Always run inside `backend\.venv\Scripts\python.exe`. Use strict Pydantic v2 models matching `contracts/openapi.json`. Keep pure domain logic (FDC decomposition, dedup, quality check, strip matching, FHIR building) decoupled from FastAPI routes and external SDK calls.
- **TypeScript (`frontend/`).** Enable `strict: true`. Never use `any`. Parse external JSON responses at `frontend/src/lib/api.ts` boundaries. Mirror `contracts/openapi.json` shapes exactly in `frontend/src/types/rx.ts`.
- **Prose and UI copy.** Use sentence case headings, straight quotes, active voice, and plain words. Avoid em dashes, negative parallelism, and filler phrases.

## Gravitas verification rules

1. Report only behavior observed by running real commands in this session.
2. Mark live-key-gated integrations (`GOOGLE_API_KEY`, GCS, Firestore, Docker) explicitly as unverified when credentials or daemons are absent.
3. End every verification report with exactly:
   `VERDICT: PASS`
   or
   `VERDICT: FAIL -- <reason>` with failing command output.

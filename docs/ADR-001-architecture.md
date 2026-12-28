# ADR-001: RxBridge AI system architecture

- **Status.** Accepted.
- **Date.** 2026-12-28.
- **Decision owners.** `@architect-pm` (contract), `@backend-ai`, `@frontend-ux`, `@devops-infra`, `@qa-verifier`.

## Context

RxBridge AI must convert handwritten prescriptions, discharge PDFs, and medicine blister strips into verified medication plans, safety reports, ABDM-ready FHIR R4 bundles, and regional voice guidance within a one-day Gemini 4 Sprint. Two environmental constraints shape the architecture:

1. **Local developer and evaluator environment.** Python 3.13.11 inside `backend\.venv` (no `uv`), Node v26.13.0 with npm 11.7.0, Windows PowerShell 5.1, no local Docker daemon, and no `GOOGLE_API_KEY` set by default. The full app must run offline in Judge Demo Mode with deterministic scenarios and a deterministic FDC safety engine.
2. **Production Cloud Run target.** When `GOOGLE_API_KEY` and `GOOGLE_CLOUD_PROJECT` are configured, the same codebase must switch cleanly to live Gemini 4 Vision, isolated Google ADK Search grounding, OpenFDA, Gemini Live API audio streaming, GCS, and Firestore.

## Decision

Build a single-container full-stack web application combining a FastAPI backend (`backend/`) and a React, Vite, TypeScript, and Tailwind frontend (`frontend/`), backed by an explicit mode-switching service layer and a locked OpenAPI 3.1.0 contract (`contracts/openapi.json`).

### System architecture diagram

```mermaid
flowchart LR
    User["Senior, Caregiver, or Judge Browser"] -->|"HTTP / Multipart"| FastAPI["FastAPI Server (Port 8080)"]
    User -->|"WS /ws/voice/{session_id}"| VoiceProxy["Gemini Live WS Proxy"]
    FastAPI -->|"Serves static dist/"| SPA["React + Vite + Tailwind SPA"]

    FastAPI --> Quality["Quality Guard (INV-04) & PDF Dedup (INV-06)"]
    Quality --> Extractor["Extractor Service"]
    Extractor -->|"Live: GOOGLE_API_KEY set"| GeminiVision["google-genai >= 3.8.0 (gemini-helium / gemini-4-neon)"]
    Extractor -->|"Demo: offline default"| DemoEngine["Deterministic Demo & Sample Generator"]

    FastAPI --> Gate["HITL Hard Gate (INV-01, HTTP 409)"]
    Gate --> Verifier["Verifier Pipeline"]
    Verifier --> FDC["Deterministic FDC Catalog & Strip Matcher (INV-03)"]
    Verifier --> ADK["Isolated Google ADK Agent (google_search only)"]
    Verifier --> OpenFDA["OpenFDA Label API"]

    FastAPI --> FHIR["FHIR R4 Bundle Builder (INV-09)"]
    VoiceProxy -->|"Live: api_version=v1beta"| GeminiLive["Gemini Live API (gemini-live-1)"]
    VoiceProxy -->|"Fallback event (INV-07)"| Chat["Grounded Multilingual Chat (/api/chat)"]

    FastAPI --> Storage["Storage Abstraction (INV-10 Purge)"]
    Storage -->|"GOOGLE_CLOUD_PROJECT set"| GCP["GCS Bucket + Cloud Firestore"]
    Storage -->|"Local default"| Local["SQLite + local tmp_uploads/"]
```

### Component decisions

| Layer | Selection | Rationale |
| :--- | :--- | :--- |
| API & WebSocket server | FastAPI + Pydantic v2 + Uvicorn | Native async support for multipart uploads, WebSocket audio proxying, and automatic OpenAPI 3.1 alignment. |
| Multimodal extraction | `google-genai >= 3.8.0` using `gemini-helium` default (`GEMINI_MODEL` overrides to `gemini-4-neon`) | Supports strict Pydantic `response_schema` JSON output and normalized `box_2d` `[ymin, xmin, ymax, xmax]` coordinates in one call. |
| Grounded verification | Dedicated isolated Google ADK `Agent` with `tools=[google_search]` plus OpenFDA REST lookup and deterministic Python FDC engine | Isolating `google_search` avoids tool-mixing errors in ADK. Deterministic FDC math guarantees duplicate Paracetamol alerts even when external APIs fail or run offline. |
| Voice assistant | Gemini Live API `gemini-live-1` pinned to `api_version="v1beta"` via FastAPI WebSocket proxy | Streams 16kHz PCM in and 24kHz PCM plus transcripts out while keeping API keys server-side and injecting verified care-plan context into system instructions. |
| Offline & demo mode | Built-in Judge Demo Mode (`scenario-a`, `scenario-b`, `scenario-c`) + SQLite + local filesystem | Judges can test every invariant locally without secrets, network access, or Docker. |
| Frontend | React + Vite + TypeScript (strict) + Tailwind CSS | Fast builds, strict type alignment against `contracts/openapi.json`, flat minimalist clinical design tokens, and one-click Large-Text Mode. |
| Deployment | Multi-stage `Dockerfile` (Node build into Python runtime) on Google Cloud Run | Single port (`$PORT`, default `8080`) serves both SPA assets and `/api` plus `/ws` endpoints, removing CORS setup and splitting deploy time in half. |
| Persistence | GCS + Cloud Firestore when `GOOGLE_CLOUD_PROJECT` is set; SQLite + `./tmp_data` fallback otherwise | Zero cloud provisioning required for local testing. Instant `DELETE` removes both file blobs and database documents (`INV-10`). |

### State machine and single owner of state

Every session follows one explicit state machine stored in `sessions` (Firestore collection or SQLite table):

```mermaid
stateDiagram-v2
    [*] --> EXTRACTED: POST /api/prescriptions/extract or /api/demo/{id}
    EXTRACTED --> EXTRACTED: POST /api/prescriptions/{id}/strips
    EXTRACTED --> EXTRACTED: POST /api/prescriptions/{id}/confirm (HTTP 409 HITL gate)
    EXTRACTED --> VERIFIED: POST /api/prescriptions/{id}/confirm (all confirmed)
    VERIFIED --> VERIFIED: POST /api/prescriptions/{id}/strips (re-check)
    EXTRACTED --> WIPED: DELETE /api/prescriptions/{id}
    VERIFIED --> WIPED: DELETE /api/prescriptions/{id}
    WIPED --> [*]
```

`storage.py` is the single writer for session state and uploaded image files. Routers remain thin boundary layers that parse inputs, invoke pure domain functions, and persist transitions.

### Verification vs. extraction model split

- **Extraction (`services/extractor.py`)** handles multimodal reading, bounding-box grounding, and `INV-04`/`INV-06` pre-processing.
- **Verification (`services/verifier.py`)** runs after `INV-01` confirms every uncertain or incomplete item. It runs pure deterministic FDC decomposition and strip cross-matching first, then enriches mappings and citations via ADK `google_search` and OpenFDA when live credentials are available.

## Alternatives considered and trade-offs

1. **Separate frontend and backend Cloud Run services.** Rejected. Two services require CORS configuration, two deployments, and dynamic WebSocket origin discovery. One container serving static `dist/` from FastAPI keeps API, WebSocket, and SPA on one origin.
2. **Direct browser-to-Gemini Live WebSocket connection.** Rejected. Exposes `GOOGLE_API_KEY` or requires ephemeral token minting infrastructure during a one-day sprint. Proxying through FastAPI keeps secrets server-side and guarantees uniform `INV-07` fallback behavior.
3. **Attaching OpenFDA and FDC tools directly to the ADK `google_search` agent.** Rejected. Combining `google_search` with custom function tools triggers constraint conflicts across ADK/model configurations. Isolating `google_search` in its own agent and running OpenFDA plus FDC logic deterministically in Python gives repeatable safety alerts.
4. **LLM-only duplicate-molecule detection.** Rejected. Models can miss brand-level FDC overlap or arithmetic daily totals. Pure Python FDC decomposition guarantees deterministic `INV-03` results for `scenario-a` and common Indian brands.
5. **Requiring Docker for local development.** Rejected. Docker is unavailable on the local Windows environment. Running `backend\.venv` Python plus Vite dev server works immediately, while `Dockerfile` targets Cloud Run CI/CD builds.

## Security and privacy notes

- API keys (`GOOGLE_API_KEY`) live only in backend environment variables and never enter frontend bundles.
- `ephemeral` sessions and `DELETE /api/prescriptions/{session_id}` purge both files and database rows (`INV-10`).
- Error handlers return safe clinical messages and retake prompts without exposing stack traces or patient drug strings in server logs.
- Cloud Run deployment uses least-privilege IAM (GCS object admin on the single uploads bucket, Firestore datastore user, and Secret Manager access for `GOOGLE_API_KEY`).

## Consequences

- `contracts/openapi.json` is the single contract shared by backend Pydantic schemas, frontend TypeScript types, and QA verification tests.
- All four build teams can work in parallel against locked endpoints and invariants without stepping on each other's files.
- Live Gemini Vision, ADK Search, OpenFDA, and Live API calls cannot be verified offline without credentials; QA verifies offline Demo Mode end-to-end and explicitly reports live-key-gated checks as unverified until keys are supplied.

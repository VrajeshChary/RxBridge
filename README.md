# RxBridge AI

RxBridge AI converts prescription photos, discharge PDFs, and medicine blister strips into human-verified medication schedules, duplicate-molecule safety alerts, ABDM-ready FHIR R4 bundles, and multilingual live voice guidance. In production on Google Cloud Run, it routes each stage to the matching Gemini 4 model: **Gemini 4 Neon** (`gemini-4-neon`) for multimodal Vision extraction, **Gemini 4 Carbon** (`gemini-4-carbon`) for Search grounding and clinical verification synthesis, **Gemini Helium** (`gemini-helium`) for low-latency multilingual Q&A, **Gemini Live 1** (`gemini-live-1`) for real-time audio over `wss://`, and **Gemini 3.8 Flash TTS** (`gemini-3.8-flash-tts`) for native Indian voices via `POST /api/tts`. Local development without `GEMINI_API_KEY` automatically runs in offline mode.

**Tech stack:** React, Vite, TypeScript, Tailwind CSS; Python, FastAPI, Pydantic v2; Gemini 4 Vision, Google ADK Search, OpenFDA, Gemini Live API; Cloud Run, Firestore Native, Cloud Storage, Secret Manager.

## Live Production Deployment

- **Live URL (no login required):** [https://rxbridge-ai-441597538998.asia-south1.run.app](https://rxbridge-ai-441597538998.asia-south1.run.app)
- **Canonical Alias:** `https://rxbridge-ai-5cdz7uoohq-el.a.run.app`
- **GCP Project & Region:** `gdp-event-5oh2qd` (`asia-south1`, Mumbai)
- **Active Revision:** `rxbridge-ai-00011-vn4` (`100%` traffic; rollback: `rxbridge-ai-00010-5wv`)
- **Runtime Identity:** `rxbridge-run-sa@gdp-event-5oh2qd.iam.gserviceaccount.com` (least-privilege service account)
- **Persistence:** Firestore Native `(default)` (`asia-south1`, 24-hour TTL on `sessions.expire_at`) and GCS `gs://rxbridge-uploads-gdp-event-5oh2qd` (uniform IAM, public access prevention, 24-hour auto-delete lifecycle)
- **Live Health Probe:** `GET https://rxbridge-ai-441597538998.asia-south1.run.app/health` (`200 OK`, `gemini_mode: "live"`, `storage_backend: "gcp"`)

> **Health endpoint note.** Always probe `/health` externally on Cloud Run. Google Front End reserves `/healthz` on `*.run.app` domains and returns HTTP `404` before traffic reaches FastAPI. FastAPI keeps `/healthz` for local parity and Cloud Run's internal startup/liveness probes on port `8080/healthz` (`200 OK`).

> **Clinical safety notice.** RxBridge AI is a non-diagnostic safety co-pilot. Every risk alert cites clinical sources and displays **"Verify with Doctor or Pharmacist"**. Outputs never diagnose conditions or instruct patients to stop medications unilaterally.

## The Problem

Elderly patients, family caregivers, and community clinics in India routinely navigate multi-brand handwritten prescriptions with overlapping fixed-dose combinations (FDCs). One forgotten overlap — such as `Dolo 650`, `Calpol 500`, and `Combiflam` prescribed together — quietly stacks `3,775 mg` of daily Paracetamol next to the `4,000 mg` adult ceiling. Pharmacy dispensing mismatches (`Glycomet 500` prescribed vs `Glycomet 1000 SR` handed out) and confusing Latin shorthand (`BD`, `TDS`, `HS`, `SOS`, `AC`, `PC`) compound preventable medication harm.

## Core Product Workflows

Open [https://rxbridge-ai-441597538998.asia-south1.run.app](https://rxbridge-ai-441597538998.asia-south1.run.app) to run the full clinical verification workflow directly (no account required):

1. **Prescription & blister strip intake:** Upload handwritten prescription photos, multi-page hospital discharge PDFs, and physical foil blister strips. Client-side EXIF normalization, compression, and blur hints prepare images before server-side magic-byte validation (`HTTP 415`), size checks (`HTTP 413`), and Gemini 4 Vision extraction.
2. **Human-in-the-loop Audit Room:** Inspect every extracted drug alongside its `0..1000` bounding box. Entries below `0.85` confidence or missing dosage/frequency remain locked (UI + backend `HTTP 409`) until explicitly confirmed. Add missed prescriptions or home OTC medicines (`+ Add medication`) or remove errors before checking overlaps.
3. **Active-molecule dose math & strip cross-match:** Google ADK Search grounding, OpenFDA labels, and deterministic FDC decomposition calculate daily active-molecule loads (for example, `Dolo 650 + Calpol 500 + Combiflam = 3,775 / 4,000 mg` Paracetamol) and flag pharmacy dispensing mismatches (`Glycomet 500` prescribed vs `Glycomet 1000 SR` strip handed out) with clickable clinical citations.
4. **Senior accessibility, multilingual voice, FHIR & purge:** Toggle **Large Text** (`>= 44px` tap targets), print a 1-page Caregiver Schedule, ask follow-up questions in **Voice Guide** (English, Telugu/Tenglish, Hindi/Hinglish, Tamil/Tanglish, Kannada, Malayalam) with studio native voices, export an **ABDM-ready FHIR R4 Bundle**, and hard-delete all session records and GCS objects with **Wipe Patient Data** (`DELETE` → `200 OK`, subsequent `GET` → `404`).

## Gemini Integration & Architecture

```text
Browser (React 19 + Vite + TypeScript + Tailwind CSS)
   │  HTTPS / Multipart / WSS
   ▼
Cloud Run: rxbridge-ai (asia-south1, min=0, max=5, 1Gi, rxbridge-run-sa)
   ├── FastAPI Security Layer (magic-byte 415, size 413, rightmost-hop 20 req/min/IP, zero-PII JSON logs)
   ├── Hard HITL Gate (INV-01: HTTP 409 on <0.85 or missing frequency; server confidence clamping)
   ├── Gemini 4 Vision (gemini-4-neon): rotation fix, cancelled lines, weekly/taper/IU units, 0..1000 boxes
   ├── Isolated ADK Agent (gemini-4-carbon, google_search only) + Clinical Synthesis (gemini-4-carbon) + OpenFDA + FDC Engine (INV-03)
   ├── Safety Validator (XML delimiter isolation, blocks diagnoses/stop-directives/secret leaks)
   ├── Multilingual Grounded Chat (gemini-helium) + Gemini Interactions fallback (gemini-helium)
   ├── Gemini Live Voice Proxy (gemini-live-1, v1beta, wss://, EN/TE/HI/TA/KN/ML) + Studio TTS (gemini-3.8-flash-tts)
   ├── ABDM FHIR R4 Bundle Exporter (MedicationRequest resources, sanitized)
   └── Pluggable Storage (STORAGE_BACKEND=gcp → Firestore Native + GCS 24h TTL | local → SQLite WAL)
```

### Real-World Exotic Edge Cases

- **Crossed-out drugs (`cancelled_on_rx`)** excluded from active schedule and FHIR exports.
- **Once-weekly high-risk meds (`Methotrexate`)** isolated in a dedicated Weekly banner, never placed in daily Morning slots.
- **Tapering steroids (`40 mg → 20 mg → 10 mg`)** preserved as ordered step-down instructions.
- **Strict unit locking (`IU`, `ml`, `puffs`, `drops`)** preventing insulin units from conflating with milligrams.
- **Multi-page discharge PDF deduplication (`INV-06`)** and non-medical upload rejection (`HTTP 422`, `INV-04`).
- **Adversarial OCR prompt-injection defense** verified at **6/6 pass** inside the **18/18 AI eval suite** ([docs/EVAL_SCORECARD.md](docs/EVAL_SCORECARD.md)).

## Local Setup & Run

### Prerequisites
- Python 3.12 or 3.13 (`backend\.venv` on Windows)
- Node.js 20+ and npm

### Run Locally (Windows PowerShell 5.1)
```powershell
Copy-Item .env.example .env
# Optional: set GEMINI_API_KEY in .env for live mode; leave empty for offline demo mode
.\scripts\run-local.ps1
```

### Manual Setup (`pip` / `npm` / `uvicorn`)
```bash
# Backend
python -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt   # Windows: backend\.venv\Scripts\pip.exe
cd backend && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8080

# Frontend (separate terminal, optional dev server with HMR)
cd frontend && npm install && npm run build
```

### Run Test & Eval Suites
```bash
backend/.venv/bin/python -m pytest -v tests/
cd frontend && npx tsc --noEmit && npx vitest run && npm run build
```

## Cloud Provisioning & Teardown (`gdp-event-5oh2qd`)

- **Provision infrastructure:** `.\infra\setup.ps1` (or `bash infra/setup.sh`) enables all 11 APIs, configures Secret Manager `gemini-api-key`, creates Firestore Native `(default)` and GCS bucket `gs://rxbridge-uploads-gdp-event-5oh2qd` (24-hour lifecycle delete), creates least-privilege `rxbridge-run-sa`, and configures Artifact Registry cleanup (`keep-latest-5`, `delete-older-7d`).
- **Teardown:** `.\infra\teardown.ps1 -Confirm` (add `-DeleteService` to delete `rxbridge-ai`).
- **Rollback command:**
  ```bash
  gcloud run services update-traffic rxbridge-ai --to-revisions=rxbridge-ai-00010-5wv=100 --region=asia-south1 --project=gdp-event-5oh2qd --quiet
  ```

## Safety Disclaimer

RxBridge AI organizes prescriptions and surfaces active-molecule and dispensing risks. It does not diagnose disease, prescribe therapy, or replace clinical advice. Always **Verify with Doctor or Pharmacist** before starting, changing, or stopping any medicine.

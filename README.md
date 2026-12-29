# RxBridge AI

RxBridge AI converts prescription photos, discharge PDFs, and medicine blister strips into human-verified medication schedules, duplicate-molecule safety alerts, ABDM-ready FHIR R4 bundles, and multilingual live voice guidance. When `GEMINI_API_KEY` is unset locally, the app runs offline in Judge Demo Mode; in production on Google Cloud Run, it runs live Gemini 4 Vision (`gemini-helium`), isolated Google ADK Search grounding, OpenFDA lookups, and Gemini Live API (`gemini-live-1`) audio streaming over `wss://`.

**Tech stack:** React, Vite, TypeScript, Tailwind CSS, Framer Motion, WebGL2; Python, FastAPI, Pydantic v2; Gemini 4 Vision, Google ADK Search, OpenFDA, Gemini Live API; Cloud Run, Firestore Native, Cloud Storage, Secret Manager.

## Live Production Deployment

- **Live URL (no login required):** [https://rxbridge-ai-441597538998.asia-south1.run.app](https://rxbridge-ai-441597538998.asia-south1.run.app)
- **Canonical Alias:** `https://rxbridge-ai-5cdz7uoohq-el.a.run.app`
- **GCP Project & Region:** `gdp-event-5oh2qd` (`asia-south1`, Mumbai)
- **Active Revision:** `rxbridge-ai-00003-zvq` (`100%` traffic; rollback: `rxbridge-ai-00002-hbx`)
- **Runtime Identity:** `rxbridge-run-sa@gdp-event-5oh2qd.iam.gserviceaccount.com` (least-privilege service account)
- **Persistence:** Firestore Native `(default)` (`asia-south1`, 24-hour TTL on `sessions.expire_at`) and GCS `gs://rxbridge-uploads-gdp-event-5oh2qd` (uniform IAM, public access prevention, 24-hour auto-delete lifecycle)
- **Live Health Probe:** `GET https://rxbridge-ai-441597538998.asia-south1.run.app/health` (`200 OK`, `gemini_mode: "live"`, `storage_backend: "gcp"`)

> **Health endpoint note.** Always probe `/health` externally on Cloud Run. Google Front End reserves `/healthz` on `*.run.app` domains and returns HTTP `404` before traffic reaches FastAPI. FastAPI keeps `/healthz` for local parity and Cloud Run's internal startup/liveness probes on port `8080/healthz` (`200 OK`).

> **Clinical safety notice.** RxBridge AI is a non-diagnostic safety co-pilot. Every risk alert cites clinical sources and displays **"Verify with Doctor or Pharmacist"**. Outputs never diagnose conditions or instruct patients to stop medications unilaterally.

## The Problem

Elderly patients, family caregivers, and community clinics in India routinely navigate multi-brand handwritten prescriptions with overlapping fixed-dose combinations (FDCs). One forgotten overlap — such as `Dolo 650`, `Calpol 500`, and `Combiflam` prescribed together — quietly stacks `3,775 mg` of daily Paracetamol next to the `4,000 mg` adult ceiling. Pharmacy dispensing mismatches (`Glycomet 500` prescribed vs `Glycomet 1000 SR` handed out) and confusing Latin shorthand (`BD`, `TDS`, `HS`, `SOS`, `AC`, `PC`) compound preventable medication harm.

## 60-Second Judge Test Instructions (No Login Required)

Open [https://rxbridge-ai-441597538998.asia-south1.run.app](https://rxbridge-ai-441597538998.asia-south1.run.app) and test all four core flows directly:

1. **Duplicate molecule trap (`Scenario A`):** Click **Scenario A: Duplicate Trap**, confirm all entries, and expand **View dose math** on the Paracetamol alert. Verify `Dolo 650 x2 + Calpol 500 x3 + Combiflam x3 = 3,775 / 4,000 mg daily ceiling` with live **OpenFDA** and **Google Search** citations.
2. **Hard HITL safety gate (`Scenario B`):** Click **Scenario B: Messy Handwriting**. Notice the smudged `Augmentin 625` (`0.62 < 0.85`) keeps **Confirm & Check Safety** locked (and returns `HTTP 409` on direct API bypass). Confirm row #2 to unlock, and verify `SOS` `Dolo 650` stays in **As Needed / Confirm Timing**.
3. **Blister strip cross-match (`Scenario C`):** Click **Scenario C: Strip Mismatch**, confirm entries, and inspect the crimson **STRENGTH MISMATCH** alert (`Glycomet 500` vs `Glycomet 1000 SR`, generic resolved to `Metformin`).
4. **Senior accessibility, voice, FHIR & purge:** Toggle **Large Text** (`>= 44px` tap targets), open **Voice Guide** and tap the Telugu/Tenglish chip `"Ee tablets kalipi vesukovacha?"`, open **Download ABDM FHIR R4**, then click **Wipe Patient Data** (`DELETE` → `200 OK`, subsequent `GET` → `404`).

## Gemini Integration & Architecture

```text
Browser (React 19 + Vite + TypeScript + Framer Motion + WebGL2)
   │  HTTPS / Multipart / WSS
   ▼
Cloud Run: rxbridge-ai (asia-south1, min=0, max=5, 1Gi, rxbridge-run-sa)
   ├── FastAPI Security Layer (magic-byte 415, size 413, rightmost-hop 20 req/min/IP, zero-PII JSON logs)
   ├── Hard HITL Gate (INV-01: HTTP 409 on <0.85 or missing frequency; server confidence clamping)
   ├── Gemini 4 Vision (gemini-helium): rotation fix, cancelled lines, weekly/taper/IU units, 0..1000 boxes
   ├── Isolated ADK Agent (google_search only) + OpenFDA + Deterministic FDC Engine (INV-03)
   ├── Safety Validator (XML delimiter isolation, blocks diagnoses/stop-directives/secret leaks)
   ├── Gemini Live Voice Proxy (gemini-live-1, v1beta, wss://, EN/TE/HI/TA/KN/ML + Text/TTS fallback)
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
  gcloud run services update-traffic rxbridge-ai --to-revisions=rxbridge-ai-00002-hbx=100 --region=asia-south1 --project=gdp-event-5oh2qd --quiet
  ```

## Safety Disclaimer

RxBridge AI organizes prescriptions and surfaces active-molecule and dispensing risks. It does not diagnose disease, prescribe therapy, or replace clinical advice. Always **Verify with Doctor or Pharmacist** before starting, changing, or stopping any medicine.

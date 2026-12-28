# RxBridge AI — Implementation Plan (`plan.md`)

> **Context:** Read `research.md` first. Build a clean, single-repo full-stack app (FastAPI + React/Vite/Tailwind) deployable as one container to Google Cloud Run.

---

## 1. Repository Structure
```text
rxbridge-ai/
├── backend/
│   ├── app/
│   │   ├── main.py              # FastAPI entry, static serving, CORS, healthcheck
│   │   ├── config.py            # Env vars (GOOGLE_API_KEY, GEMINI_MODEL, GCP_PROJECT)
│   │   ├── schemas.py           # Pydantic models (Extraction, Verification, FHIR)
│   │   ├── storage.py           # GCS + Firestore with automatic local fallback
│   │   ├── services/
│   │   │   ├── extractor.py     # Gemini 4 Vision + bbox structured extraction
│   │   │   ├── verifier.py      # Google ADK Search agent + duplicate molecule engine
│   │   │   ├── fhir.py          # ABDM-compatible FHIR MedicationRequest JSON builder
│   │   │   └── live_voice.py    # Gemini Live API WebSocket proxy + text fallback
│   │   └── routers/
│   │       ├── prescriptions.py # POST /extract, POST /confirm, GET /{id}, GET /{id}/fhir
│   │       └── voice.py         # WS /ws/voice/{id}, POST /api/chat/{id}
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── App.tsx              # 4-step stepper: Upload -> Audit -> Care Plan -> Voice
│   │   ├── types/rx.ts          # TypeScript interfaces matching schemas.py
│   │   ├── components/
│   │   │   ├── UploadPanel.tsx  # Drag/drop, camera capture, 1-click sample Rx buttons
│   │   │   ├── AuditRoom.tsx    # Interactive image + normalized bbox overlay + tap-to-confirm
│   │   │   ├── CarePlan.tsx     # Risk alert cards + Morning/Afternoon/Night pill chart + FHIR download
│   │   │   └── VoiceGuide.tsx   # Language selector (TE/HI/TA/EN), Live mic button, chat fallback
│   │   └── lib/api.ts           # Typed fetch & WebSocket helpers
│   ├── public/samples/          # 2 demo prescription images (e.g., Dolo 650 + Calpol)
│   └── package.json
├── Dockerfile                   # Multi-stage: Node build -> Python FastAPI runtime
└── .env.example
```

---

## 2. Phased Implementation Steps

### Phase 1: Backend Foundation & Schemas
1. Initialize `backend/requirements.txt`: `fastapi`, `uvicorn[standard]`, `pydantic`, `pydantic-settings`, `google-genai`, `google-adk`, `google-cloud-firestore`, `google-cloud-storage`, `python-multipart`, `websockets`.
2. Implement `schemas.py` with strict Pydantic models: `ExtractedDrug`, `ExtractionResult`, `GenericMapping`, `RiskFlag`, `CarePlanResponse`.
3. Implement `storage.py`: abstract `save_image()`, `save_session()`, `get_session()` using GCS/Firestore when `GOOGLE_CLOUD_PROJECT` is set, and local `./tmp_data` JSON/files otherwise.
4. **Verify:** `uvicorn app.main:app --reload` starts cleanly and `GET /health` returns `{"status": "ok"}`.

### Phase 2: Multimodal Extraction (`extractor.py`)
1. Implement `extract_prescription(image_bytes, mime_type) -> ExtractionResult` using `google-genai`.
2. Prompt Gemini to extract every medication line item (brand name, dosage, raw frequency like `BD`/`HS`/`SOS`, parsed `morning/afternoon/night` counts, `confidence` 0.0–1.0, and `box_2d` `[y_min, x_min, y_max, x_max]` normalized `0–1000`).
3. Add retry logic (3 attempts, exponential backoff) for `503` errors.
4. Wire `POST /api/prescriptions/extract` (accepts multipart file upload or `sample_id`).
5. **Verify:** Upload a sample prescription image via `curl`/Swagger and confirm valid JSON with non-empty `box_2d` coordinates.

### Phase 3: ADK Verification & FHIR Export (`verifier.py`, `fhir.py`)
1. Build a dedicated `google-adk` `Agent` with `tools=[google_search]` that takes the HITL-confirmed drug list and returns:
   - Brand-to-generic active molecule mappings (handling Indian brands like *Dolo 650*, *Calpol*, *Pan-D*).
   - Potential drug-drug interactions & dosage warnings with source URLs.
2. Add a deterministic Python post-processor in `verifier.py` that groups by normalized `generic_molecule` and guarantees a `HIGH` severity `DUPLICATE_MOLECULE` flag whenever two drugs share an active ingredient.
3. Implement `fhir.py` to convert the verified care plan into a valid FHIR R4 `Bundle` of `MedicationRequest` resources.
4. Wire `POST /api/prescriptions/{session_id}/confirm` (triggers verification) and `GET /api/prescriptions/{session_id}/fhir`.
5. **Verify:** Confirming `["Dolo 650", "Calpol 500"]` reliably returns a `DUPLICATE_MOLECULE` alert for Paracetamol with citations and a non-diagnostic disclaimer.

### Phase 4: Multilingual Voice & Grounded Chat (`live_voice.py`)
1. Implement `WS /ws/voice/{session_id}?lang=te|hi|ta|en` proxying PCM audio to Gemini Live API, seeded with a system instruction containing the verified `care_plan` JSON and strict non-diagnostic guardrails.
2. Implement `POST /api/chat/{session_id}` as a grounded text Q&A fallback in the selected language.
3. **Verify:** Test `/api/chat/{session_id}` with `"Can I take both tablets together?"` in Telugu/Hindi/English and confirm it references the flagged risk.

### Phase 5: Frontend UI & Interactive Audit Room (`frontend/`)
1. Scaffold Vite + React + TypeScript + Tailwind CSS.
2. **`UploadPanel.tsx`:** Drag-and-drop/camera upload + 1-click **"Try Sample (Dolo 650 + Calpol)"** button.
3. **`AuditRoom.tsx`:**
   - Render the uploaded image with positioned bounding-box overlays (`top/left/width/height` from `box_2d / 10`).
   - Color-code boxes: Teal (`confidence >= 0.85`), Amber (`< 0.85`, pulsing highlight).
   - Clicking a box focuses its editable row; user can edit text and click **"Confirm & Check Safety"**.
4. **`CarePlan.tsx`:**
   - Prominent Risk Alert banner (severity badge, molecule breakdown, citations, *"Confirm with doctor/pharmacist"* notice).
   - Visual **Morning / Afternoon / Night** pill schedule cards.
   - **"Export ABDM FHIR JSON"** button.
5. **`VoiceGuide.tsx`:** Language pills (`English`, `తెలుగు`, `हिन्दी`, `தமிழ்`), Hold/Toggle Mic button for Live API audio, plus quick-ask chips & text input fallback.
6. **Verify:** Full end-to-end flow in browser from sample upload -> bounding-box click -> risk alert -> voice/chat Q&A.

### Phase 6: Containerization & Cloud Run Deployment
1. Write multi-stage `Dockerfile`:
   - Stage 1 (`node:20-slim`): `npm ci && npm run build` -> `/app/frontend/dist`.
   - Stage 2 (`python:3.12-slim`): install `requirements.txt`, copy `backend/` and `/app/frontend/dist`, run `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080}`.
2. Add `.env.example` documenting `GOOGLE_API_KEY`, `GEMINI_MODEL`, `GOOGLE_CLOUD_PROJECT`, `GCS_BUCKET`.
3. **Verify:** `docker build -t rxbridge-ai . && docker run -p 8080:8080 -e GOOGLE_API_KEY=... rxbridge-ai` serves the full app at `http://localhost:8080`, ready for `gcloud run deploy rxbridge-ai --source .`.
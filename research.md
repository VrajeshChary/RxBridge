# RxBridge AI — Technical Research (`research.md`)

## 1. Objective & Scope
Build **RxBridge AI**, a full-stack web MVP deployed on **Google Cloud Run** that converts photos of handwritten prescriptions, discharge PDFs, and medicine strips into:
1. **Extracted structured regimens** with spatial bounding-box citations (`[y_min, x_min, y_max, x_max]`, normalized `0–1000`).
2. **Human-in-the-Loop (HITL) Audit UI** flagging any extraction with confidence `< 0.85` for 1-tap caregiver confirmation.
3. **Verified safety report** (brand-to-generic molecule mapping, duplicate active-ingredient detection like *Dolo 650 + Calpol = 2× Paracetamol*, and drug-drug interaction alerts grounded in OpenFDA/NLEM).
4. **Visual Morning/Afternoon/Night pill chart**, **ABDM-ready FHIR JSON export**, and a **multilingual voice assistant** (Telugu, Hindi, Tamil, English).

> **Hard Safety Constraint:** Strictly non-diagnostic co-pilot. Every flagged risk must cite its clinical source and instruct the user to confirm with a doctor or pharmacist.

---

## 2. Verified Tech Stack & SDK Findings

### A. Multimodal Extraction (`google-genai`)
- **Package:** `google-genai` (Python).
- **Model:** Gemini 4 / `gemini-flash-latest` (configurable via `GEMINI_MODEL` env var).
- **Structured Output:** Pass a Pydantic schema via `GenerateContentConfig(response_mime_type="application/json", response_schema=ExtractionResult)`.
- **Bounding Box Convention:** Gemini returns `box_2d` as `[y_min, x_min, y_max, x_max]` normalized `0–1000` (top-left origin). Frontend converts to CSS percentages:
  - `top = y_min / 10`%, `left = x_min / 10`%, `height = (y_max - y_min) / 10`%, `width = (x_max - x_min) / 10`%.
- **Resilience:** Wrap API calls with exponential backoff for transient `503 UNAVAILABLE` responses.

### B. Verification & Grounding (`google-adk`)
- **Package:** `google-adk` (Python).
- **Search Grounding Tool:** `from google.adk.tools import google_search`.
- **Key ADK Gotcha:** `google_search` has a single-tool-per-agent constraint on older models; the cleanest, most reliable pattern is a **dedicated `search_verifier_agent`** (using `tools=[google_search]`) invoked by the orchestrator/FastAPI pipeline, plus a deterministic Python check for exact duplicate generic molecules.
- **Compliance:** When returning Search-grounded responses, preserve and render any Google Search `renderedContent` / source citations in the UI.
- **OpenFDA Fallback:** Optional lightweight `GET https://api.fda.gov/drug/label.json?search=...` helper for US/international generic lookup, with Google Search grounding handling Indian brand names (e.g., *Dolo 650*, *Calpol*, *Augmentin 625*, *Pan-D*).

### C. Multilingual Voice Assistant (`Gemini Live API`)
- **Transport:** Bidirectional WebSocket.
- **Architecture Choice for 1-Day Sprint:** FastAPI WebSocket proxy (`/ws/voice/{session_id}`) that injects the verified `care_plan` JSON into the Live API system instruction, streams 16kHz PCM mic audio from the browser (`AudioWorklet`), and streams 24kHz PCM audio back to the browser.
- **Fallback (Demo Safety Net):** If mic permissions or Live API audio fail during a live demo, include a text-to-speech / grounded text Q&A fallback endpoint (`/api/chat`) using the same verified care plan context.

### D. Storage, State & Deployment (Google Cloud)
- **Single-Container Cloud Run:** Multi-stage `Dockerfile` builds the Vite + React frontend (`dist/`) and serves it directly from FastAPI (`StaticFiles`), exposing API + WebSocket on a single `$PORT` (`8080`). Eliminates CORS issues and halves deployment time.
- **Persistence:**
  - **Cloud Storage (GCS):** Uploaded prescription/strip images.
  - **Cloud Firestore:** `sessions/{session_id}` documents storing raw extraction, HITL-confirmed regimen, risk flags, and audit timestamps.
  - **Local Dev Mode:** If `GOOGLE_CLOUD_PROJECT` is unset, automatically fall back to local `./tmp_uploads` + in-memory/SQLite store so the app runs offline/locally with only `GOOGLE_API_KEY`.

---

## 3. Core Data Contracts (Shared Between Backend & Frontend)

```json
{
  "session_id": "uuid",
  "image_url": "/uploads/rx_123.jpg",
  "extracted_drugs": [
    {
      "id": "drug_1",
      "brand_name": "Dolo 650",
      "dosage": "650mg",
      "frequency_raw": "BD",
      "schedule": { "morning": 1, "afternoon": 0, "night": 1 },
      "box_2d": [210, 140, 265, 680],
      "confidence": 0.92,
      "verified_by_human": true
    }
  ],
  "verification": {
    "generic_mappings": [
      { "drug_id": "drug_1", "generic_molecule": "Paracetamol", "strength_mg": 650 }
    ],
    "risk_flags": [
      {
        "severity": "HIGH",
        "type": "DUPLICATE_MOLECULE",
        "title": "Duplicate Paracetamol Detected",
        "details": "Dolo 650 and Calpol both contain Paracetamol (1,300mg combined per dose).",
        "citations": ["https://..."],
        "action_required": "Confirm with your doctor or pharmacist before taking both."
      }
    ]
  }
}
```

---

## 4. Risks & Mitigations
| Risk | Mitigation |
| :--- | :--- |
| Handwriting OCR hallucination | Mandatory HITL gate for `confidence < 0.85` + bounding-box crop highlight. |
| ADK `google_search` tool conflict | Isolate `google_search` in its own ADK `Agent` with no other tools attached. |
| Browser WebAudio/Live API flakiness | Provide a toggleable text chat + browser SpeechSynthesis fallback on the same panel. |
| Slow demo upload | Bundle 2 pre-loaded sample prescriptions (including a *Dolo 650 + Calpol* duplicate case) for 1-click demo testing. |
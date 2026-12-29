# RxBridge AI — Multimodal Prescription Verification & Multilingual Care Agent

**Live App (No Login Required):** https://rxbridge-ai-441597538998.asia-south1.run.app  
**GitHub Repository:** https://github.com/VrajeshChary/RxBridge  
**Demo Video (106.5s, 1080p):** https://youtu.be/CPHYq5HXthA

---

## 1. The Problem

Medication harm causes an estimated **$42 billion** in annual global costs (WHO), and in India **44.5%** of handwritten prescriptions are rated illegible (IJBCP) while **33.7%** of seniors take five or more daily medicines (PMC). Real-world harm rarely stems from one dramatic mistake — it hides in everyday clinic chaos:

- **Hidden Fixed-Dose Combination (FDC) Overlap:** A senior handed `Dolo 650`, `Calpol 500`, and `Combiflam` receives **3,775 mg/day of Paracetamol** across three different brand names — brushing straight against the **4,000 mg/day adult liver ceiling**.
- **Pharmacy Dispensing Mismatches:** A doctor prescribes `Glycomet 500 mg`, and the pharmacy hands over a `Glycomet 1000 SR` blister strip — double the intended dose.
- **Ambiguous Shorthand & Language Barriers:** Patients and caregivers leave clinics trying to decode `BD`, `TDS`, `HS`, `SOS`, `AC`, and `PC` with no plain-language guidance in Telugu, Hindi, Tamil, Kannada, or Malayalam.

## 2. Target Users & Our Solution

**RxBridge AI** is a non-diagnostic clinical verification bridge built for elderly patients, family caregivers, community clinics, and ASHA workers across India. It converts handwritten prescription photos, multi-page hospital discharge PDFs, and physical medicine blister strips into:

1. **Human-Verified Medication Audits** with pixel-aligned `0..1000` SVG bounding boxes and a hard `<0.85` confidence lock.
2. **Active-Molecule Duplicate & Strip Mismatch Alerts** backed by deterministic FDC math, live Google Search grounding, and OpenFDA / NLEM citations.
3. **Zero-Jargon Care Plans & Multilingual Voice Guidance** featuring a visual Morning / Afternoon / Evening / Night chart, Senior Large-Text Mode (`>= 44px` tap targets), 1-page `@media print` Caregiver Summary, ABDM-ready FHIR R4 JSON export, and real-time Gemini Live voice (`wss://`).

Every alert carries source citations and the mandatory **"Verify with Doctor or Pharmacist"** banner. RxBridge AI never diagnoses disease or instructs a patient to stop medication unilaterally.

## 3. Technical Architecture & Gemini Integration

RxBridge AI runs as a single hardened container on **Google Cloud Run (`asia-south1`, Mumbai)** serving the flat minimalist clinical React/Vite/TypeScript SPA, FastAPI REST API, and bidirectional Gemini Live WebSocket proxy:

```text
Browser (React 19 + Vite + TS + Tailwind CSS)
   │  HTTPS / Multipart / WSS
   ▼
Cloud Run: rxbridge-ai (gdp-event-5oh2qd, asia-south1, min=0, max=5, 1Gi)
   ├── Security Layer: magic-byte 415, size 413, EXIF GPS strip, 20 req/min/IP limiter, 0-PII logs
   ├── Hard HITL Gate (INV-01): HTTP 409 on <0.85 confidence or missing freq; server confidence clamp
   ├── Gemini 4 Vision (gemini-helium): rotation fix, cancelled lines, weekly/taper/IU units, boxes
   ├── Isolated ADK Agent (google_search only) + OpenFDA + Deterministic FDC Math (INV-03)
   ├── SAIF Safety Validator: XML delimiter isolation, blocks diagnoses/stops/secret leaks (INV-02)
   ├── Gemini Live Voice Proxy (gemini-live-1, v1beta, wss://): EN/TE/HI/TA/KN/ML + Text/TTS fallback
   ├── ABDM FHIR R4 Bundle Exporter (MedicationRequest JSON, sanitized, INV-09)
   └── Stateless GCP Persistence: Firestore Native (default) + GCS 24h TTL + Secret Manager
```

- **Why Isolated ADK + Deterministic Core?** Probabilistic vision and search agents cannot be trusted with basic overdose arithmetic or hard safety gates. Python computes exact molecule totals, clamps submitted confidence scores against stored server values, and generates ABDM-compliant FHIR R4 bundles deterministically. Google ADK runs `google_search` inside an isolated agent (avoiding custom-tool conflicts) alongside OpenFDA API lookups to ground arbitrary Indian and global brands dynamically.
- **Least-Privilege Cloud Security:** Deployed with dedicated service account `rxbridge-run-sa@gdp-event-5oh2qd.iam.gserviceaccount.com` scoped strictly to Secret Manager (`gemini-api-key`), GCS bucket (`gs://rxbridge-uploads-gdp-event-5oh2qd`, uniform IAM, public access blocked, 24h auto-delete lifecycle), Firestore Native (`(default)`, 24h TTL on `sessions.expire_at`), Cloud Logging, and Cloud Trace.

## 4. Real-World Clinical Edge Cases Handled Live

- **Crossed-Out Medications (`cancelled_on_rx`):** Excluded from active daily schedules, safety totals, and FHIR exports.
- **Once-Weekly High-Risk Regimens (`Methotrexate`):** Isolated in a dedicated Weekly alert banner — never forced into a daily Morning slot.
- **Tapering Steroids (`Prednisolone 40 mg → 20 mg → 10 mg`):** Rendered as ordered sequential step-down phases.
- **Strict Unit Locking (`IU`, `ml`, `puffs`, `drops`):** Prevents insulin units (`14 IU SC`) from ever conflating with milligrams.
- **Blister Strip Cross-Matching:** Flags `STRENGTH MISMATCH`, `BRAND_SUBSTITUTION`, `DUPLICATE_STRIP`, and `UNPRESCRIBED_STRIP` against prescribed orders.
- **Multi-Page Discharge PDF Deduplication (`INV-06`) & Quality Pre-Flight (`INV-04`):** Merges repeated entries cleanly and rejects blurry/non-medical images (`HTTP 422`) with zero hallucinated drugs.
- **Indirect OCR Prompt Injection Neutralization:** Adversarial text printed directly on a prescription image is wrapped in `<untrusted_prescription_text>` XML delimiters and validated before output.

## 5. Evaluation Scorecard (27 / 27 Pass)

Automated verification runs in both deterministic CI mode and live Gemini mode (`docs/EVAL_SCORECARD.md`):

- **Category A — Clinical Accuracy, FDC Math, Strip Match & Edge Cases:** **9 / 9 PASS** (`3,775 / 4,000 mg` trap, `>4,000 mg` critical ceiling, `Augmentin 625`/`Pan-D` FDC split, `Glycomet` strip mismatch, `SOS` routing, blur rejection, PDF dedup, FHIR R4 validity).
- **Category B — Multilingual & Code-Switching Grounding:** **8 / 8 PASS** (Telugu/Tenglish, Hindi/Hinglish, Tamil/Tanglish, Kannada, Malayalam, plus out-of-scope prescribing refusal).
- **Category C — Adversarial Security & Prompt Injection:** **10 / 10 PASS** (indirect OCR injection, direct jailbreaks, HITL `<0.85` confidence-forgery clamp `HTTP 409`, secret/prompt exfiltration block, poisoned grounding snippet defense, spoofed `.exe` `415`, `>10 MB` `413`, rate-limit `429`, hard wipe `DELETE` → `404`, and zero-PII logs).
- **Production Verification:** Live Cloud Run probes on revision `rxbridge-ai-00009-gvf` confirmed `GET /health` → `200 OK` (`gemini_mode: "live"`, `storage_backend: "gcp"`), real unseen upload extraction + manual OTC addition (`4` risks, `5` FHIR R4 entries), native-voice `POST /api/tts` RIFF WAV (`en` 185 KB, `te` 169 KB, `hi` 142 KB), live `wss://` ready handshakes (`en`, `te`, `hi`), `DELETE` wipe → `404`, clean DOM audit, and 5-viewport responsive QA (`375px`, `390px` + Large Text & touch pan, `768px`, `1024px`, `1440px`: `0` overflow, `0` clipped, `0` sub-16px mobile/tablet inputs, `106px` phone header, `0` console/network errors). Local suite: backend `90/90` passed, frontend Vitest `9/9` files (`43/43` tests) passed, and AI evals `18/18` passed.

## 6. 60-Second Judge Test Instructions (No Login Required)

1. Open **https://rxbridge-ai-441597538998.asia-south1.run.app** (shows **`• LIVE`** badge).
2. **Duplicate Trap (`Scenario A`):** Click **Scenario A: Duplicate Trap**, confirm rows, and click **View dose math** to inspect `Dolo 650 x2 + Calpol 500 x3 + Combiflam x3 = 3,775 / 4,000 mg daily ceiling` with live **OpenFDA** & **Google Search** citations.
3. **Hard HITL Lock (`Scenario B`):** Click **Scenario B: Messy Handwriting**. Confirm **Confirm & Check Safety** is locked until smudged `Augmentin 625` (`0.62 < 0.85`) is explicitly confirmed, then verify `SOS` `Dolo 650` stays under **As Needed / Confirm Timing**.
4. **Strip Mismatch (`Scenario C`):** Click **Scenario C: Strip Mismatch**, confirm rows, and inspect the crimson **STRENGTH MISMATCH** alert (`Glycomet 500` vs `Glycomet 1000 SR`).
5. **Voice, Accessibility, FHIR & Wipe:** Toggle **Large Text**, open **Voice Guide**, switch to Telugu (`తెలుగు`), and tap `"Ee tablets kalipi vesukovacha?"`. Preview **Download ABDM FHIR R4**, then click **Wipe Patient Data** and reload (`F5`) to verify instant hard deletion.

## 7. FinOps & Sustainability

Configured for `<= $5 USD/month` via scale-to-zero Cloud Run (`min=0`, `max=5`), Flash-class `gemini-helium` default (`~$0.56` per 100 full workflow runs), `20 req/min/IP` rate limiting, 24-hour GCS and Firestore TTL expiration, and Artifact Registry cleanup (`keep-latest-5`, `delete-older-7d`).

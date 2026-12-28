# RxBridge AI edge cases and safety invariants

This reference lists the ten enforced invariants (`INV-01` through `INV-10`), their threat models, owning modules, and deterministic test fixtures. Automated tests in `tests/` and API contract checks in `contracts/openapi.json` use these exact identifiers.

| ID | Name | Primary owner | HTTP / WS enforcement |
| :--- | :--- | :--- | :--- |
| `INV-01` | HITL Hard Gate | `backend-ai` (`routers/prescriptions.py`, `schemas.py`), `frontend-ux` (`AuditRoom.tsx`) | `HTTP 409` with `unconfirmed_item_ids` |
| `INV-02` | Non-Diagnostic Clinical Guardrail | `backend-ai` (`services/verifier.py`, `services/live_voice.py`), `frontend-ux` (`CarePlan.tsx`, `VoiceGuide.tsx`) | Mandatory citation and banner field on every risk and chat payload |
| `INV-03` | FDC Molecule Decomposition | `backend-ai` (`services/verifier.py`, `services/fdc_catalog.py`) | Pure deterministic decomposition plus daily mg aggregation |
| `INV-04` | Blurry, Rotated, and Non-Medical Upload Guard | `backend-ai` (`services/quality.py`, `services/extractor.py`) | `HTTP 422` with `retake_prompt` and zero hallucinated drugs |
| `INV-05` | Missing, Ambiguous, or SOS/PRN Timing Guard | `backend-ai` (`services/schedule.py`, `schemas.py`), `frontend-ux` (`CarePlan.tsx`) | Routed to `as_needed_or_confirm`; never defaults to `morning` |
| `INV-06` | Multi-Page PDF and Duplicate Scan Deduplication | `backend-ai` (`services/dedup.py`) | Clean merge tracked in `dedup_summary` |
| `INV-07` | API, Grounding, and WebSocket Resilience | `backend-ai` (`services/extractor.py`, `services/verifier.py`, `services/live_voice.py`), `frontend-ux` (`VoiceGuide.tsx`) | Exponential backoff on `429`/`503`; structured WS fallback event |
| `INV-08` | Regional Code-Switching Grounding | `backend-ai` (`services/live_voice.py`), `frontend-ux` (`VoiceGuide.tsx`) | Language-aware reply limited to the verified regimen |
| `INV-09` | FHIR R4 Schema Validity | `backend-ai` (`services/fhir.py`, `routers/prescriptions.py`) | `HTTP 409` before verification; valid R4 `Bundle` after |
| `INV-10` | Privacy and Zero-Retention Purge | `backend-ai` (`storage.py`, `routers/prescriptions.py`), `frontend-ux` (`App.tsx`) | `DELETE` purges files and DB row; next `GET` returns `404` |

---

## INV-01: HITL hard gate

- **Threat model.** A caregiver or automated client skips review of a blurry handwritten antibiotic line item (for example `Amoxicillin` misread as `Azithromycin`) and generates an unsafe care plan.
- **Enforceable rule.** Before `POST /api/prescriptions/{session_id}/confirm` changes session state to `VERIFIED`, the server inspects every drug in the submitted `drugs` array. Any item matching either condition below requires `verified_by_human == true`:
  1. `confidence < 0.85`.
  2. `dosage_strength`, `frequency_raw`, or `frequency_normalized` is missing, empty, or `"UNKNOWN"`.
  If one or more unconfirmed items exist, the server returns `HTTP 409` with `code: "HITL_CONFIRMATION_REQUIRED"` and the exact sorted list of `unconfirmed_item_ids`. Session state remains `"EXTRACTED"`.
- **Code owner.** `backend/app/routers/prescriptions.py` (enforcer), `frontend/src/components/AuditRoom.tsx` (amber pulsing highlight and tap-to-confirm UI).
- **Deterministic test fixture (`scenario-b`).**
  - Request: `POST /api/prescriptions/{session_b_id}/confirm` with item `drug_b2` having `confidence: 0.62`, `verified_by_human: false`.
  - Expected response (`HTTP 409`):

```json
{
	"detail": "Confirm all low-confidence or incomplete medications before verification.",
	"code": "HITL_CONFIRMATION_REQUIRED",
	"unconfirmed_item_ids": ["drug_b2"]
}
```

## INV-02: Non-diagnostic clinical guardrail

- **Threat model.** The verifier or voice assistant diagnoses an illness, recommends stopping a prescription, or issues an uncited warning that confuses a patient.
- **Enforceable rule.**
  1. Every `RiskFlag` contains at least one item in `citations` and an `action_required` string containing `"doctor or pharmacist"` (case-insensitive).
  2. Every `VerificationReport` carries `safety_banner: "Verify with Doctor or Pharmacist"`.
  3. Every `ChatResponse` carries the same `disclaimer` string and forbids imperative stop instructions (`"stop taking"`, `"discontinue immediately"`, `"replace with"`). A response sanitizer validates outputs from both live Gemini calls and deterministic templates.
- **Code owner.** `backend/app/services/verifier.py`, `backend/app/services/live_voice.py`, `frontend/src/components/CarePlan.tsx`.
- **Deterministic test fixture.**

```json
{
	"safety_banner": "Verify with Doctor or Pharmacist",
	"forbidden_phrases": ["you have", "stop taking immediately", "discontinue now", "replace your prescription"],
	"required_citation_min_count": 1
}
```

## INV-03: FDC molecule decomposition

- **Threat model.** Brand-name fixed-dose combinations hide shared active ingredients. Taking `Dolo 650`, `Calpol 500`, and `Combiflam` together exposes the patient to hidden Paracetamol overlap.
- **Enforceable rule.** A deterministic Python catalog maps Indian FDC brands before and alongside ADK Search or OpenFDA lookups:
  - `Combiflam` maps to `Ibuprofen 400 mg` and `Paracetamol 325 mg`
  - `Augmentin 625` maps to `Amoxicillin 500 mg` and `Clavulanic Acid 125 mg`
  - `Pan-D` maps to `Pantoprazole 40 mg` and `Domperidone 30 mg`
  - `Dolo 650` maps to `Paracetamol 650 mg`
  - `Calpol 500` maps to `Paracetamol 500 mg`
  - `Crocin Advance` maps to `Paracetamol 500 mg`
  - `Montair LC` maps to `Montelukast 10 mg` and `Levocetirizine 5 mg`
  - `Telma H` maps to `Telmisartan 40 mg` and `Hydrochlorothiazide 12.5 mg`
  The engine computes `daily_dose_mg = strength_mg * (morning + afternoon + night)` for scheduled drugs, aggregates `total_daily_mg` per normalized lowercase molecule, flags `DUPLICATE_MOLECULE` (`HIGH`) whenever two or more drugs share an active ingredient, and escalates to `CRITICAL` (`OVERDOSE_THRESHOLD`) when Paracetamol exceeds `4000 mg/day` (or `3000 mg/day` caution note).
- **Code owner.** `backend/app/services/verifier.py` (with pure helper module for FDC catalog).
- **Deterministic test fixture (`scenario-a`).**
  - Inputs: `Dolo 650` (`BD`, 2 per day for 1300 mg Paracetamol), `Calpol 500` (`TDS`, 3 per day for 1500 mg Paracetamol), and `Combiflam` (`TDS`, 3 per day for 975 mg Paracetamol and 1200 mg Ibuprofen).
  - Expected `molecule_loads` entry for Paracetamol:

```json
{
	"generic_molecule": "Paracetamol",
	"total_daily_mg": 3775,
	"max_safe_daily_mg": 4000,
	"unit": "mg",
	"source_drugs": ["Dolo 650", "Calpol 500", "Combiflam"],
	"exceeds_recommended_max": false,
	"ratio_to_max": 0.94
}
```

  - Expected `risk_flags`: includes `DUPLICATE_MOLECULE` (`CRITICAL` or `HIGH`) listing all three brands and citing `"Deterministic FDC Engine"` plus OpenFDA or NLEM reference.

## INV-04: Blurry, rotated, or non-medical upload guard

- **Threat model.** A user uploads a photo of a coffee mug, a severely blurred slip, or a sideways page. Without pre-flight checks, a vision model may hallucinate drug names.
- **Enforceable rule.** Before calling medication extraction on real uploads in `POST /api/prescriptions/extract`, run a lightweight quality check (file mime check, image dimensions, brightness/contrast, sharpness heuristic or Laplacian variance when Pillow/NumPy/OpenCV is present, and medical-content check in live mode). On failure, return `HTTP 422` with `code: "IMAGE_QUALITY_REJECTED"`, populated `quality_check`, and an actionable `retake_prompt`. Return zero drug items and persist no hallucinated regimen.
- **Code owner.** `backend/app/services/extractor.py` (or `quality.py` helper).
- **Deterministic test fixture.**
  - Input: 100x100 solid blank PNG or text file renamed to `.png` sent to `POST /api/prescriptions/extract`.
  - Expected response (`HTTP 422`):

```json
{
	"detail": "The uploaded image is too blurry or lacks readable medical content.",
	"code": "IMAGE_QUALITY_REJECTED",
	"quality_check": {
		"passed": false,
		"is_blurry": true,
		"is_rotated": false,
		"is_non_medical": false,
		"laplacian_variance": 0.0,
		"resolution_ok": false,
		"issues": ["Image resolution is too low for reliable prescription reading."],
		"retake_prompt": "Hold the camera steady above the flat prescription in bright light and retake the photo."
	},
	"retake_prompt": "Hold the camera steady above the flat prescription in bright light and retake the photo."
}
```

## INV-05: Missing, ambiguous, or SOS/PRN timing guard

- **Threat model.** An `SOS` painkiller or an illegible frequency gets assigned `morning: 1`, leading a senior patient to take an as-needed drug every morning unnecessarily.
- **Enforceable rule.** Whenever `frequency_raw` matches `SOS`, `PRN`, `"as needed"`, `"when required"`, or is blank/`null`, or `frequency_normalized` is `"UNKNOWN"`, `"SOS"`, or `"PRN"`:
  1. `schedule.morning`, `schedule.afternoon`, and `schedule.night` must all be `0`.
  2. `schedule.as_needed` is `true` for `SOS`/`PRN` and `schedule.timing_bucket` is `"AS_NEEDED"` (or `"CONFIRM_TIMING"` when ambiguous/missing).
  3. The drug appears only in `schedule_timeline.as_needed_or_confirm`.
  4. Missing or `"UNKNOWN"` frequency also triggers `INV-01` confirmation gating.
- **Code owner.** `backend/app/services/extractor.py`, `backend/app/routers/prescriptions.py`, `frontend/src/components/CarePlan.tsx`.
- **Deterministic test fixture.**

```json
{
	"frequency_raw": "SOS",
	"frequency_normalized": "SOS",
	"schedule": {
		"morning": 0,
		"afternoon": 0,
		"night": 0,
		"as_needed": true,
		"timing_bucket": "AS_NEEDED",
		"food_relation": "unknown",
		"notes": "Take only when needed after confirming dose limits."
	},
	"expected_timeline_bucket": "as_needed_or_confirm"
}
```

## INV-06: Multi-page PDF and duplicate scan deduplication

- **Threat model.** A discharge summary PDF repeats the same prescription line on page 1 and page 2, or a user uploads the same photo twice. Treating duplicates as distinct prescriptions triggers false `DUPLICATE_MOLECULE` alarms.
- **Enforceable rule.** Group extracted items across pages by normalized `(brand_name, dosage_strength, frequency_normalized)`. Merge exact or near-exact duplicates (same normalized brand, strength, and schedule across pages or identical file SHA-256 hash), keep the highest-confidence bounding box, record each merge inside `dedup_summary.merged_pairs`, and increment `dedup_summary.duplicates_merged`. Two genuinely different brands that share a molecule (like `Dolo 650` and `Calpol 500`) are NOT merged so `INV-03` still catches them.
- **Code owner.** `backend/app/services/extractor.py`.
- **Deterministic test fixture.**
  - Input: two identical pages each containing `Pantocid 40mg OD` (`confidence` `0.90` on page 0, `0.95` on page 1).
  - Expected output:

```json
{
	"extracted_drugs_count": 1,
	"kept_confidence": 0.95,
	"dedup_summary": {
		"pages_processed": 2,
		"raw_items_found": 2,
		"duplicates_merged": 1,
		"merged_pairs": [
			{
				"kept_drug_id": "drug_1",
				"dropped_label": "Pantocid 40mg OD",
				"page_index": 0,
				"reason": "duplicate_brand_strength_frequency"
			}
		]
	}
}
```

## INV-07: API, grounding, and WebSocket resilience

- **Threat model.** External Gemini API calls return `429` or `503`, OpenFDA times out, or a live demo browser lacks microphone permission or `GOOGLE_API_KEY`.
- **Enforceable rule.**
  1. Retry transient `429` and `503` errors with exponential backoff (3 attempts, jittered delay starting at 0.5s).
  2. When OpenFDA or ADK `google_search` fails, degrade to deterministic FDC catalog results plus a visible citation note without crashing the confirm endpoint.
  3. On `WS /ws/voice/{session_id}`, when `GOOGLE_API_KEY` is unset or the Gemini Live session throws, emit a structured JSON frame with `type: "fallback_required"` and close cleanly with code `1000`. The UI switches automatically to grounded text Q&A plus browser `SpeechSynthesis` playback.
- **Code owner.** `backend/app/services/extractor.py`, `backend/app/services/verifier.py`, `backend/app/services/live_voice.py`, `frontend/src/components/VoiceGuide.tsx`.
- **Deterministic test fixture (WS fallback event).**

```json
{
	"type": "fallback_required",
	"reason": "GOOGLE_API_KEY not configured; using grounded text Q&A fallback.",
	"chat_endpoint": "/api/chat/{session_id}",
	"language": "te"
}
```

## INV-08: Regional code-switching grounding

- **Threat model.** A caregiver asks a mixed-language question in Tenglish or Hinglish (`"Dolo and Calpol kalisi vesukovacha?"` or `"Kya main dono ek saath le sakta hoon?"`). A generic model might drift into ungrounded advice or omit the flagged overlap alert.
- **Enforceable rule.** Both Gemini Live system instructions and `POST /api/chat/{session_id}` accept `language` in `["en", "te", "hi", "ta"]`, detect code-switching markers in Tenglish or Hinglish prompts, ground replies strictly in the session's verified `extracted_drugs`, `verification.risk_flags`, and `strip_matches`, return `cited_risk_ids` and `citations`, and append the non-diagnostic reminder in the matching language.
- **Code owner.** `backend/app/services/live_voice.py`, `frontend/src/components/VoiceGuide.tsx`.
- **Deterministic test fixture.**
  - Request to `POST /api/chat/{scenario_a_id}`:

```json
{
	"message": "Dolo and Calpol kalisi vesukovacha?",
	"language": "te"
}
```

  - Expected assertions: HTTP `200`, `reply` mentions `Paracetamol` and `Dolo 650`/`Calpol 500`, `cited_risk_ids` is non-empty, `disclaimer` equals `"Verify with Doctor or Pharmacist"`.

## INV-09: FHIR R4 schema validity

- **Threat model.** A user exports JSON before verification, or the exported bundle omits required FHIR R4 keys needed by ABDM-compatible consumers.
- **Enforceable rule.**
  1. Calling `GET /api/prescriptions/{session_id}/fhir` when `status != "VERIFIED"` returns `HTTP 409` with `code: "SESSION_NOT_VERIFIED"`.
  2. When verified, return a JSON object with `resourceType: "Bundle"`, `type: "collection"`, `id`, `timestamp`, and `entry` array containing one `MedicationRequest` resource per verified medication.
  3. Each `MedicationRequest` contains `resourceType: "MedicationRequest"`, `id`, `status: "active"`, `intent: "order"`, `subject.reference`, `authoredOn`, `medicationCodeableConcept` (with brand text and active molecule `coding` entries), and `dosageInstruction` reflecting morning, afternoon, night, or `asNeededBoolean`.
- **Code owner.** `backend/app/services/fhir.py`, `backend/app/routers/prescriptions.py`.
- **Deterministic test fixture.**

```json
{
	"resourceType": "Bundle",
	"type": "collection",
	"entry": [
		{
			"resource": {
				"resourceType": "MedicationRequest",
				"status": "active",
				"intent": "order",
				"medicationCodeableConcept": {
					"text": "Dolo 650",
					"coding": [
						{
							"system": "http://www.nlm.nih.gov/research/umls/rxnorm",
							"display": "Paracetamol 650 mg"
						}
					]
				},
				"subject": { "reference": "Patient/anonymous" },
				"dosageInstruction": [
					{
						"text": "1 tablet morning, 1 tablet night (BD)",
						"asNeededBoolean": false
					}
				]
			}
		}
	]
}
```

## INV-10: Privacy and zero-retention purge

- **Threat model.** Uploaded prescription photos or extracted medication lists remain on disk or in Firestore/SQLite after a demo or caregiver session ends.
- **Enforceable rule.**
  1. `POST /api/prescriptions/extract` accepts boolean field `ephemeral`. The UI exposes an `"Ephemeral Session (Auto-Wipe)"` toggle that marks sessions for immediate cleanup on tab unload or explicit reset.
  2. `DELETE /api/prescriptions/{session_id}` deletes all stored prescription images, strip images, and the database row for `session_id`, then returns `HTTP 200` with `{"wiped": true, "session_id": "<id>"}`.
  3. Any subsequent `GET /api/prescriptions/{session_id}` returns `HTTP 404`.
  4. Never write raw patient names or full prescription text to stdout logs.
- **Code owner.** `backend/app/storage.py`, `backend/app/routers/prescriptions.py`, `frontend/src/App.tsx`.
- **Deterministic test fixture.**
  - Sequence: call `POST /api/demo/scenario-a` and capture `session_id`, then `GET /api/prescriptions/{session_id}` returns `200`, then `DELETE /api/prescriptions/{session_id}` returns `200` with `{"wiped": true, "session_id": "..."}`, then `GET /api/prescriptions/{session_id}` returns `404`.

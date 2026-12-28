# RxBridge AI product requirements document

RxBridge AI turns photos of handwritten prescriptions, discharge summary PDFs, and physical medicine blister strips into a human-verified medication plan, safety alert report, ABDM-ready FHIR R4 bundle, and multilingual voice guide. The system runs as a non-diagnostic safety assistant. Every risk alert cites its clinical source and instructs the user to verify with a doctor or pharmacist.

## Problem metrics

The following peer-reviewed and public-health baselines define the clinical gap that RxBridge AI addresses:

| Metric | Value | Source |
| :--- | :--- | :--- |
| Illegible handwritten prescriptions | 44.5% | IJBCP audit |
| Seniors taking five or more daily drugs | 33.7% | PMC polypharmacy study |
| Hospital readmission increase linked to medication discrepancies | 18 to 20% | IJPRD |
| Annual global cost of medication errors | $42 billion | World Health Organization (WHO) |
| Target photo-to-verified-plan latency (live mode) | Under 15 seconds | Sprint product target |
| Grounded citation coverage on risk flags | 100% | Clinical safety policy |

## Target users

- **Seniors and home patients.** People managing daily polypharmacy who need large text, simple Morning, Afternoon, and Night schedules, and regional spoken explanations.
- **Family caregivers.** Relatives auditing handwritten discharge sheets or brand-substituted pharmacy strips before giving a dose.
- **Community health workers and ASHA clinics.** Frontline staff verifying multiple prescriptions and recording ABDM-compatible structured medication records.
- **Sprint evaluators and judges.** Reviewers testing every workflow locally in offline Judge Demo Mode or in live Cloud Run mode.

## Measurable USP matrix and six product pillars

| USP | Pillar | Concrete capability | Acceptance metric |
| :--- | :--- | :--- | :--- |
| USP-1: Spatial proof | Grounded multimodal extraction | Every extracted drug and blister strip item carries `box_2d` coordinates `[ymin, xmin, ymax, xmax]` normalized to `0..1000` and a confidence score `0.0..1.0`. | 100% of extracted items link to a clickable bounding box aligned with the source image. |
| USP-2: Hard human gate | Clinical safety and HITL control | Server rejects verification with `HTTP 409` whenever any item has `confidence < 0.85` or missing dosage or frequency and `verified_by_human` is `false`. | Zero unconfirmed low-confidence items reach `VERIFIED` state (`INV-01`). |
| USP-3: Hidden-dose detection | FDC molecule decomposition and strip cross-check | Decomposes fixed-dose combination brands (for example `Combiflam`, `Augmentin 625`, `Pan-D`) into active molecules, aggregates total daily milligram load, and compares Rx drugs against physical blister strips. | `scenario-a` catches duplicate Paracetamol load across three brands. `scenario-c` catches `Metformin 500mg` Rx against `Metformin 1000mg` strip. |
| USP-4: Accessible regional guidance | Multilingual voice, senior accessibility, and privacy | Serves English (`en`), Telugu (`te`), Hindi (`hi`), and Tamil (`ta`) plus Tenglish and Hinglish code-switching over Gemini Live API with grounded text chat fallback, Senior Accessible Large-Text Mode, FHIR R4 export, and instant data purge. | One-click purge deletes images and database rows so subsequent `GET` returns `404` (`INV-10`). Large-Text Mode uses at least 44px tap targets. |

## Clinical safety policy

1. RxBridge AI runs informational medication checks only. It never diagnoses conditions, changes prescriptions, or tells a patient to stop a medicine.
2. Every `RiskFlag`, `VerificationReport`, and `ChatResponse` carries the mandatory notice: `"Verify with Doctor or Pharmacist"`.
3. Every `RiskFlag` attaches at least one citation entry from OpenFDA, NLEM, Google Search grounding, CDSCO, or the deterministic FDC engine.
4. When the system cannot verify a drug name, dosage, or frequency, it stops progression and asks the human reviewer to confirm.
5. `SOS`, `PRN`, and missing frequencies never default to the Morning slot. They route to the `"As Needed / Confirm Timing"` bucket.

## Demo scenarios (offline Judge Demo Mode)

The application ships with three deterministic scenarios so evaluators can run full flows without external credentials:

- `scenario-a` (**The Duplicate Trap**). Extracts `Dolo 650`, `Calpol 500`, and `Combiflam`. Triggers a `HIGH` or `CRITICAL` `DUPLICATE_MOLECULE` and `OVERDOSE_THRESHOLD` alert showing combined daily Paracetamol load and FDC decomposition (`Combiflam` decomposed into Ibuprofen 400mg and Paracetamol 325mg).
- `scenario-b` (**Messy Handwriting HITL Gate**). Includes a handwritten antibiotic line item with `confidence` of `0.62`. Blocks `POST /api/prescriptions/{session_id}/confirm` with `HTTP 409` and `unconfirmed_item_ids` until the reviewer clicks the bounding box, inspects the text, and confirms the row.
- `scenario-c` (**Pharmacy Strip Mismatch**). Pairs a prescription for `Metformin 500mg BD` with a physical blister strip photo labeled `Metformin 1000mg`. Flags `STRENGTH_MISMATCH` in `strip_matches` and `verification.risk_flags`.

## Use cases and acceptance criteria

### UC-01: Upload and extract prescription or discharge PDF

**Goal.** Convert one or more prescription photos or discharge summary PDFs into structured drug items with bounding boxes.

```gherkin
Feature: Prescription and PDF extraction
  Scenario: Valid prescription image uploaded
    Given the user uploads a readable prescription image to POST /api/prescriptions/extract
    When the extraction service completes
    Then the response status is 200
    And the response returns a SessionState with status "EXTRACTED"
    And every item in extracted_drugs includes box_2d normalized to 0..1000 and confidence between 0 and 1
    And dedup_summary records pages_processed, raw_items_found, and duplicates_merged

  Scenario: Blurry or non-medical upload rejected (INV-04)
    Given the user uploads a blurry, heavily rotated, or non-medical image
    When the pre-flight quality check fails
    Then the response status is 422
    And the response contains an actionable retake_prompt
    And extracted_drugs is empty with zero hallucinated medications

  Scenario: Multi-page PDF contains repeated header drug (INV-06)
    Given the user uploads a two-page discharge PDF that repeats "Dolo 650 BD" across pages
    When the deduplication step merges extracted items
    Then only one drug entry remains in extracted_drugs
    And dedup_summary.duplicates_merged is at least 1
    And no false duplicate-therapy alert is raised for that single medication
```

### UC-02: Run deterministic one-click demo scenario

**Goal.** Let judges test duplicate-molecule alerts, HITL gating, and strip mismatch detection without uploading a file or setting an API key.

```gherkin
Feature: Deterministic demo scenarios
  Scenario: List available scenarios
    Given a client calls GET /api/demo/scenarios
    When the response arrives
    Then it returns scenario-a, scenario-b, and scenario-c with titles, tags, and sample image URLs

  Scenario: Launch scenario-a
    Given a client calls POST /api/demo/scenario-a
    When the session is created
    Then it returns SessionState containing Dolo 650, Calpol 500, and Combiflam
    And image_urls points to servable /api/samples/ image URLs
    And each extracted drug has pixel-aligned box_2d coordinates
```

### UC-03: Human-in-the-loop bounding-box audit (INV-01)

**Goal.** Require human confirmation before any uncertain or incomplete drug item enters safety verification.

```gherkin
Feature: HITL audit gate
  Scenario: Confirmation blocked for low confidence item
    Given a session created from scenario-b contains an antibiotic item with confidence 0.62 and verified_by_human false
    When the client calls POST /api/prescriptions/{session_id}/confirm
    Then the response status is 409
    And the JSON body includes code "HITL_CONFIRMATION_REQUIRED" and the antibiotic item id inside unconfirmed_item_ids
    And session status remains "EXTRACTED"

  Scenario: Confirmation succeeds after reviewer edits and checks the item
    Given the reviewer updates the flagged item fields and sets verified_by_human to true
    When the client calls POST /api/prescriptions/{session_id}/confirm
    Then the response status is 200
    And session status changes to "VERIFIED"
    And confirmed_at holds an ISO 8601 timestamp
```

### UC-04: FDC molecule decomposition and safety verification (INV-02, INV-03)

**Goal.** Reveal hidden overlapping active ingredients across brand-name and combination drugs and cite every risk alert.

```gherkin
Feature: Safety verification and FDC decomposition
  Scenario: Duplicate Paracetamol load detected in scenario-a
    Given all items in scenario-a are confirmed
    When POST /api/prescriptions/{session_id}/confirm executes
    Then verification.generic_mappings decomposes Combiflam into Ibuprofen 400mg and Paracetamol 325mg
    And verification.molecule_loads sums total daily Paracetamol across Dolo 650, Calpol 500, and Combiflam
    And verification.risk_flags includes a HIGH or CRITICAL DUPLICATE_MOLECULE alert for Paracetamol
    And every risk flag includes citations and the action_required text instructing doctor or pharmacist verification
```

### UC-05: Prescription-versus-blister-strip cross-matching

**Goal.** Catch dispensing errors where a physical medicine strip does not match the prescribed strength or drug.

```gherkin
Feature: Blister strip cross-matching
  Scenario: Upload additional strip photo to existing session
    Given an existing session in EXTRACTED or VERIFIED state
    When the user uploads a blister strip image to POST /api/prescriptions/{session_id}/strips
    Then the response returns updated strip_items and strip_image_urls

  Scenario: Strength mismatch flagged in scenario-c
    Given scenario-c pairs prescribed Metformin 500mg BD with a Metformin 1000mg blister strip
    When the session is confirmed
    Then strip_matches contains an entry with status "STRENGTH_MISMATCH"
    And verification.risk_flags contains a corresponding STRENGTH_MISMATCH flag with citations
```

### UC-06: Accessible visual pill schedule (INV-05)

**Goal.** Group verified medications into clear time-of-day buckets without misplacing `SOS`, `PRN`, or unknown timings.

```gherkin
Feature: Visual daily schedule timeline
  Scenario: As-needed drug routed safely
    Given a verified prescription includes a medication with frequency_raw "SOS" or null
    When schedule_timeline is built
    Then that medication appears in schedule_timeline.as_needed_or_confirm
    And it does not appear in schedule_timeline.morning

  Scenario: Senior Accessible Large-Text Mode enabled
    Given the user toggles Large-Text Mode in the UI
    When the care plan renders
    Then body typography scales up in rem units and interactive controls keep at least 44px height and width
```

### UC-07: Multilingual voice and grounded chat (INV-07, INV-08)

**Goal.** Explain verified schedules and alerts in English, Telugu, Hindi, Tamil, Tenglish, and Hinglish, with resilient fallback when Live audio is unavailable.

```gherkin
Feature: Multilingual voice and chat guidance
  Scenario: WebSocket Live API unavailable in demo mode
    Given GOOGLE_API_KEY is unset
    When a client opens WS /ws/voice/{session_id}?lang=te
    Then the server sends a structured JSON event with type "fallback_required" and chat_endpoint "/api/chat/{session_id}"
    And the socket closes cleanly without crashing the server

  Scenario: Grounded Tenglish or Hinglish Q&A fallback
    Given a verified scenario-a session
    When the client posts "Can I take Dolo and Calpol kalisi?" with language "te" to POST /api/chat/{session_id}
    Then the response status is 200
    And reply references the duplicate Paracetamol alert and recommends confirming with a doctor or pharmacist
    And cited_risk_ids contains the matching risk flag id
```

### UC-08: ABDM-ready FHIR R4 export and zero-retention purge (INV-09, INV-10)

**Goal.** Produce a standards-valid FHIR R4 bundle for verified regimens and let users delete all session data immediately.

```gherkin
Feature: FHIR export and privacy purge
  Scenario: FHIR export blocked before verification
    Given a session has status "EXTRACTED"
    When a client calls GET /api/prescriptions/{session_id}/fhir
    Then the response status is 409

  Scenario: FHIR export succeeds after verification
    Given a session has status "VERIFIED"
    When a client calls GET /api/prescriptions/{session_id}/fhir
    Then the response status is 200
    And resourceType equals "Bundle" and type equals "collection"
    And each entry contains a MedicationRequest with dosageInstruction and active molecule coding

  Scenario: Instant wipe deletes images and session record
    Given an active session with stored image files
    When a client calls DELETE /api/prescriptions/{session_id}
    Then the response status is 200 with wiped true and matching session_id
    And a subsequent GET /api/prescriptions/{session_id} returns 404
```

## Operational modes and environment support

- **Judge Demo Mode (default when `GOOGLE_API_KEY` is unset).** Uses SQLite and local filesystem storage, deterministic demo scenarios, built-in FDC catalog, and grounded template Q&A responses. Runs 100% offline.
- **Live Mode (when `GOOGLE_API_KEY` is set).** Uses Gemini 4 Vision (`gemini-helium` by default, `gemini-4-neon` via `GEMINI_MODEL`), isolated Google ADK `google_search` agent, OpenFDA label lookup, and Gemini Live API (`gemini-live-1` pinned to `api_version="v1beta"`).
- **Cloud Storage Mode (when `GOOGLE_CLOUD_PROJECT` is set).** Switches image storage to Google Cloud Storage (`GCS_BUCKET`) and session state to Cloud Firestore.
- **Local environment constraints.** Python 3.13.11 inside `backend\.venv` (no `uv`), Node v26.13.0 with npm 11.7.0, Windows PowerShell 5.1, no local Docker daemon.

## Out of scope for sprint v1

- Automated pharmacy ordering or payment flows.
- Electronic health record write-back to live ABDM gateways (export produces a valid FHIR R4 bundle ready for ingestion).
- User account registration, login, or long-term longitudinal history storage.
- Diagnostic advice, symptom triage, or prescription modification.

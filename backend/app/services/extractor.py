"""Prescription extraction service with pure sig parsing, Demo presets, and live Gemini 4 Vision."""

from __future__ import annotations

import asyncio
import logging
import random
import re
import uuid
from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, Field

from app.config import Settings
from app.schemas import (
    SAFETY_BANNER,
    ComponentMolecule,
    DedupSummary,
    DemoScenarioSummary,
    ExtractedDrug,
    FoodRelation,
    FrequencyNormalized,
    QualityCheck,
    ScenarioId,
    ScheduleCounts,
    SessionState,
    StripItem,
)
from app.services.fdc_catalog import decompose_drug
from app.services.image_preflight import (
    ValidatedUpload,
    deduplicate_drugs,
    extract_pdf_line_items_heuristic,
)
from app.services.sample_assets import SAMPLE_FILENAMES, get_sample_boxes

logger = logging.getLogger("rxbridge.extractor")


def parse_food_relation(raw_text: str | None) -> FoodRelation:
    """Parse AC/PC/before/after/with food directives."""
    if not raw_text:
        return "unknown"
    low = raw_text.lower()
    if any(k in low for k in ("before food", "before breakfast", "before meal", "empty stomach", " ac")):
        return "before_food"
    if re.search(r"\bac\b", low):
        return "before_food"
    if any(k in low for k in ("after food", "after breakfast", "after meal", "after dinner", " pc")):
        return "after_food"
    if re.search(r"\bpc\b", low):
        return "after_food"
    if any(k in low for k in ("with food", "with meal")):
        return "with_food"
    return "unknown"


def parse_sig_schedule(
    frequency_raw: str | None,
    food_text: str | None = None,
) -> tuple[FrequencyNormalized, ScheduleCounts]:
    """Pure sig parser enforcing INV-05 (SOS/PRN/missing never default to morning)."""
    food = parse_food_relation(food_text or frequency_raw)
    if not frequency_raw or not frequency_raw.strip():
        return (
            "UNKNOWN",
            ScheduleCounts(
                morning=0,
                afternoon=0,
                night=0,
                as_needed=False,
                timing_bucket="CONFIRM_TIMING",
                food_relation=food,
                notes="Frequency missing or illegible. Confirm timing with doctor or pharmacist.",
            ),
        )

    low = frequency_raw.lower().strip()

    # Check SOS / PRN / as-needed BEFORE numeric/token fallbacks (INV-05).
    if any(k in low for k in ("sos", "prn", "as needed", "when required", "if fever", "if pain")):
        freq: FrequencyNormalized = "PRN" if "prn" in low else "SOS"
        return (
            freq,
            ScheduleCounts(
                morning=0,
                afternoon=0,
                night=0,
                as_needed=True,
                timing_bucket="AS_NEEDED",
                food_relation=food,
                notes="Take only when needed after confirming dose limits.",
            ),
        )

    # Numeric pattern like 1-0-1, 1-1-1, 0-0-1, 1-0-0.
    dash_match = re.search(r"\b(\d+)\s*[-/]\s*(\d+)\s*[-/]\s*(\d+)\b", low)
    if dash_match:
        m, a, n = int(dash_match.group(1)), int(dash_match.group(2)), int(dash_match.group(3))
        total = m + a + n
        if total == 0:
            return (
                "UNKNOWN",
                ScheduleCounts(
                    morning=0,
                    afternoon=0,
                    night=0,
                    as_needed=False,
                    timing_bucket="CONFIRM_TIMING",
                    food_relation=food,
                    notes="Confirm dose timing with doctor or pharmacist.",
                ),
            )
        if m == 1 and a == 1 and n == 1:
            norm: FrequencyNormalized = "TDS"
        elif m == 1 and a == 0 and n == 1:
            norm = "BD"
        elif total == 1:
            norm = "HS" if n == 1 else "OD"
        else:
            norm = "TDS" if total == 3 else "QID" if total >= 4 else "BD"
        return (
            norm,
            ScheduleCounts(
                morning=m,
                afternoon=a,
                night=n,
                as_needed=False,
                timing_bucket="SCHEDULED",
                food_relation=food,
            ),
        )

    if re.search(r"\bqid\b|four times", low):
        return (
            "QID",
            ScheduleCounts(
                morning=1,
                afternoon=2,
                night=1,
                as_needed=False,
                timing_bucket="SCHEDULED",
                food_relation=food,
            ),
        )
    if re.search(r"\btds\b|\btid\b|thrice|three times", low):
        return (
            "TDS",
            ScheduleCounts(
                morning=1,
                afternoon=1,
                night=1,
                as_needed=False,
                timing_bucket="SCHEDULED",
                food_relation=food,
            ),
        )
    if re.search(r"\bbd\b|\bbid\b|twice|two times", low):
        return (
            "BD",
            ScheduleCounts(
                morning=1,
                afternoon=0,
                night=1,
                as_needed=False,
                timing_bucket="SCHEDULED",
                food_relation=food,
            ),
        )
    if re.search(r"\bhs\b|bedtime|at night", low):
        return (
            "HS",
            ScheduleCounts(
                morning=0,
                afternoon=0,
                night=1,
                as_needed=False,
                timing_bucket="SCHEDULED",
                food_relation=food,
            ),
        )
    if re.search(r"\bstat\b|immediately", low):
        return (
            "STAT",
            ScheduleCounts(
                morning=0,
                afternoon=0,
                night=0,
                as_needed=True,
                timing_bucket="CONFIRM_TIMING",
                food_relation=food,
                notes="Single immediate dose instruction; confirm timing with clinician.",
            ),
        )
    if re.search(r"\bweekly\b|once a week", low):
        return (
            "WEEKLY",
            ScheduleCounts(
                morning=0,
                afternoon=0,
                night=0,
                as_needed=False,
                timing_bucket="CONFIRM_TIMING",
                food_relation=food,
                notes="Weekly dosing schedule; confirm specific weekday with clinician.",
            ),
        )
    if re.search(r"\bod\b|once daily|once a day|q24h", low):
        return (
            "OD",
            ScheduleCounts(
                morning=1,
                afternoon=0,
                night=0,
                as_needed=False,
                timing_bucket="SCHEDULED",
                food_relation=food,
            ),
        )

    # Unrecognized frequency must route to CONFIRM_TIMING (INV-05).
    return (
        "UNKNOWN",
        ScheduleCounts(
            morning=0,
            afternoon=0,
            night=0,
            as_needed=False,
            timing_bucket="CONFIRM_TIMING",
            food_relation=food,
            notes="Ambiguous frequency; confirm timing with doctor or pharmacist.",
        ),
    )


def evaluate_hitl_review(
    drug: ExtractedDrug, confidence_threshold: float = 0.85
) -> tuple[bool, list[str]]:
    """Determine whether a drug requires human confirmation under INV-01."""
    reasons: list[str] = []
    if drug.confidence < confidence_threshold:
        reasons.append(
            f"Low OCR confidence ({drug.confidence:.2f} < {confidence_threshold:.2f})."
        )
    if not (drug.dosage_strength or "").strip():
        reasons.append("Dosage strength is missing.")
    if not (drug.frequency_raw or "").strip():
        reasons.append("Frequency instruction is missing.")
    if not drug.frequency_normalized or drug.frequency_normalized == "UNKNOWN":
        reasons.append("Frequency could not be safely normalized.")
    return (len(reasons) > 0), reasons


def compute_unconfirmed_ids(
    drugs: list[ExtractedDrug], confidence_threshold: float = 0.85
) -> list[str]:
    """Return sorted list of drug IDs failing INV-01 until verified_by_human is True."""
    unconfirmed: list[str] = []
    for drug in drugs:
        needs_review, reasons = evaluate_hitl_review(drug, confidence_threshold)
        drug.needs_review = needs_review
        drug.review_reasons = reasons
        if needs_review and not drug.verified_by_human:
            unconfirmed.append(drug.id)
    return sorted(unconfirmed)


def get_demo_scenarios() -> list[DemoScenarioSummary]:
    """Return metadata for the three deterministic Judge Demo scenarios."""
    return [
        DemoScenarioSummary(
            id="scenario-a",
            title="Scenario A: Hidden Paracetamol Triple-Overlap",
            subtitle="Dolo 650 + Calpol 500 + Combiflam + Pan-D",
            description=(
                "Polypharmacy prescription hiding Paracetamol across three separate brands. "
                "The deterministic FDC engine flags 3,775 mg/day total load (94% of the 4,000 mg adult max)."
            ),
            highlight_tag="FDC Overlap Alert",
            expected_gate=False,
            expected_alert_type="DUPLICATE_MOLECULE",
            rx_image_url=f"/api/samples/{SAMPLE_FILENAMES['scenario-a-rx']}",
            strip_image_url=None,
        ),
        DemoScenarioSummary(
            id="scenario-b",
            title="Scenario B: Low-Confidence Handwritten Gate",
            subtitle="Smudged Augmentin 625 + Pan-D + SOS Dolo 650",
            description=(
                "Demonstrates INV-01 HITL Hard Gate (HTTP 409) on a faint handwritten antibiotic line "
                "(confidence 0.62) plus INV-05 routing of SOS fever medicine away from Morning."
            ),
            highlight_tag="HITL 409 Gate",
            expected_gate=True,
            expected_alert_type="HITL_CONFIRMATION_REQUIRED",
            rx_image_url=f"/api/samples/{SAMPLE_FILENAMES['scenario-b-rx']}",
            strip_image_url=None,
        ),
        DemoScenarioSummary(
            id="scenario-c",
            title="Scenario C: Blister-Strip Strength Mismatch",
            subtitle="Rx Metformin 500mg vs Strip Metformin 1000mg",
            description=(
                "Compares a verified chronic-care prescription against photographed blister strips. "
                "Flags Glycomet 1000 SR as a critical strength mismatch while confirming Amlong 5."
            ),
            highlight_tag="Strip Mismatch",
            expected_gate=False,
            expected_alert_type="STRENGTH_MISMATCH",
            rx_image_url=f"/api/samples/{SAMPLE_FILENAMES['scenario-c-rx']}",
            strip_image_url=f"/api/samples/{SAMPLE_FILENAMES['scenario-c-strips']}",
        ),
    ]


def build_demo_session(
    scenario_id: ScenarioId,
    settings: Settings,
    ephemeral: bool = False,
) -> SessionState:
    """Create a fresh SessionState for scenario-a, scenario-b, or scenario-c."""
    boxes = get_sample_boxes(settings.samples_dir)
    session_id = f"demo-{scenario_id}-{uuid.uuid4().hex[:8]}"
    now = datetime.now(timezone.utc)
    quality_ok = QualityCheck(
        passed=True,
        is_blurry=False,
        is_rotated=False,
        is_non_medical=False,
        laplacian_variance=240.0,
        resolution_ok=True,
        issues=[],
        retake_prompt=None,
    )

    drugs: list[ExtractedDrug] = []
    strip_items: list[StripItem] = []
    image_urls: list[str] = []
    strip_image_urls: list[str] = []

    if scenario_id == "scenario-a":
        rx_url = f"/api/samples/{SAMPLE_FILENAMES['scenario-a-rx']}"
        image_urls = [rx_url]
        b = boxes["scenario-a"]
        drugs = [
            ExtractedDrug(
                id="drug_a1",
                brand_name="Dolo 650",
                generic_hint="Paracetamol 650 mg",
                dosage_strength="650 mg",
                dosage_form="Tablet",
                frequency_raw="BD (1-0-1)",
                frequency_normalized="BD",
                duration_days=5,
                schedule=ScheduleCounts(
                    morning=1, afternoon=0, night=1, as_needed=False,
                    timing_bucket="SCHEDULED", food_relation="after_food",
                ),
                box_2d=b["drug_a1"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.97,
                component_molecules=[ComponentMolecule(generic_molecule="Paracetamol", strength_mg=650, unit="mg")],
            ),
            ExtractedDrug(
                id="drug_a2",
                brand_name="Calpol 500",
                generic_hint="Paracetamol 500 mg",
                dosage_strength="500 mg",
                dosage_form="Tablet",
                frequency_raw="TDS (1-1-1)",
                frequency_normalized="TDS",
                duration_days=5,
                schedule=ScheduleCounts(
                    morning=1, afternoon=1, night=1, as_needed=False,
                    timing_bucket="SCHEDULED", food_relation="after_food",
                ),
                box_2d=b["drug_a2"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.95,
                component_molecules=[ComponentMolecule(generic_molecule="Paracetamol", strength_mg=500, unit="mg")],
            ),
            ExtractedDrug(
                id="drug_a3",
                brand_name="Combiflam",
                generic_hint="Ibuprofen 400 mg + Paracetamol 325 mg",
                dosage_strength="400 mg / 325 mg",
                dosage_form="Tablet",
                frequency_raw="TDS (1-1-1)",
                frequency_normalized="TDS",
                duration_days=3,
                schedule=ScheduleCounts(
                    morning=1, afternoon=1, night=1, as_needed=False,
                    timing_bucket="SCHEDULED", food_relation="after_food",
                ),
                box_2d=b["drug_a3"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.93,
                component_molecules=[
                    ComponentMolecule(generic_molecule="Ibuprofen", strength_mg=400, unit="mg"),
                    ComponentMolecule(generic_molecule="Paracetamol", strength_mg=325, unit="mg"),
                ],
            ),
            ExtractedDrug(
                id="drug_a4",
                brand_name="Pan-D",
                generic_hint="Pantoprazole 40 mg + Domperidone 30 mg",
                dosage_strength="40 mg / 30 mg",
                dosage_form="Capsule",
                frequency_raw="OD (1-0-0)",
                frequency_normalized="OD",
                duration_days=7,
                schedule=ScheduleCounts(
                    morning=1, afternoon=0, night=0, as_needed=False,
                    timing_bucket="SCHEDULED", food_relation="before_food",
                ),
                box_2d=b["drug_a4"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.96,
                component_molecules=[
                    ComponentMolecule(generic_molecule="Pantoprazole", strength_mg=40, unit="mg"),
                    ComponentMolecule(generic_molecule="Domperidone", strength_mg=30, unit="mg"),
                ],
            ),
        ]

    elif scenario_id == "scenario-b":
        rx_url = f"/api/samples/{SAMPLE_FILENAMES['scenario-b-rx']}"
        image_urls = [rx_url]
        b = boxes["scenario-b"]
        drugs = [
            ExtractedDrug(
                id="drug_b1",
                brand_name="Pan-D",
                generic_hint="Pantoprazole 40 mg + Domperidone 30 mg",
                dosage_strength="40 mg / 30 mg",
                dosage_form="Capsule",
                frequency_raw="OD (1-0-0)",
                frequency_normalized="OD",
                duration_days=7,
                schedule=ScheduleCounts(
                    morning=1, afternoon=0, night=0, as_needed=False,
                    timing_bucket="SCHEDULED", food_relation="before_food",
                ),
                box_2d=b["drug_b1"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.94,
                component_molecules=[
                    ComponentMolecule(generic_molecule="Pantoprazole", strength_mg=40, unit="mg"),
                    ComponentMolecule(generic_molecule="Domperidone", strength_mg=30, unit="mg"),
                ],
            ),
            ExtractedDrug(
                id="drug_b2",
                brand_name="Augmentin 625",
                generic_hint="Amoxicillin 500 mg + Clavulanic Acid 125 mg",
                dosage_strength="625 mg",
                dosage_form="Tablet",
                frequency_raw="BD",
                frequency_normalized="BD",
                duration_days=5,
                schedule=ScheduleCounts(
                    morning=1, afternoon=0, night=1, as_needed=False,
                    timing_bucket="SCHEDULED", food_relation="after_food",
                    notes="Handwriting smudged. Confirm drug name and strength before confirming.",
                ),
                box_2d=b["drug_b2"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.62,
                verified_by_human=False,
                needs_review=True,
                review_reasons=["Low OCR confidence (0.62 < 0.85) on handwritten antibiotic line."],
                component_molecules=[
                    ComponentMolecule(generic_molecule="Amoxicillin", strength_mg=500, unit="mg"),
                    ComponentMolecule(generic_molecule="Clavulanic Acid", strength_mg=125, unit="mg"),
                ],
            ),
            ExtractedDrug(
                id="drug_b3",
                brand_name="Dolo 650",
                generic_hint="Paracetamol 650 mg",
                dosage_strength="650 mg",
                dosage_form="Tablet",
                frequency_raw="SOS",
                frequency_normalized="SOS",
                duration_days=3,
                schedule=ScheduleCounts(
                    morning=0, afternoon=0, night=0, as_needed=True,
                    timing_bucket="AS_NEEDED", food_relation="unknown",
                    notes="Take only when needed for fever after confirming dose limits.",
                ),
                box_2d=b["drug_b3"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.91,
                component_molecules=[ComponentMolecule(generic_molecule="Paracetamol", strength_mg=650, unit="mg")],
            ),
        ]

    elif scenario_id == "scenario-c":
        rx_url = f"/api/samples/{SAMPLE_FILENAMES['scenario-c-rx']}"
        strip_url = f"/api/samples/{SAMPLE_FILENAMES['scenario-c-strips']}"
        image_urls = [rx_url]
        strip_image_urls = [strip_url]
        b = boxes["scenario-c"]
        sb = boxes["scenario-c-strips"]
        drugs = [
            ExtractedDrug(
                id="drug_c1",
                brand_name="Glycomet 500",
                generic_hint="Metformin 500 mg",
                dosage_strength="500 mg",
                dosage_form="Tablet",
                frequency_raw="BD (1-0-1)",
                frequency_normalized="BD",
                duration_days=30,
                schedule=ScheduleCounts(
                    morning=1, afternoon=0, night=1, as_needed=False,
                    timing_bucket="SCHEDULED", food_relation="after_food",
                ),
                box_2d=b["drug_c1"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.95,
                component_molecules=[ComponentMolecule(generic_molecule="Metformin", strength_mg=500, unit="mg")],
            ),
            ExtractedDrug(
                id="drug_c2",
                brand_name="Amlong 5",
                generic_hint="Amlodipine 5 mg",
                dosage_strength="5 mg",
                dosage_form="Tablet",
                frequency_raw="OD (1-0-0)",
                frequency_normalized="OD",
                duration_days=30,
                schedule=ScheduleCounts(
                    morning=1, afternoon=0, night=0, as_needed=False,
                    timing_bucket="SCHEDULED", food_relation="after_food",
                ),
                box_2d=b["drug_c2"],
                page_index=0,
                source_image_url=rx_url,
                confidence=0.96,
                component_molecules=[ComponentMolecule(generic_molecule="Amlodipine", strength_mg=5, unit="mg")],
            ),
        ]
        strip_items = [
            StripItem(
                id="strip_c1",
                brand_name="Glycomet 1000 SR",
                generic_molecule="Metformin",
                strength_label="1000 mg",
                strength_mg=1000.0,
                dosage_form="Tablet",
                batch_number="GM2609B",
                expiry_date="11/2027",
                manufacturer="USV",
                box_2d=sb["strip_c1"],
                source_image_url=strip_url,
                confidence=0.94,
                components=[ComponentMolecule(generic_molecule="Metformin", strength_mg=1000, unit="mg")],
            ),
            StripItem(
                id="strip_c2",
                brand_name="Amlong 5",
                generic_molecule="Amlodipine",
                strength_label="5 mg",
                strength_mg=5.0,
                dosage_form="Tablet",
                batch_number="AM4410A",
                expiry_date="08/2028",
                manufacturer="Micro Labs",
                box_2d=sb["strip_c2"],
                source_image_url=strip_url,
                confidence=0.96,
                components=[ComponentMolecule(generic_molecule="Amlodipine", strength_mg=5, unit="mg")],
            ),
        ]

    unconfirmed = compute_unconfirmed_ids(drugs, settings.hitl_confidence_threshold)

    return SessionState(
        session_id=session_id,
        status="EXTRACTED",
        mode=settings.mode,
        ephemeral=ephemeral,
        scenario_id=scenario_id,
        created_at=now,
        disclaimer=SAFETY_BANNER,
        image_urls=image_urls,
        strip_image_urls=strip_image_urls,
        quality_check=quality_ok,
        dedup_summary=DedupSummary(
            pages_processed=1,
            raw_items_found=len(drugs),
            duplicates_merged=0,
            merged_pairs=[],
        ),
        extracted_drugs=drugs,
        strip_items=strip_items,
        unconfirmed_item_ids=unconfirmed,
    )


# --- Live Gemini 4 Vision structured extraction schemas ---

class _RawGeminiDrug(BaseModel):
    brand_name: str
    generic_hint: str | None = None
    dosage_strength: str | None = None
    dosage_form: str | None = None
    frequency_raw: str | None = None
    food_instruction: str | None = None
    duration_days: int | None = None
    box_2d: list[int] = Field(default_factory=lambda: [100, 100, 200, 900])
    page_index: int = 0
    confidence: float = Field(default=0.75, ge=0.0, le=1.0)


class _RawGeminiStrip(BaseModel):
    brand_name: str
    generic_molecule: str | None = None
    strength_label: str | None = None
    strength_mg: float | None = None
    dosage_form: str | None = None
    batch_number: str | None = None
    expiry_date: str | None = None
    manufacturer: str | None = None
    box_2d: list[int] = Field(default_factory=lambda: [100, 100, 450, 900])
    confidence: float = Field(default=0.75, ge=0.0, le=1.0)


class _RawGeminiExtraction(BaseModel):
    is_medical_document: bool = True
    rejection_reason: str | None = None
    drugs: list[_RawGeminiDrug] = Field(default_factory=list)
    strips: list[_RawGeminiStrip] = Field(default_factory=list)


def _is_retryable_api_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return any(tok in msg for tok in ("429", "503", "rate limit", "resource_exhausted", "unavailable"))


async def _call_gemini_extraction(
    uploads: list[ValidatedUpload],
    strip_uploads: list[ValidatedUpload],
    settings: Settings,
) -> _RawGeminiExtraction:
    """Call Gemini 4 Vision (gemini-helium default) via google-genai SDK with exponential backoff (INV-07)."""
    import base64

    from google import genai  # type: ignore[import-untyped]
    from google.genai import types  # type: ignore[import-untyped]

    api_key = settings.active_api_key
    if not api_key:
        raise RuntimeError("GOOGLE_API_KEY is not configured")

    client = genai.Client(api_key=api_key)
    prompt = (
        "Extract every prescribed medication line from the prescription document(s) and every visible "
        "blister-strip medicine label from any strip photo(s). "
        "Return strict JSON matching the schema. "
        "Use normalized box_2d [ymin, xmin, ymax, xmax] integers from 0 to 1000. "
        "Do NOT invent or hallucinate drug names if unreadable. If the upload is not a medical "
        "prescription or medicine strip, set is_medical_document=false and provide rejection_reason. "
        "For SOS/PRN or unclear frequencies, preserve frequency_raw verbatim and lower confidence below 0.85."
    )

    parts: list[Any] = [types.Part.from_text(text=prompt)]
    for idx, up in enumerate(uploads):
        parts.append(types.Part.from_text(text=f"[PRESCRIPTION_FILE_{idx}] {up.filename}"))
        if up.content_type == "application/pdf":
            if up.pdf_text:
                parts.append(types.Part.from_text(text=up.pdf_text[:20000]))
            else:
                parts.append(types.Part.from_bytes(data=up.data, mime_type="application/pdf"))
        else:
            parts.append(types.Part.from_bytes(data=up.data, mime_type=up.content_type))

    for idx, up in enumerate(strip_uploads):
        parts.append(types.Part.from_text(text=f"[BLISTER_STRIP_FILE_{idx}] {up.filename}"))
        parts.append(types.Part.from_bytes(data=up.data, mime_type=up.content_type))

    # Avoid unused base64 warning while keeping standard types cleanly used.
    _ = base64

    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            response = await asyncio.to_thread(
                client.models.generate_content,
                model=settings.gemini_model,
                contents=[types.Content(role="user", parts=parts)],
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=_RawGeminiExtraction,
                    temperature=0.0,
                ),
            )
            raw_text = response.text or "{}"
            return _RawGeminiExtraction.model_validate_json(raw_text)
        except Exception as exc:
            last_exc = exc
            if _is_retryable_api_error(exc) and attempt < 2:
                delay = (0.5 * (2**attempt)) + random.uniform(0.05, 0.25)
                logger.warning("Gemini extraction attempt %d failed (%s); retrying in %.2fs.", attempt + 1, type(exc).__name__, delay)
                await asyncio.sleep(delay)
                continue
            raise
    assert last_exc is not None
    raise last_exc


async def extract_from_uploads(
    uploads: list[ValidatedUpload],
    strip_uploads: list[ValidatedUpload],
    image_urls: list[str],
    strip_image_urls: list[str],
    quality_check: QualityCheck,
    settings: Settings,
) -> tuple[list[ExtractedDrug], list[StripItem], DedupSummary, str]:
    """Run extraction in live mode (Gemini Vision) or deterministic offline mode."""
    total_pages = sum(u.pages_count for u in uploads)
    raw_drugs: list[ExtractedDrug] = []
    raw_strips: list[StripItem] = []

    if settings.mode == "live":
        try:
            parsed = await _call_gemini_extraction(uploads, strip_uploads, settings)
            if not parsed.is_medical_document:
                from app.services.image_preflight import RETAKE_PROMPT_NON_MEDICAL, QualityRejectException

                qc = QualityCheck(
                    passed=False,
                    is_non_medical=True,
                    resolution_ok=True,
                    issues=[parsed.rejection_reason or "Image is not a medical prescription or blister strip."],
                    retake_prompt=RETAKE_PROMPT_NON_MEDICAL,
                )
                raise QualityRejectException(
                    "The uploaded image does not appear to be a readable medical prescription.",
                    qc,
                )

            for idx, d in enumerate(parsed.drugs):
                freq_norm, sched = parse_sig_schedule(d.frequency_raw, d.food_instruction)
                comps, _, _ = decompose_drug(d.brand_name, d.dosage_strength, d.generic_hint)
                src_url = image_urls[min(d.page_index, len(image_urls) - 1)] if image_urls else None
                raw_drugs.append(
                    ExtractedDrug(
                        id=f"drug_{idx + 1}",
                        brand_name=d.brand_name.strip(),
                        generic_hint=d.generic_hint,
                        dosage_strength=d.dosage_strength,
                        dosage_form=d.dosage_form,
                        frequency_raw=d.frequency_raw,
                        frequency_normalized=freq_norm,
                        duration_days=d.duration_days,
                        schedule=sched,
                        box_2d=d.box_2d,
                        page_index=max(0, d.page_index),
                        source_image_url=src_url,
                        confidence=d.confidence,
                        component_molecules=comps,
                    )
                )

            for idx, s in enumerate(parsed.strips):
                comps, _, _ = decompose_drug(s.brand_name, s.strength_label, s.generic_molecule)
                src_url = strip_image_urls[0] if strip_image_urls else None
                raw_strips.append(
                    StripItem(
                        id=f"strip_{idx + 1}",
                        brand_name=s.brand_name.strip(),
                        generic_molecule=s.generic_molecule or (comps[0].generic_molecule if comps else None),
                        strength_label=s.strength_label,
                        strength_mg=s.strength_mg,
                        dosage_form=s.dosage_form,
                        batch_number=s.batch_number,
                        expiry_date=s.expiry_date,
                        manufacturer=s.manufacturer,
                        box_2d=s.box_2d,
                        source_image_url=src_url,
                        confidence=s.confidence,
                        components=comps,
                    )
                )
            deduped, dedup_summary = deduplicate_drugs(raw_drugs, total_pages)
            return deduped, raw_strips, dedup_summary, "live"
        except Exception as exc:
            from app.services.image_preflight import QualityRejectException

            if isinstance(exc, QualityRejectException):
                raise
            logger.warning("Live Gemini extraction failed (%s); using offline PDF/heuristic fallback.", type(exc).__name__)

    # Offline / Demo extraction path: never hallucinate drugs from arbitrary photos.
    # For PDFs containing selectable text, parse recognizable medication lines cleanly (supports INV-06).
    counter = 0
    for up_idx, up in enumerate(uploads):
        if up.content_type == "application/pdf" and up.pdf_text:
            parsed_lines = extract_pdf_line_items_heuristic(up.pdf_text)
            for item in parsed_lines:
                counter += 1
                page_idx = int(item["page_index"])
                freq_raw = item["frequency_raw"] or None
                freq_norm, sched = parse_sig_schedule(freq_raw, item["raw_line"])
                comps, _, _ = decompose_drug(
                    item["brand_name"], item["dosage_strength"] or None, None
                )
                y_top = min(850, 120 + (counter - 1) * 110)
                raw_drugs.append(
                    ExtractedDrug(
                        id=f"drug_{counter}",
                        brand_name=item["brand_name"],
                        generic_hint=", ".join(c.generic_molecule for c in comps) if comps else None,
                        dosage_strength=item["dosage_strength"] or None,
                        dosage_form="Tablet",
                        frequency_raw=freq_raw,
                        frequency_normalized=freq_norm,
                        schedule=sched,
                        box_2d=[y_top, 80, min(980, y_top + 90), 920],
                        page_index=page_idx,
                        source_image_url=image_urls[up_idx] if up_idx < len(image_urls) else None,
                        confidence=0.90 if freq_raw and item["dosage_strength"] else 0.72,
                        component_molecules=comps,
                    )
                )

    deduped, dedup_summary = deduplicate_drugs(raw_drugs, total_pages)
    # Note: if no drugs were extracted offline from a raw photo, leave extracted_drugs empty
    # rather than hallucinating fake drugs (INV-04 spirit).
    _ = quality_check
    return deduped, raw_strips, dedup_summary, "demo"


async def extract_strips_only(
    strip_uploads: list[ValidatedUpload],
    strip_image_urls: list[str],
    settings: Settings,
) -> list[StripItem]:
    """Extract blister strip labels from newly appended strip photos."""
    if settings.mode == "live":
        try:
            parsed = await _call_gemini_extraction([], strip_uploads, settings)
            items: list[StripItem] = []
            for idx, s in enumerate(parsed.strips):
                comps, _, _ = decompose_drug(s.brand_name, s.strength_label, s.generic_molecule)
                items.append(
                    StripItem(
                        id=f"strip_{uuid.uuid4().hex[:6]}_{idx + 1}",
                        brand_name=s.brand_name.strip(),
                        generic_molecule=s.generic_molecule or (comps[0].generic_molecule if comps else None),
                        strength_label=s.strength_label,
                        strength_mg=s.strength_mg,
                        dosage_form=s.dosage_form,
                        batch_number=s.batch_number,
                        expiry_date=s.expiry_date,
                        manufacturer=s.manufacturer,
                        box_2d=s.box_2d,
                        source_image_url=strip_image_urls[min(idx, len(strip_image_urls) - 1)] if strip_image_urls else None,
                        confidence=s.confidence,
                        components=comps,
                    )
                )
            return items
        except Exception as exc:
            logger.warning("Live strip extraction failed (%s).", type(exc).__name__)
    return []

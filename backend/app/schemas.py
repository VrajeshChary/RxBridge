"""Strict Pydantic v2 models mirroring contracts/openapi.json."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

SAFETY_BANNER = "Verify with Doctor or Pharmacist"

AppMode = Literal["live", "demo"]
StorageBackend = Literal["firestore", "sqlite"]
SessionStatus = Literal["EXTRACTED", "VERIFIED", "WIPED"]
ScenarioId = Literal["scenario-a", "scenario-b", "scenario-c"]
LanguageCode = Literal["en", "te", "hi", "ta", "kn", "ml"]
DocumentType = Literal[
    "prescription",
    "blister_strip",
    "discharge_summary",
    "lab_report",
    "receipt",
    "non_medical",
    "unreadable",
]
DrugEntryStatus = Literal["active", "cancelled_on_rx"]
FrequencyNormalized = Literal[
    "OD", "BD", "TDS", "QID", "HS", "SOS", "PRN", "STAT", "WEEKLY", "TAPERING", "UNKNOWN"
]
TimingBucket = Literal["SCHEDULED", "AS_NEEDED", "CONFIRM_TIMING", "WEEKLY", "TAPERING"]
FoodRelation = Literal["before_food", "after_food", "with_food", "any", "unknown"]
RiskSeverity = Literal["LOW", "MODERATE", "HIGH", "CRITICAL"]
RiskType = Literal[
    "DUPLICATE_MOLECULE",
    "OVERDOSE_THRESHOLD",
    "DRUG_INTERACTION",
    "STRENGTH_MISMATCH",
    "BRAND_MISMATCH",
    "MISSING_DOSAGE",
    "AMBIGUOUS_TIMING",
    "ALLERGY_CAUTION",
    "CLASS_DUPLICATION",
    "FOOD_TIMING_CONFLICT",
    "HIGH_RISK_NTI",
    "HERBAL_OTC_INTERACTION",
    "WEEKLY_SCHEDULE_ALERT",
]
StripMatchStatus = Literal[
    "MATCHED",
    "STRENGTH_MISMATCH",
    "UNPRESCRIBED_STRIP",
    "MISSING_STRIP",
    "EXPIRED_STRIP",
    "UNMATCHED_RX",
    "BRAND_SUBSTITUTION",
    "DUPLICATE_STRIP",
]
CitationSource = Literal[
    "OpenFDA", "NLEM", "Google Search", "CDSCO", "Deterministic FDC Engine"
]
MappingSource = Literal["openfda", "google_search", "fdc_catalog", "rx_hint"]


def normalize_box_2d(value: list[int] | tuple[int, ...]) -> list[int]:
    """Clamp [ymin, xmin, ymax, xmax] to 0..1000 and enforce ymin < ymax, xmin < xmax."""
    if len(value) != 4:
        raise ValueError("box_2d must contain exactly 4 integers: [ymin, xmin, ymax, xmax]")
    clamped = [max(0, min(1000, int(round(v)))) for v in value]
    ymin, xmin, ymax, xmax = clamped
    if ymin >= ymax:
        if ymin >= 999:
            ymin, ymax = 990, 1000
        else:
            ymax = min(1000, ymin + 10)
    if xmin >= xmax:
        if xmin >= 999:
            xmin, xmax = 990, 1000
        else:
            xmax = min(1000, xmin + 10)
    return [ymin, xmin, ymax, xmax]


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    mode: AppMode
    storage: StorageBackend
    version: str = "1.0.0"
    gemini_mode: AppMode | None = None
    storage_backend: Literal["gcp", "local"] | None = None
    models: dict[str, str] | None = None


class DemoScenarioSummary(BaseModel):
    id: ScenarioId
    title: str
    subtitle: str
    description: str
    highlight_tag: str
    expected_gate: bool
    expected_alert_type: str
    rx_image_url: str
    strip_image_url: str | None = None


class DemoScenarioListResponse(BaseModel):
    scenarios: list[DemoScenarioSummary]


class ComponentMolecule(BaseModel):
    generic_molecule: str
    strength_mg: float | None = Field(default=None, ge=0)
    unit: str = "mg"


class ScheduleCounts(BaseModel):
    morning: int = Field(default=0, ge=0)
    afternoon: int = Field(default=0, ge=0)
    night: int = Field(default=0, ge=0)
    as_needed: bool = False
    timing_bucket: TimingBucket = "CONFIRM_TIMING"
    food_relation: FoodRelation = "unknown"
    notes: str | None = None
    taper_steps: list[str] = Field(default_factory=list)
    weekly_day_note: str | None = None
    eye_ear_laterality: str | None = None


class ExtractedDrug(BaseModel):
    id: str
    brand_name: str
    generic_hint: str | None = None
    dosage_strength: str | None = None
    dosage_form: str | None = None
    dose_unit: str | None = None
    therapeutic_class: str | None = None
    is_narrow_therapeutic_index: bool = False
    entry_status: DrugEntryStatus = "active"
    frequency_raw: str | None = None
    frequency_normalized: FrequencyNormalized | None = None
    duration_days: int | None = Field(default=None, ge=1)
    schedule: ScheduleCounts
    box_2d: Annotated[list[int], Field(min_length=4, max_length=4)]
    page_index: int = Field(default=0, ge=0)
    source_image_url: str | None = None
    confidence: float = Field(ge=0.0, le=1.0)
    verified_by_human: bool = False
    needs_review: bool = False
    review_reasons: list[str] = Field(default_factory=list)
    component_molecules: list[ComponentMolecule] = Field(default_factory=list)

    @field_validator("box_2d", mode="before")
    @classmethod
    def _validate_box(cls, v: Any) -> list[int]:
        if isinstance(v, (list, tuple)):
            return normalize_box_2d([int(round(float(x))) for x in v])
        raise ValueError("box_2d must be a 4-element array of integers")


class StripItem(BaseModel):
    id: str
    brand_name: str
    generic_molecule: str | None = None
    strength_label: str | None = None
    strength_mg: float | None = Field(default=None, ge=0)
    dosage_form: str | None = None
    batch_number: str | None = None
    expiry_date: str | None = None
    manufacturer: str | None = None
    box_2d: Annotated[list[int], Field(min_length=4, max_length=4)]
    source_image_url: str | None = None
    confidence: float = Field(ge=0.0, le=1.0)
    components: list[ComponentMolecule] = Field(default_factory=list)

    @field_validator("box_2d", mode="before")
    @classmethod
    def _validate_box(cls, v: Any) -> list[int]:
        if isinstance(v, (list, tuple)):
            return normalize_box_2d([int(round(float(x))) for x in v])
        raise ValueError("box_2d must be a 4-element array of integers")


class QualityCheck(BaseModel):
    passed: bool
    is_blurry: bool = False
    is_rotated: bool = False
    is_non_medical: bool = False
    laplacian_variance: float | None = None
    resolution_ok: bool = True
    issues: list[str] = Field(default_factory=list)
    retake_prompt: str | None = None
    document_type: DocumentType | None = None
    rotation_applied_degrees: int = 0


class DedupMergedPair(BaseModel):
    kept_drug_id: str
    dropped_label: str
    page_index: int = Field(ge=0)
    reason: str


class DedupSummary(BaseModel):
    pages_processed: int = Field(ge=0)
    raw_items_found: int = Field(ge=0)
    duplicates_merged: int = Field(ge=0)
    merged_pairs: list[DedupMergedPair] = Field(default_factory=list)


class GenericMapping(BaseModel):
    drug_id: str
    brand_name: str
    generic_molecule: str
    strength_mg: float | None = Field(default=None, ge=0)
    unit: str = "mg"
    dose_multiplier_per_day: float | None = Field(default=None, ge=0)
    daily_dose_mg: float | None = Field(default=None, ge=0)
    is_fdc: bool
    source: MappingSource


class MoleculeLoad(BaseModel):
    generic_molecule: str
    total_daily_mg: float = Field(ge=0)
    max_safe_daily_mg: float | None = Field(default=None, ge=0)
    unit: str = "mg"
    source_drugs: list[str]
    exceeds_recommended_max: bool
    ratio_to_max: float | None = Field(default=None, ge=0)


class RiskCitation(BaseModel):
    title: str
    url: str
    source: CitationSource


class RiskFlag(BaseModel):
    id: str
    severity: RiskSeverity
    type: RiskType
    title: str
    details: str
    involved_drug_ids: list[str]
    involved_molecules: list[str]
    daily_load_mg: float | None = Field(default=None, ge=0)
    max_safe_daily_mg: float | None = Field(default=None, ge=0)
    citations: list[RiskCitation] = Field(min_length=1)
    search_rendered_content: str | None = None
    action_required: str


class StripMatch(BaseModel):
    id: str
    status: StripMatchStatus
    rx_drug_id: str | None = None
    strip_item_id: str | None = None
    rx_brand_name: str | None = None
    strip_brand_name: str | None = None
    rx_strength: str | None = None
    strip_strength: str | None = None
    message: str
    severity: RiskSeverity
    action_required: str


class VerificationReport(BaseModel):
    generic_mappings: list[GenericMapping]
    molecule_loads: list[MoleculeLoad]
    risk_flags: list[RiskFlag]
    safety_banner: Literal["Verify with Doctor or Pharmacist"] = SAFETY_BANNER
    grounded_sources: list[RiskCitation]
    search_rendered_content: str | None = None
    verified_at: datetime
    engine_mode: AppMode


class ScheduleSlotItem(BaseModel):
    drug_id: str
    brand_name: str
    dosage_strength: str | None = None
    dose_unit: str | None = None
    dosage_form: str | None = None
    dose_count: float = Field(ge=0)
    food_relation: FoodRelation
    has_risk_flag: bool
    risk_severity: RiskSeverity | None = None
    notes: str | None = None
    taper_steps: list[str] = Field(default_factory=list)
    weekly_day_note: str | None = None


class ScheduleTimeline(BaseModel):
    morning: list[ScheduleSlotItem] = Field(default_factory=list)
    afternoon: list[ScheduleSlotItem] = Field(default_factory=list)
    night: list[ScheduleSlotItem] = Field(default_factory=list)
    as_needed_or_confirm: list[ScheduleSlotItem] = Field(default_factory=list)
    weekly: list[ScheduleSlotItem] = Field(default_factory=list)
    tapering: list[ScheduleSlotItem] = Field(default_factory=list)
    cancelled: list[ScheduleSlotItem] = Field(default_factory=list)


class PipelineStageTiming(BaseModel):
    stage: str
    label: str
    duration_ms: float = Field(ge=0)
    status: Literal["ok", "skipped", "fallback", "error"] = "ok"
    detail: str | None = None


class PipelineTimingsMs(BaseModel):
    vision_ms: float = Field(default=0.0, ge=0)
    adk_verify_ms: float = Field(default=0.0, ge=0)
    grounding_ms: float = Field(default=0.0, ge=0)
    total_ms: float = Field(default=0.0, ge=0)
    mode: AppMode = "demo"


class SessionState(BaseModel):
    model_config = ConfigDict(extra="ignore")

    session_id: str
    status: SessionStatus
    mode: AppMode
    ephemeral: bool = False
    scenario_id: str | None = None
    created_at: datetime
    confirmed_at: datetime | None = None
    disclaimer: Literal["Verify with Doctor or Pharmacist"] = SAFETY_BANNER
    image_urls: list[str] = Field(default_factory=list)
    strip_image_urls: list[str] = Field(default_factory=list)
    quality_check: QualityCheck
    dedup_summary: DedupSummary
    extracted_drugs: list[ExtractedDrug] = Field(default_factory=list)
    strip_items: list[StripItem] = Field(default_factory=list)
    unconfirmed_item_ids: list[str] = Field(default_factory=list)
    verification: VerificationReport | None = None
    strip_matches: list[StripMatch] = Field(default_factory=list)
    schedule_timeline: ScheduleTimeline = Field(default_factory=ScheduleTimeline)
    pipeline_telemetry: list[PipelineStageTiming] = Field(default_factory=list)
    pipeline_timings_ms: PipelineTimingsMs | None = None


class ConfirmRequest(BaseModel):
    drugs: list[ExtractedDrug]
    strip_items: list[StripItem] | None = None
    language: LanguageCode | None = None


class ErrorResponse(BaseModel):
    detail: str
    code: str | None = None
    retryable: bool = False


class HitlGateError(BaseModel):
    detail: str
    code: Literal["HITL_CONFIRMATION_REQUIRED"] = "HITL_CONFIRMATION_REQUIRED"
    unconfirmed_item_ids: list[str] = Field(min_length=1)


class QualityRejectError(BaseModel):
    detail: str
    code: Literal["IMAGE_QUALITY_REJECTED"] = "IMAGE_QUALITY_REJECTED"
    quality_check: QualityCheck
    retake_prompt: str


class NotVerifiedError(BaseModel):
    detail: str
    code: Literal["SESSION_NOT_VERIFIED"] = "SESSION_NOT_VERIFIED"


class WipeResponse(BaseModel):
    wiped: Literal[True] = True
    session_id: str


class ChatRequest(BaseModel):
    message: str = Field(min_length=1)
    language: LanguageCode = "en"


class TtsRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1200)
    language: LanguageCode = "en"


class ChatResponse(BaseModel):
    session_id: str
    language: LanguageCode
    reply: str
    cited_risk_ids: list[str] = Field(default_factory=list)
    cited_drug_ids: list[str] = Field(default_factory=list)
    citations: list[RiskCitation] = Field(default_factory=list)
    disclaimer: Literal["Verify with Doctor or Pharmacist"] = SAFETY_BANNER
    mode: AppMode
    tts_hint_lang: str


class FhirCoding(BaseModel):
    system: str
    code: str | None = None
    display: str


class FhirDosageInstruction(BaseModel):
    text: str
    asNeededBoolean: bool | None = None
    timing: dict[str, Any] | None = None
    doseAndRate: list[dict[str, Any]] | None = None


class FhirMedicationRequest(BaseModel):
    resourceType: Literal["MedicationRequest"] = "MedicationRequest"
    id: str
    status: Literal["active"] = "active"
    intent: Literal["order"] = "order"
    medicationCodeableConcept: dict[str, Any]
    subject: dict[str, str]
    authoredOn: str
    dosageInstruction: list[FhirDosageInstruction] = Field(min_length=1)
    note: list[dict[str, str]] = Field(default_factory=list)


class FhirBundleEntry(BaseModel):
    fullUrl: str
    resource: FhirMedicationRequest


class FhirBundle(BaseModel):
    resourceType: Literal["Bundle"] = "Bundle"
    id: str
    type: Literal["collection"] = "collection"
    timestamp: str
    meta: dict[str, Any] | None = None
    entry: list[FhirBundleEntry] = Field(default_factory=list)


class VoiceClientControlMessage(BaseModel):
    type: Literal["text_turn", "end_turn", "ping", "set_lang"]
    text: str | None = None
    language: LanguageCode | None = None


class VoiceServerEvent(BaseModel):
    type: Literal[
        "ready", "transcript", "model_transcript", "turn_complete", "fallback_required", "error"
    ]
    text: str | None = None
    reason: str | None = None
    chat_endpoint: str | None = None
    language: LanguageCode | None = None

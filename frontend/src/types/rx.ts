/**
 * Exact TypeScript mirror of contracts/openapi.json (OpenAPI 3.1.0).
 * Zero `any` types. External JSON must be parsed in src/lib/api.ts before entering the app.
 */

export const SAFETY_BANNER = "Verify with Doctor or Pharmacist" as const;

export type AppMode = "live" | "demo";
export type StorageBackend = "firestore" | "sqlite";
export type SessionStatus = "EXTRACTED" | "VERIFIED" | "WIPED";
export type ScenarioId = "scenario-a" | "scenario-b" | "scenario-c";
export type LanguageCode = "en" | "te" | "hi" | "ta" | "kn" | "ml";

export type DocumentType =
  | "prescription"
  | "blister_strip"
  | "discharge_summary"
  | "lab_report"
  | "receipt"
  | "non_medical"
  | "unreadable";

export type DrugEntryStatus = "active" | "cancelled_on_rx";

/** Normalized bounding box [ymin, xmin, ymax, xmax] in integer range 0..1000. */
export type Box2D = readonly [number, number, number, number];

export type FrequencyNormalized =
  | "OD"
  | "BD"
  | "TDS"
  | "QID"
  | "HS"
  | "SOS"
  | "PRN"
  | "STAT"
  | "WEEKLY"
  | "TAPERING"
  | "UNKNOWN";

export type TimingBucket =
  | "SCHEDULED"
  | "AS_NEEDED"
  | "CONFIRM_TIMING"
  | "WEEKLY"
  | "TAPERING";

export type FoodRelation =
  | "before_food"
  | "after_food"
  | "with_food"
  | "any"
  | "unknown";

export type RiskSeverity = "LOW" | "MODERATE" | "HIGH" | "CRITICAL";

export type RiskType =
  | "DUPLICATE_MOLECULE"
  | "OVERDOSE_THRESHOLD"
  | "DRUG_INTERACTION"
  | "CLASS_DUPLICATION"
  | "FOOD_TIMING_CONFLICT"
  | "HIGH_RISK_NTI"
  | "HERBAL_OTC_INTERACTION"
  | "WEEKLY_SCHEDULE_ALERT"
  | "STRENGTH_MISMATCH"
  | "BRAND_MISMATCH"
  | "MISSING_DOSAGE"
  | "AMBIGUOUS_TIMING"
  | "ALLERGY_CAUTION";

export type StripMatchStatus =
  | "MATCHED"
  | "BRAND_SUBSTITUTION"
  | "STRENGTH_MISMATCH"
  | "DUPLICATE_STRIP"
  | "UNPRESCRIBED_STRIP"
  | "MISSING_STRIP"
  | "EXPIRED_STRIP"
  | "UNMATCHED_RX";

export type CitationSource =
  | "OpenFDA"
  | "NLEM"
  | "Google Search"
  | "CDSCO"
  | "Deterministic FDC Engine";

export type MappingSource =
  | "openfda"
  | "google_search"
  | "fdc_catalog"
  | "rx_hint";

export interface HealthResponse {
  status: "ok";
  mode: AppMode;
  storage: StorageBackend;
  version: string;
  models?: Record<string, string>;
}

export interface DemoScenarioSummary {
  id: ScenarioId;
  title: string;
  subtitle: string;
  description: string;
  highlight_tag: string;
  expected_gate: boolean;
  expected_alert_type: string;
  rx_image_url: string;
  strip_image_url?: string | null;
}

export interface DemoScenarioListResponse {
  scenarios: DemoScenarioSummary[];
}

export interface ComponentMolecule {
  generic_molecule: string;
  strength_mg?: number | null;
  unit: string;
}

export interface ScheduleCounts {
  morning: number;
  afternoon: number;
  night: number;
  as_needed: boolean;
  timing_bucket: TimingBucket;
  food_relation: FoodRelation;
  notes?: string | null;
  taper_steps?: string[];
  weekly_day_note?: string | null;
  eye_ear_laterality?: string | null;
}

export interface ExtractedDrug {
  id: string;
  brand_name: string;
  generic_hint?: string | null;
  dosage_strength?: string | null;
  dosage_form?: string | null;
  dose_unit?: string | null;
  therapeutic_class?: string | null;
  is_narrow_therapeutic_index?: boolean;
  entry_status?: DrugEntryStatus;
  frequency_raw?: string | null;
  frequency_normalized?: FrequencyNormalized | null;
  duration_days?: number | null;
  schedule: ScheduleCounts;
  box_2d: Box2D;
  page_index: number;
  source_image_url?: string | null;
  confidence: number;
  verified_by_human: boolean;
  needs_review: boolean;
  review_reasons: string[];
  component_molecules: ComponentMolecule[];
}

export interface StripItem {
  id: string;
  brand_name: string;
  generic_molecule?: string | null;
  strength_label?: string | null;
  strength_mg?: number | null;
  dosage_form?: string | null;
  batch_number?: string | null;
  expiry_date?: string | null;
  manufacturer?: string | null;
  box_2d: Box2D;
  source_image_url?: string | null;
  confidence: number;
  components: ComponentMolecule[];
}

export interface QualityCheck {
  passed: boolean;
  is_blurry: boolean;
  is_rotated: boolean;
  is_non_medical: boolean;
  laplacian_variance?: number | null;
  resolution_ok: boolean;
  issues: string[];
  retake_prompt?: string | null;
  document_type?: DocumentType | null;
  rotation_applied_degrees?: number;
}

export interface DedupMergedPair {
  kept_drug_id: string;
  dropped_label: string;
  page_index: number;
  reason: string;
}

export interface DedupSummary {
  pages_processed: number;
  raw_items_found: number;
  duplicates_merged: number;
  merged_pairs: DedupMergedPair[];
}

export interface GenericMapping {
  drug_id: string;
  brand_name: string;
  generic_molecule: string;
  strength_mg?: number | null;
  unit: string;
  dose_multiplier_per_day?: number | null;
  daily_dose_mg?: number | null;
  is_fdc: boolean;
  source: MappingSource;
}

export interface MoleculeLoad {
  generic_molecule: string;
  total_daily_mg: number;
  max_safe_daily_mg?: number | null;
  unit: string;
  source_drugs: string[];
  exceeds_recommended_max: boolean;
  ratio_to_max?: number | null;
}

export interface RiskCitation {
  title: string;
  url: string;
  source: CitationSource;
}

export interface RiskFlag {
  id: string;
  severity: RiskSeverity;
  type: RiskType;
  title: string;
  details: string;
  involved_drug_ids: string[];
  involved_molecules: string[];
  daily_load_mg?: number | null;
  max_safe_daily_mg?: number | null;
  citations: RiskCitation[];
  search_rendered_content?: string | null;
  action_required: string;
}

export interface StripMatch {
  id: string;
  status: StripMatchStatus;
  rx_drug_id?: string | null;
  strip_item_id?: string | null;
  rx_brand_name?: string | null;
  strip_brand_name?: string | null;
  rx_strength?: string | null;
  strip_strength?: string | null;
  message: string;
  severity: RiskSeverity;
  action_required: string;
}

export interface VerificationReport {
  generic_mappings: GenericMapping[];
  molecule_loads: MoleculeLoad[];
  risk_flags: RiskFlag[];
  safety_banner: typeof SAFETY_BANNER;
  grounded_sources: RiskCitation[];
  search_rendered_content?: string | null;
  verified_at: string;
  engine_mode: AppMode;
}

export interface ScheduleSlotItem {
  drug_id: string;
  brand_name: string;
  dosage_strength?: string | null;
  dose_count: number;
  dose_unit?: string | null;
  dosage_form?: string | null;
  food_relation: FoodRelation;
  has_risk_flag: boolean;
  risk_severity?: RiskSeverity | null;
  notes?: string | null;
  taper_steps?: string[];
  weekly_day_note?: string | null;
}

export interface ScheduleTimeline {
  morning: ScheduleSlotItem[];
  afternoon: ScheduleSlotItem[];
  night: ScheduleSlotItem[];
  as_needed_or_confirm: ScheduleSlotItem[];
  weekly?: ScheduleSlotItem[];
  tapering?: ScheduleSlotItem[];
  cancelled?: ScheduleSlotItem[];
}

export interface PipelineStageTiming {
  stage: string;
  label: string;
  duration_ms: number;
  status: string;
  detail?: string | null;
}

export interface SessionState {
  session_id: string;
  status: SessionStatus;
  mode: AppMode;
  ephemeral: boolean;
  scenario_id?: string | null;
  created_at: string;
  confirmed_at?: string | null;
  disclaimer: typeof SAFETY_BANNER;
  image_urls: string[];
  strip_image_urls: string[];
  quality_check: QualityCheck;
  dedup_summary: DedupSummary;
  extracted_drugs: ExtractedDrug[];
  strip_items: StripItem[];
  unconfirmed_item_ids: string[];
  verification?: VerificationReport | null;
  strip_matches: StripMatch[];
  schedule_timeline: ScheduleTimeline;
  pipeline_telemetry?: PipelineStageTiming[];
}

export interface ConfirmRequest {
  drugs: ExtractedDrug[];
  strip_items?: StripItem[] | null;
  language?: LanguageCode;
}

export interface ErrorResponse {
  detail: string;
  code?: string | null;
  retryable?: boolean;
}

export interface UpstreamAiError {
  detail: string;
  code: "UPSTREAM_AI_UNAVAILABLE";
  retryable: boolean;
}

export interface HitlGateError {
  detail: string;
  code: "HITL_CONFIRMATION_REQUIRED";
  unconfirmed_item_ids: string[];
}

export interface QualityRejectError {
  detail: string;
  code: "IMAGE_QUALITY_REJECTED";
  quality_check: QualityCheck;
  retake_prompt: string;
}

export interface NotVerifiedError {
  detail: string;
  code: "SESSION_NOT_VERIFIED";
}

export interface WipeResponse {
  wiped: true;
  session_id: string;
}

export interface ChatRequest {
  message: string;
  language: LanguageCode;
}

export interface ChatResponse {
  session_id: string;
  language: LanguageCode;
  reply: string;
  cited_risk_ids: string[];
  cited_drug_ids: string[];
  citations: RiskCitation[];
  disclaimer: typeof SAFETY_BANNER;
  mode: AppMode;
  tts_hint_lang: string;
}

export interface FhirCoding {
  system: string;
  code?: string;
  display: string;
}

export interface FhirDosageInstruction {
  text: string;
  asNeededBoolean?: boolean;
  timing?: Record<string, unknown>;
  doseAndRate?: Array<Record<string, unknown>>;
}

export interface FhirMedicationRequest {
  resourceType: "MedicationRequest";
  id: string;
  status: "active";
  intent: "order";
  medicationCodeableConcept: {
    text: string;
    coding: FhirCoding[];
  };
  subject: {
    reference: string;
  };
  authoredOn: string;
  dosageInstruction: FhirDosageInstruction[];
  note?: Array<{ text: string }>;
}

export interface FhirBundleEntry {
  fullUrl: string;
  resource: FhirMedicationRequest;
}

export interface FhirBundle {
  resourceType: "Bundle";
  id: string;
  type: "collection";
  timestamp: string;
  meta?: {
    profile?: string[];
  };
  entry: FhirBundleEntry[];
}

export type VoiceClientControlMessage =
  | { type: "text_turn"; text: string; language?: LanguageCode }
  | { type: "end_turn" }
  | { type: "ping" }
  | { type: "set_lang"; language: LanguageCode };

export type VoiceServerEvent =
  | { type: "ready"; language?: LanguageCode; text?: string }
  | { type: "transcript"; text?: string; language?: LanguageCode }
  | { type: "model_transcript"; text?: string; language?: LanguageCode }
  | { type: "turn_complete"; text?: string }
  | {
      type: "fallback_required";
      reason?: string;
      chat_endpoint?: string;
      language?: LanguageCode;
    }
  | { type: "error"; reason?: string; text?: string };

export type WorkflowStep = "upload" | "audit" | "plan" | "voice";

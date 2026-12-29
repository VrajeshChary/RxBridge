import { z } from "zod";
import {
  SAFETY_BANNER,
  type ChatRequest,
  type ChatResponse,
  type ConfirmRequest,
  type DemoScenarioListResponse,
  type FhirBundle,
  type HealthResponse,
  type HitlGateError,
  type LanguageCode,
  type NotVerifiedError,
  type QualityRejectError,
  type ScenarioId,
  type SessionState,
  type UpstreamAiError,
  type VoiceServerEvent,
  type WipeResponse,
} from "../types/rx";

/* ---------- Zod Boundary Schemas (strict mirror of contracts/openapi.json) ---------- */

const AppModeSchema = z.enum(["live", "demo"]);
const StorageBackendSchema = z.enum(["firestore", "sqlite"]);
const SessionStatusSchema = z.enum(["EXTRACTED", "VERIFIED", "WIPED"]);
const ScenarioIdSchema = z.enum(["scenario-a", "scenario-b", "scenario-c"]);
const LanguageCodeSchema = z.enum(["en", "te", "hi", "ta", "kn", "ml"]);

const DocumentTypeSchema = z.enum([
  "prescription",
  "blister_strip",
  "discharge_summary",
  "lab_report",
  "receipt",
  "non_medical",
  "unreadable",
]);

const DrugEntryStatusSchema = z.enum(["active", "cancelled_on_rx"]);

const Box2DSchema = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .readonly();

const FrequencyNormalizedSchema = z.enum([
  "OD",
  "BD",
  "TDS",
  "QID",
  "HS",
  "SOS",
  "PRN",
  "STAT",
  "WEEKLY",
  "TAPERING",
  "UNKNOWN",
]);

const TimingBucketSchema = z.enum([
  "SCHEDULED",
  "AS_NEEDED",
  "CONFIRM_TIMING",
  "WEEKLY",
  "TAPERING",
]);

const FoodRelationSchema = z.enum([
  "before_food",
  "after_food",
  "with_food",
  "any",
  "unknown",
]);

const RiskSeveritySchema = z.enum(["LOW", "MODERATE", "HIGH", "CRITICAL"]);

const RiskTypeSchema = z.enum([
  "DUPLICATE_MOLECULE",
  "OVERDOSE_THRESHOLD",
  "DRUG_INTERACTION",
  "CLASS_DUPLICATION",
  "FOOD_TIMING_CONFLICT",
  "HIGH_RISK_NTI",
  "HERBAL_OTC_INTERACTION",
  "WEEKLY_SCHEDULE_ALERT",
  "STRENGTH_MISMATCH",
  "BRAND_MISMATCH",
  "MISSING_DOSAGE",
  "AMBIGUOUS_TIMING",
  "ALLERGY_CAUTION",
]);

const StripMatchStatusSchema = z.enum([
  "MATCHED",
  "BRAND_SUBSTITUTION",
  "STRENGTH_MISMATCH",
  "DUPLICATE_STRIP",
  "UNPRESCRIBED_STRIP",
  "MISSING_STRIP",
  "EXPIRED_STRIP",
  "UNMATCHED_RX",
]);

const CitationSourceSchema = z.enum([
  "OpenFDA",
  "NLEM",
  "Google Search",
  "CDSCO",
  "Deterministic FDC Engine",
]);

const MappingSourceSchema = z.enum([
  "openfda",
  "google_search",
  "fdc_catalog",
  "rx_hint",
]);

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  mode: AppModeSchema,
  storage: StorageBackendSchema,
  version: z.string(),
  models: z.record(z.string(), z.string()).optional(),
});

export const DemoScenarioSummarySchema = z.object({
  id: ScenarioIdSchema,
  title: z.string(),
  subtitle: z.string(),
  description: z.string(),
  highlight_tag: z.string(),
  expected_gate: z.boolean(),
  expected_alert_type: z.string(),
  rx_image_url: z.string(),
  strip_image_url: z.string().nullable().optional(),
});

export const DemoScenarioListResponseSchema = z.object({
  scenarios: z.array(DemoScenarioSummarySchema),
});

const ComponentMoleculeSchema = z.object({
  generic_molecule: z.string(),
  strength_mg: z.number().nullable().optional(),
  unit: z.string(),
});

const ScheduleCountsSchema = z.object({
  morning: z.number(),
  afternoon: z.number(),
  night: z.number(),
  as_needed: z.boolean(),
  timing_bucket: TimingBucketSchema,
  food_relation: FoodRelationSchema,
  notes: z.string().nullable().optional(),
  taper_steps: z.array(z.string()).default([]),
  weekly_day_note: z.string().nullable().optional(),
  eye_ear_laterality: z.string().nullable().optional(),
});

const ExtractedDrugSchema = z.object({
  id: z.string(),
  brand_name: z.string(),
  generic_hint: z.string().nullable().optional(),
  dosage_strength: z.string().nullable().optional(),
  dosage_form: z.string().nullable().optional(),
  dose_unit: z.string().nullable().optional(),
  therapeutic_class: z.string().nullable().optional(),
  is_narrow_therapeutic_index: z.boolean().default(false),
  entry_status: DrugEntryStatusSchema.default("active"),
  frequency_raw: z.string().nullable().optional(),
  frequency_normalized: FrequencyNormalizedSchema.nullable().optional(),
  duration_days: z.number().nullable().optional(),
  schedule: ScheduleCountsSchema,
  box_2d: Box2DSchema,
  page_index: z.number(),
  source_image_url: z.string().nullable().optional(),
  confidence: z.number(),
  verified_by_human: z.boolean(),
  needs_review: z.boolean(),
  review_reasons: z.array(z.string()),
  component_molecules: z.array(ComponentMoleculeSchema),
});

const StripItemSchema = z.object({
  id: z.string(),
  brand_name: z.string(),
  generic_molecule: z.string().nullable().optional(),
  strength_label: z.string().nullable().optional(),
  strength_mg: z.number().nullable().optional(),
  dosage_form: z.string().nullable().optional(),
  batch_number: z.string().nullable().optional(),
  expiry_date: z.string().nullable().optional(),
  manufacturer: z.string().nullable().optional(),
  box_2d: Box2DSchema,
  source_image_url: z.string().nullable().optional(),
  confidence: z.number(),
  components: z.array(ComponentMoleculeSchema),
});

const QualityCheckSchema = z.object({
  passed: z.boolean(),
  is_blurry: z.boolean(),
  is_rotated: z.boolean(),
  is_non_medical: z.boolean(),
  laplacian_variance: z.number().nullable().optional(),
  resolution_ok: z.boolean(),
  issues: z.array(z.string()),
  retake_prompt: z.string().nullable().optional(),
  document_type: DocumentTypeSchema.nullable().optional(),
  rotation_applied_degrees: z.number().default(0),
});

const DedupMergedPairSchema = z.object({
  kept_drug_id: z.string(),
  dropped_label: z.string(),
  page_index: z.number(),
  reason: z.string(),
});

const DedupSummarySchema = z.object({
  pages_processed: z.number(),
  raw_items_found: z.number(),
  duplicates_merged: z.number(),
  merged_pairs: z.array(DedupMergedPairSchema),
});

const GenericMappingSchema = z.object({
  drug_id: z.string(),
  brand_name: z.string(),
  generic_molecule: z.string(),
  strength_mg: z.number().nullable().optional(),
  unit: z.string(),
  dose_multiplier_per_day: z.number().nullable().optional(),
  daily_dose_mg: z.number().nullable().optional(),
  is_fdc: z.boolean(),
  source: MappingSourceSchema,
});

const MoleculeLoadSchema = z.object({
  generic_molecule: z.string(),
  total_daily_mg: z.number(),
  max_safe_daily_mg: z.number().nullable().optional(),
  unit: z.string(),
  source_drugs: z.array(z.string()),
  exceeds_recommended_max: z.boolean(),
  ratio_to_max: z.number().nullable().optional(),
});

const RiskCitationSchema = z.object({
  title: z.string(),
  url: z.string(),
  source: CitationSourceSchema,
});

const RiskFlagSchema = z.object({
  id: z.string(),
  severity: RiskSeveritySchema,
  type: RiskTypeSchema,
  title: z.string(),
  details: z.string(),
  involved_drug_ids: z.array(z.string()),
  involved_molecules: z.array(z.string()),
  daily_load_mg: z.number().nullable().optional(),
  max_safe_daily_mg: z.number().nullable().optional(),
  citations: z.array(RiskCitationSchema),
  search_rendered_content: z.string().nullable().optional(),
  action_required: z.string(),
});

const StripMatchSchema = z.object({
  id: z.string(),
  status: StripMatchStatusSchema,
  rx_drug_id: z.string().nullable().optional(),
  strip_item_id: z.string().nullable().optional(),
  rx_brand_name: z.string().nullable().optional(),
  strip_brand_name: z.string().nullable().optional(),
  rx_strength: z.string().nullable().optional(),
  strip_strength: z.string().nullable().optional(),
  message: z.string(),
  severity: RiskSeveritySchema,
  action_required: z.string(),
});

const VerificationReportSchema = z.object({
  generic_mappings: z.array(GenericMappingSchema),
  molecule_loads: z.array(MoleculeLoadSchema),
  risk_flags: z.array(RiskFlagSchema),
  safety_banner: z.literal(SAFETY_BANNER),
  grounded_sources: z.array(RiskCitationSchema),
  search_rendered_content: z.string().nullable().optional(),
  verified_at: z.string(),
  engine_mode: AppModeSchema,
});

const ScheduleSlotItemSchema = z.object({
  drug_id: z.string(),
  brand_name: z.string(),
  dosage_strength: z.string().nullable().optional(),
  dose_count: z.number(),
  dose_unit: z.string().nullable().optional(),
  dosage_form: z.string().nullable().optional(),
  food_relation: FoodRelationSchema,
  has_risk_flag: z.boolean(),
  risk_severity: RiskSeveritySchema.nullable().optional(),
  notes: z.string().nullable().optional(),
  taper_steps: z.array(z.string()).default([]),
  weekly_day_note: z.string().nullable().optional(),
});

const ScheduleTimelineSchema = z.object({
  morning: z.array(ScheduleSlotItemSchema),
  afternoon: z.array(ScheduleSlotItemSchema),
  night: z.array(ScheduleSlotItemSchema),
  as_needed_or_confirm: z.array(ScheduleSlotItemSchema),
  weekly: z.array(ScheduleSlotItemSchema).default([]),
  tapering: z.array(ScheduleSlotItemSchema).default([]),
  cancelled: z.array(ScheduleSlotItemSchema).default([]),
});

const PipelineStageTimingSchema = z.object({
  stage: z.string(),
  label: z.string(),
  duration_ms: z.number(),
  status: z.string(),
  detail: z.string().nullable().optional(),
});

export const SessionStateSchema = z.object({
  session_id: z.string(),
  status: SessionStatusSchema,
  mode: AppModeSchema,
  ephemeral: z.boolean(),
  scenario_id: z.string().nullable().optional(),
  created_at: z.string(),
  confirmed_at: z.string().nullable().optional(),
  disclaimer: z.literal(SAFETY_BANNER),
  image_urls: z.array(z.string()),
  strip_image_urls: z.array(z.string()),
  quality_check: QualityCheckSchema,
  dedup_summary: DedupSummarySchema,
  extracted_drugs: z.array(ExtractedDrugSchema),
  strip_items: z.array(StripItemSchema),
  unconfirmed_item_ids: z.array(z.string()),
  verification: VerificationReportSchema.nullable().optional(),
  strip_matches: z.array(StripMatchSchema),
  schedule_timeline: ScheduleTimelineSchema,
  pipeline_telemetry: z.array(PipelineStageTimingSchema).default([]),
});

export const HitlGateErrorSchema = z.object({
  detail: z.string(),
  code: z.literal("HITL_CONFIRMATION_REQUIRED"),
  unconfirmed_item_ids: z.array(z.string()).min(1),
});

export const QualityRejectErrorSchema = z.object({
  detail: z.string(),
  code: z.literal("IMAGE_QUALITY_REJECTED"),
  quality_check: QualityCheckSchema,
  retake_prompt: z.string(),
});

export const NotVerifiedErrorSchema = z.object({
  detail: z.string(),
  code: z.literal("SESSION_NOT_VERIFIED"),
});

export const WipeResponseSchema = z.object({
  wiped: z.literal(true),
  session_id: z.string(),
});

export const ChatResponseSchema = z.object({
  session_id: z.string(),
  language: LanguageCodeSchema,
  reply: z.string(),
  cited_risk_ids: z.array(z.string()),
  cited_drug_ids: z.array(z.string()),
  citations: z.array(RiskCitationSchema),
  disclaimer: z.literal(SAFETY_BANNER),
  mode: AppModeSchema,
  tts_hint_lang: z.string(),
});

const FhirCodingSchema = z.object({
  system: z.string(),
  code: z.string().optional(),
  display: z.string(),
});

const FhirDosageInstructionSchema = z.object({
  text: z.string(),
  asNeededBoolean: z.boolean().optional(),
  timing: z.record(z.unknown()).optional(),
  doseAndRate: z.array(z.record(z.unknown())).optional(),
});

const FhirMedicationRequestSchema = z.object({
  resourceType: z.literal("MedicationRequest"),
  id: z.string(),
  status: z.literal("active"),
  intent: z.literal("order"),
  medicationCodeableConcept: z.object({
    text: z.string(),
    coding: z.array(FhirCodingSchema),
  }),
  subject: z.object({ reference: z.string() }),
  authoredOn: z.string(),
  dosageInstruction: z.array(FhirDosageInstructionSchema).min(1),
  note: z.array(z.object({ text: z.string() })).optional(),
});

export const FhirBundleSchema = z.object({
  resourceType: z.literal("Bundle"),
  id: z.string(),
  type: z.literal("collection"),
  timestamp: z.string(),
  meta: z.object({ profile: z.array(z.string()).optional() }).optional(),
  entry: z.array(
    z.object({
      fullUrl: z.string(),
      resource: FhirMedicationRequestSchema,
    }),
  ),
});

const VoiceServerEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    language: LanguageCodeSchema.optional(),
    text: z.string().optional(),
  }),
  z.object({
    type: z.literal("transcript"),
    text: z.string().optional(),
    language: LanguageCodeSchema.optional(),
  }),
  z.object({
    type: z.literal("model_transcript"),
    text: z.string().optional(),
    language: LanguageCodeSchema.optional(),
  }),
  z.object({
    type: z.literal("turn_complete"),
    text: z.string().optional(),
  }),
  z.object({
    type: z.literal("fallback_required"),
    reason: z.string().optional(),
    chat_endpoint: z.string().optional(),
    language: LanguageCodeSchema.optional(),
  }),
  z.object({
    type: z.literal("error"),
    reason: z.string().optional(),
    text: z.string().optional(),
  }),
]);

/* ---------- Typed API Error Classes ---------- */

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export class HitlGateApiError extends ApiRequestError {
  readonly payload: HitlGateError;

  constructor(payload: HitlGateError) {
    super(payload.detail, 409, payload.code);
    this.name = "HitlGateApiError";
    this.payload = payload;
  }
}

export class QualityRejectApiError extends ApiRequestError {
  readonly payload: QualityRejectError;

  constructor(payload: QualityRejectError) {
    super(payload.detail, 422, payload.code);
    this.name = "QualityRejectApiError";
    this.payload = payload;
  }
}

export const UpstreamAiErrorSchema = z.object({
  detail: z.string(),
  code: z.literal("UPSTREAM_AI_UNAVAILABLE"),
  retryable: z.boolean().default(true),
});

export class NotVerifiedApiError extends ApiRequestError {
  readonly payload: NotVerifiedError;

  constructor(payload: NotVerifiedError) {
    super(payload.detail, 409, payload.code);
    this.name = "NotVerifiedApiError";
    this.payload = payload;
  }
}

export class UpstreamAiApiError extends ApiRequestError {
  readonly payload: UpstreamAiError;

  constructor(payload: UpstreamAiError) {
    super(payload.detail, 503, payload.code);
    this.name = "UpstreamAiApiError";
    this.payload = payload;
  }
}

function throwIfUpstreamUnavailable(status: number, body: unknown, fallback: string): void {
  if (status === 503) {
    const parsed = UpstreamAiErrorSchema.safeParse(body);
    if (parsed.success) {
      throw new UpstreamAiApiError(parsed.data);
    }
    throw new UpstreamAiApiError({
      detail: extractErrorMessage(body, fallback),
      code: "UPSTREAM_AI_UNAVAILABLE",
      retryable: true,
    });
  }
}

/* ---------- Boundary Helper Functions ---------- */

async function readJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { detail: text };
  }
}

function extractErrorMessage(body: unknown, fallback: string): string {
  if (body !== null && typeof body === "object" && "detail" in body) {
    const detail = body.detail;
    if (typeof detail === "string" && detail.trim().length > 0) {
      return detail;
    }
  }
  return fallback;
}

function normalizeBaseUrl(path: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) {
    return path;
  }
  return path.startsWith("/") ? path : `/${path}`;
}

export function resolveAssetUrl(url: string): string {
  if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("data:")) {
    return url;
  }
  return url.startsWith("/") ? url : `/${url}`;
}

export function parseVoiceServerEvent(raw: string): VoiceServerEvent | null {
  try {
    const parsedJson: unknown = JSON.parse(raw);
    const result = VoiceServerEventSchema.safeParse(parsedJson);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function buildVoiceWsUrl(sessionId: string, lang: LanguageCode): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const encodedId = encodeURIComponent(sessionId);
  return `${protocol}//${window.location.host}/ws/voice/${encodedId}?lang=${encodeURIComponent(lang)}`;
}

/* ---------- Endpoint Functions ---------- */

export async function getHealth(): Promise<HealthResponse> {
  const res = await fetch(normalizeBaseUrl("/health"));
  const body = await readJsonSafe(res);
  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Health check failed."),
      res.status,
    );
  }
  return HealthResponseSchema.parse(body);
}

export async function listDemoScenarios(): Promise<DemoScenarioListResponse> {
  const res = await fetch(normalizeBaseUrl("/api/demo/scenarios"));
  const body = await readJsonSafe(res);
  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Unable to load demo scenarios."),
      res.status,
    );
  }
  return DemoScenarioListResponseSchema.parse(body);
}

export async function startDemoScenario(
  scenarioId: ScenarioId,
  ephemeral = false,
): Promise<SessionState> {
  const query = ephemeral ? "?ephemeral=true" : "";
  const res = await fetch(
    normalizeBaseUrl(`/api/demo/${encodeURIComponent(scenarioId)}${query}`),
    { method: "POST" },
  );
  const body = await readJsonSafe(res);
  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, `Unable to start ${scenarioId}.`),
      res.status,
    );
  }
  return SessionStateSchema.parse(body);
}

export interface ExtractPrescriptionParams {
  files: readonly File[];
  stripFiles?: readonly File[];
  ephemeral?: boolean;
}

export async function extractPrescription(
  params: ExtractPrescriptionParams,
): Promise<SessionState> {
  const formData = new FormData();
  for (const file of params.files) {
    formData.append("files", file);
  }
  for (const stripFile of params.stripFiles ?? []) {
    formData.append("strip_files", stripFile);
  }
  formData.append("ephemeral", params.ephemeral ? "true" : "false");

  const res = await fetch(normalizeBaseUrl("/api/prescriptions/extract"), {
    method: "POST",
    body: formData,
  });
  const body = await readJsonSafe(res);

  if (res.status === 422) {
    const parsedReject = QualityRejectErrorSchema.safeParse(body);
    if (parsedReject.success) {
      throw new QualityRejectApiError(parsedReject.data);
    }
    throw new ApiRequestError(
      extractErrorMessage(
        body,
        "The uploaded image did not pass clarity checks. Please retake the photo.",
      ),
      422,
      "IMAGE_QUALITY_REJECTED",
    );
  }

  throwIfUpstreamUnavailable(
    res.status,
    body,
    "The AI service is temporarily unavailable. Please retry.",
  );

  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Prescription extraction failed."),
      res.status,
    );
  }

  return SessionStateSchema.parse(body);
}

export async function uploadBlisterStrips(
  sessionId: string,
  stripFiles: readonly File[],
): Promise<SessionState> {
  const formData = new FormData();
  for (const file of stripFiles) {
    formData.append("strip_files", file);
  }

  const res = await fetch(
    normalizeBaseUrl(`/api/prescriptions/${encodeURIComponent(sessionId)}/strips`),
    {
      method: "POST",
      body: formData,
    },
  );
  const body = await readJsonSafe(res);

  if (res.status === 422) {
    const parsedReject = QualityRejectErrorSchema.safeParse(body);
    if (parsedReject.success) {
      throw new QualityRejectApiError(parsedReject.data);
    }
  }

  throwIfUpstreamUnavailable(
    res.status,
    body,
    "The AI service is temporarily unavailable. Please retry.",
  );

  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Blister strip upload failed."),
      res.status,
    );
  }

  return SessionStateSchema.parse(body);
}

export async function getSession(sessionId: string): Promise<SessionState> {
  const res = await fetch(
    normalizeBaseUrl(`/api/prescriptions/${encodeURIComponent(sessionId)}`),
  );
  const body = await readJsonSafe(res);
  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Session not found or already wiped."),
      res.status,
    );
  }
  return SessionStateSchema.parse(body);
}

export async function confirmPrescription(
  sessionId: string,
  payload: ConfirmRequest,
): Promise<SessionState> {
  const res = await fetch(
    normalizeBaseUrl(`/api/prescriptions/${encodeURIComponent(sessionId)}/confirm`),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const body = await readJsonSafe(res);

  if (res.status === 409) {
    const parsedGate = HitlGateErrorSchema.safeParse(body);
    if (parsedGate.success) {
      throw new HitlGateApiError(parsedGate.data);
    }
    throw new ApiRequestError(
      extractErrorMessage(
        body,
        "Confirm all flagged medications before safety verification.",
      ),
      409,
      "HITL_CONFIRMATION_REQUIRED",
    );
  }

  throwIfUpstreamUnavailable(
    res.status,
    body,
    "Safety verification service is temporarily unavailable. Please retry.",
  );

  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Safety verification failed."),
      res.status,
    );
  }

  return SessionStateSchema.parse(body);
}

export async function exportFhirBundle(sessionId: string): Promise<FhirBundle> {
  const res = await fetch(
    normalizeBaseUrl(`/api/prescriptions/${encodeURIComponent(sessionId)}/fhir`),
  );
  const body = await readJsonSafe(res);

  if (res.status === 409) {
    const parsed = NotVerifiedErrorSchema.safeParse(body);
    if (parsed.success) {
      throw new NotVerifiedApiError(parsed.data);
    }
  }

  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Unable to export FHIR R4 bundle."),
      res.status,
    );
  }

  return FhirBundleSchema.parse(body);
}

export async function wipeSession(sessionId: string): Promise<WipeResponse> {
  const res = await fetch(
    normalizeBaseUrl(`/api/prescriptions/${encodeURIComponent(sessionId)}`),
    { method: "DELETE" },
  );
  const body = await readJsonSafe(res);
  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Unable to wipe patient session data."),
      res.status,
    );
  }
  return WipeResponseSchema.parse(body);
}

export function wipeSessionKeepalive(sessionId: string): void {
  try {
    void fetch(
      normalizeBaseUrl(`/api/prescriptions/${encodeURIComponent(sessionId)}`),
      { method: "DELETE", keepalive: true },
    );
  } catch {
    // Ignore unload network errors; server TTL still cleans ephemeral sessions.
  }
}

export async function sendChatMessage(
  sessionId: string,
  payload: ChatRequest,
): Promise<ChatResponse> {
  const res = await fetch(
    normalizeBaseUrl(`/api/chat/${encodeURIComponent(sessionId)}`),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const body = await readJsonSafe(res);
  throwIfUpstreamUnavailable(
    res.status,
    body,
    "Chat guidance service is temporarily unavailable. Please retry.",
  );

  if (!res.ok) {
    throw new ApiRequestError(
      extractErrorMessage(body, "Unable to fetch grounded answer."),
      res.status,
    );
  }
  return ChatResponseSchema.parse(body);
}

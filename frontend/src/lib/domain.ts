import type {
  Box2D,
  DocumentType,
  ExtractedDrug,
  FoodRelation,
  FrequencyNormalized,
  LanguageCode,
  RiskFlag,
  RiskSeverity,
  ScenarioId,
  ScheduleSlotItem,
  SessionState,
  StripMatchStatus,
  TimingBucket,
} from "../types/rx";

export const HITL_CONFIDENCE_THRESHOLD = 0.85;

export interface SvgRectCoords {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PercentBox {
  top: string;
  left: string;
  height: string;
  width: string;
}

function clamp1000(value: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1000, value));
}

export function boxToSvgRect(box: Box2D): SvgRectCoords {
  const [rawYmin, rawXmin, rawYmax, rawXmax] = box;
  const ymin = clamp1000(rawYmin);
  const xmin = clamp1000(rawXmin);
  const ymax = Math.max(ymin + 1, clamp1000(rawYmax));
  const xmax = Math.max(xmin + 1, clamp1000(rawXmax));
  return {
    x: xmin,
    y: ymin,
    width: xmax - xmin,
    height: ymax - ymin,
  };
}

export function boxToPercent(box: Box2D): PercentBox {
  const rect = boxToSvgRect(box);
  return {
    top: `${rect.y / 10}%`,
    left: `${rect.x / 10}%`,
    height: `${rect.height / 10}%`,
    width: `${rect.width / 10}%`,
  };
}

const AS_NEEDED_PATTERNS = /\b(sos|prn|as\s*needed|when\s*required|if\s*pain|if\s*fever)\b/i;

export function isAsNeededDrug(drug: ExtractedDrug): boolean {
  if (drug.schedule.as_needed) {
    return true;
  }
  if (
    drug.schedule.timing_bucket === "AS_NEEDED" ||
    drug.schedule.timing_bucket === "CONFIRM_TIMING"
  ) {
    return true;
  }
  if (
    drug.frequency_normalized === "SOS" ||
    drug.frequency_normalized === "PRN" ||
    drug.frequency_normalized === "UNKNOWN"
  ) {
    return true;
  }
  const raw = drug.frequency_raw?.trim() ?? "";
  if (raw.length === 0) {
    return true;
  }
  return AS_NEEDED_PATTERNS.test(raw);
}

export function isCancelledDrug(drug: ExtractedDrug): boolean {
  return drug.entry_status === "cancelled_on_rx";
}

/**
 * Mirrors INV-01 rules from docs/EDGE_CASES.md.
 * Returns true if the item must be explicitly confirmed by a human reviewer.
 * Cancelled/struck-through prescription lines are excluded from gating.
 */
export function drugRequiresHitlReview(drug: ExtractedDrug): boolean {
  if (isCancelledDrug(drug)) {
    return false;
  }
  if (drug.confidence < HITL_CONFIDENCE_THRESHOLD) {
    return true;
  }
  const strength = drug.dosage_strength?.trim() ?? "";
  const freqRaw = drug.frequency_raw?.trim() ?? "";
  if (strength.length === 0 || freqRaw.length === 0) {
    return true;
  }
  if (
    drug.frequency_normalized === null ||
    drug.frequency_normalized === undefined ||
    drug.frequency_normalized === "UNKNOWN"
  ) {
    return true;
  }
  return drug.needs_review;
}

export function getUnconfirmedFlaggedIds(drugs: readonly ExtractedDrug[]): string[] {
  return drugs
    .filter(
      (drug) =>
        !isCancelledDrug(drug) &&
        drugRequiresHitlReview(drug) &&
        !drug.verified_by_human,
    )
    .map((drug) => drug.id);
}

export function inferFrequencyNormalized(rawInput: string): FrequencyNormalized {
  const raw = rawInput.trim().toUpperCase();
  if (raw.length === 0) return "UNKNOWN";
  if (/\b(TAPER|TAPERING)\b/.test(raw)) return "TAPERING";
  if (/\b(SOS|AS NEEDED|WHEN REQUIRED|IF PAIN|IF FEVER)\b/.test(raw)) return "SOS";
  if (/\bPRN\b/.test(raw)) return "PRN";
  if (/\b(OD|ONCE DAILY|ONCE A DAY|1-0-0|0-0-1|0-1-0)\b/.test(raw)) return "OD";
  if (/\b(BD|BID|TWICE DAILY|1-0-1|1-1-0|0-1-1)\b/.test(raw)) return "BD";
  if (/\b(TDS|TID|THRICE DAILY|THREE TIMES|1-1-1)\b/.test(raw)) return "TDS";
  if (/\b(QID|FOUR TIMES|1-1-1-1)\b/.test(raw)) return "QID";
  if (/\b(HS|BEDTIME|AT NIGHT)\b/.test(raw)) return "HS";
  if (/\bSTAT\b/.test(raw)) return "STAT";
  if (/\bWEEKLY\b/.test(raw)) return "WEEKLY";
  return "UNKNOWN";
}

export function applyFrequencyEdit(
  drug: ExtractedDrug,
  newFrequencyRaw: string,
): ExtractedDrug {
  const normalized = inferFrequencyNormalized(newFrequencyRaw);
  const compact = newFrequencyRaw.trim().toUpperCase();

  let morning = drug.schedule.morning;
  let afternoon = drug.schedule.afternoon;
  let night = drug.schedule.night;
  let asNeeded = false;
  let timingBucket: TimingBucket = "SCHEDULED";

  if (normalized === "SOS" || normalized === "PRN") {
    morning = 0;
    afternoon = 0;
    night = 0;
    asNeeded = true;
    timingBucket = "AS_NEEDED";
  } else if (normalized === "UNKNOWN") {
    morning = 0;
    afternoon = 0;
    night = 0;
    asNeeded = false;
    timingBucket = "CONFIRM_TIMING";
  } else if (compact === "1-0-0") {
    morning = 1;
    afternoon = 0;
    night = 0;
  } else if (compact === "0-1-0") {
    morning = 0;
    afternoon = 1;
    night = 0;
  } else if (compact === "0-0-1" || normalized === "HS") {
    morning = 0;
    afternoon = 0;
    night = 1;
  } else if (normalized === "OD") {
    morning = 1;
    afternoon = 0;
    night = 0;
  } else if (normalized === "BD") {
    morning = 1;
    afternoon = 0;
    night = 1;
  } else if (normalized === "TDS") {
    morning = 1;
    afternoon = 1;
    night = 1;
  } else if (normalized === "QID") {
    morning = 1;
    afternoon = 2;
    night = 1;
  }

  return {
    ...drug,
    frequency_raw: newFrequencyRaw,
    frequency_normalized: normalized,
    verified_by_human: false,
    schedule: {
      ...drug.schedule,
      morning,
      afternoon,
      night,
      as_needed: asNeeded,
      timing_bucket: timingBucket,
    },
  };
}

export function formatFoodRelation(rel: FoodRelation): string {
  switch (rel) {
    case "before_food":
      return "Before food (AC)";
    case "after_food":
      return "After food (PC)";
    case "with_food":
      return "With food";
    case "any":
      return "With or without food";
    case "unknown":
      return "Confirm meal timing";
    default: {
      const _exhaustive: never = rel;
      return _exhaustive;
    }
  }
}

export function formatFoodShort(rel: FoodRelation): string {
  switch (rel) {
    case "before_food":
      return "Before food";
    case "after_food":
      return "After food";
    case "with_food":
      return "With food";
    case "any":
      return "Any time";
    case "unknown":
      return "Confirm timing";
    default: {
      const _exhaustive: never = rel;
      return _exhaustive;
    }
  }
}

export function formatDocumentType(docType: DocumentType): string {
  switch (docType) {
    case "prescription":
      return "Prescription";
    case "blister_strip":
      return "Blister strip";
    case "discharge_summary":
      return "Discharge summary";
    case "lab_report":
      return "Lab report (not a prescription)";
    case "receipt":
      return "Billing receipt (not a prescription)";
    case "non_medical":
      return "Non-medical image";
    case "unreadable":
      return "Unreadable image";
    default: {
      const _exhaustive: never = docType;
      return _exhaustive;
    }
  }
}

export function formatSlotDose(
  item: ScheduleSlotItem,
  isAsNeeded = false,
): string {
  if (isAsNeeded) return "PRN / Confirm";
  const rawUnit = item.dose_unit?.trim();
  if (rawUnit && rawUnit.length > 0 && rawUnit.toLowerCase() !== "mg" && rawUnit.toLowerCase() !== "mcg") {
    return `${item.dose_count} ${rawUnit}`;
  }
  const form = item.dosage_form?.trim().toLowerCase() ?? "";
  if (form.includes("drop")) {
    return `${item.dose_count} ${item.dose_count === 1 ? "drop" : "drops"}`;
  }
  if (form.includes("inhaler") || form.includes("puff")) {
    return `${item.dose_count} ${item.dose_count === 1 ? "puff" : "puffs"}`;
  }
  if (form.includes("syrup") || form.includes("suspension") || form.includes("liquid")) {
    return `${item.dose_count} ml`;
  }
  if (form.includes("capsule")) {
    return `${item.dose_count} ${item.dose_count === 1 ? "capsule" : "capsules"}`;
  }
  return `${item.dose_count} ${item.dose_count === 1 ? "tablet" : "tablets"}`;
}

export function formatStripStatus(status: StripMatchStatus): string {
  switch (status) {
    case "MATCHED":
      return "VERIFIED MATCH";
    case "BRAND_SUBSTITUTION":
      return "BRAND SUBSTITUTION (SAME MOLECULE)";
    case "STRENGTH_MISMATCH":
      return "STRENGTH MISMATCH";
    case "DUPLICATE_STRIP":
      return "DUPLICATE ACTIVE INGREDIENT";
    case "UNPRESCRIBED_STRIP":
      return "UNLISTED EXTRA STRIP";
    case "MISSING_STRIP":
      return "MISSING STRIP";
    case "EXPIRED_STRIP":
      return "EXPIRED STRIP";
    case "UNMATCHED_RX":
      return "UNMATCHED RX";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export function isCriticalSeverity(severity: RiskSeverity): boolean {
  switch (severity) {
    case "CRITICAL":
    case "HIGH":
      return true;
    case "MODERATE":
    case "LOW":
      return false;
    default: {
      const _exhaustive: never = severity;
      return _exhaustive;
    }
  }
}

export function formatTimingBucket(bucket: TimingBucket): string {
  switch (bucket) {
    case "SCHEDULED":
      return "Scheduled daily";
    case "WEEKLY":
      return "Weekly schedule";
    case "TAPERING":
      return "Tapering regimen";
    case "AS_NEEDED":
      return "As Needed / Confirm Timing";
    case "CONFIRM_TIMING":
      return "As Needed / Confirm Timing";
    default: {
      const _exhaustive: never = bucket;
      return _exhaustive;
    }
  }
}

export function getLanguageMeta(lang: LanguageCode): {
  code: LanguageCode;
  nativeLabel: string;
  englishLabel: string;
  ttsLocale: string;
  placeholder: string;
  quickAsks: readonly string[];
} {
  switch (lang) {
    case "en":
      return {
        code: "en",
        nativeLabel: "English",
        englishLabel: "English",
        ttsLocale: "en-IN",
        placeholder: "Ask about your verified schedule, active ingredients, or safety alerts...",
        quickAsks: [
          "Which medicines contain paracetamol?",
          "Can I take these tablets together?",
          "Which medicines should I take before food?",
          "Summarize my daily schedule.",
        ],
      };
    case "te":
      return {
        code: "te",
        nativeLabel: "తెలుగు",
        englishLabel: "Telugu",
        ttsLocale: "te-IN",
        placeholder: "Telugu or Tenglish lo adagandi (e.g., Ee tablets kalipi vesukovacha?)...",
        quickAsks: [
          "Ee tablets kalipi vesukovacha?",
          "Dolo and Calpol kalisi vesukovacha?",
          "Breakfast mundu eh tablet vesukovali?",
          "Naa safety alerts Telugu lo cheppandi.",
        ],
      };
    case "hi":
      return {
        code: "hi",
        nativeLabel: "हिन्दी",
        englishLabel: "Hindi",
        ttsLocale: "hi-IN",
        placeholder: "Hindi ya Hinglish mein poochhein (e.g., Kya main yeh khali pet le sakta hoon?)...",
        quickAsks: [
          "Kya main yeh khali pet le sakta hoon?",
          "Kya main Dolo aur Calpol saath le sakta hoon?",
          "Mera subah aur raat ka schedule batayein.",
          "Strip mismatch ka matlab kya hai?",
        ],
      };
    case "ta":
      return {
        code: "ta",
        nativeLabel: "தமிழ்",
        englishLabel: "Tamil",
        ttsLocale: "ta-IN",
        placeholder: "Tamil or Tanglish-il kelungal...",
        quickAsks: [
          "Idhai saapittapin edukkanuma?",
          "Indha tablets serthu edukkalaama?",
          "Duplicate medicine alert explain pannunga.",
          "En kaalai, iravu schedule sollunga.",
        ],
      };
    case "kn":
      return {
        code: "kn",
        nativeLabel: "ಕನ್ನಡ",
        englishLabel: "Kannada",
        ttsLocale: "kn-IN",
        placeholder: "Kannada athava Kanglish alli keli...",
        quickAsks: [
          "Ee maatregalannu jotege tegedukollabahuda?",
          "Ootada modalu yaava maatre tegedukollabeku?",
          "Duplicate medicine alert vivarisi.",
          "Nanna dina schedule heli.",
        ],
      };
    case "ml":
      return {
        code: "ml",
        nativeLabel: "മലയാളം",
        englishLabel: "Malayalam",
        ttsLocale: "ml-IN",
        placeholder: "Malayalam athava Manglish-il chodikku...",
        quickAsks: [
          "Ee gulikakal orumichu kazhikkamo?",
          "Bhakshanathinu munpu ethu gulika?",
          "Duplicate medicine alert vishadamaakku.",
          "Ente daily schedule parayoo.",
        ],
      };
    default: {
      const _exhaustive: never = lang;
      return _exhaustive;
    }
  }
}

export const DEMO_SCENARIO_LABELS: Record<
  ScenarioId,
  { shortTitle: string; chipTitle: string; tag: string; blurb: string }
> = {
  "scenario-a": {
    shortTitle: "Polypharmacy",
    chipTitle: "Paracetamol Overlap",
    tag: "Duplicate Ingredient",
    blurb:
      "Dolo 650, Calpol 500, and Combiflam prescribed together — detects 3,775 mg/day combined Paracetamol against the 4,000 mg adult limit.",
  },
  "scenario-b": {
    shortTitle: "Handwriting",
    chipTitle: "Unclear Entry",
    tag: "Handwriting Review",
    blurb:
      "Faint Augmentin 625 entry requiring confirmation before safety checks run, plus as-needed fever medication.",
  },
  "scenario-c": {
    shortTitle: "Pharmacy Audit",
    chipTitle: "Strip Mismatch",
    tag: "Dispensing Check",
    blurb:
      "Compares prescribed Metformin 500 mg against a dispensed Glycomet 1000 SR strip to catch double-strength errors.",
  },
};

export function extractSafeSearchLinks(
  renderedHtml: string | null | undefined,
): Array<{ label: string; url: string }> {
  if (!renderedHtml) return [];
  const results: Array<{ label: string; url: string }> = [];
  const anchorRegex = /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null = anchorRegex.exec(renderedHtml);
  while (match !== null) {
    const url = match[1] ?? "";
    const rawLabel = (match[2] ?? "").replace(/<[^>]+>/g, "").trim();
    if (url.startsWith("https://") || url.startsWith("http://")) {
      results.push({ label: rawLabel || url, url });
    }
    match = anchorRegex.exec(renderedHtml);
  }
  return results;
}

export function sortRisksBySeverity(flags: readonly RiskFlag[]): RiskFlag[] {
  const rank: Record<RiskSeverity, number> = {
    CRITICAL: 0,
    HIGH: 1,
    MODERATE: 2,
    LOW: 3,
  };
  return [...flags].sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export function getHighestRiskForDrug(
  drugId: string,
  session: SessionState,
): RiskSeverity | null {
  const flags = session.verification?.risk_flags ?? [];
  const matching = flags.filter((f) => f.involved_drug_ids.includes(drugId));
  if (matching.length === 0) return null;
  return sortRisksBySeverity(matching)[0]?.severity ?? null;
}

export function isValidExternalUrl(url: string): boolean {
  return url.startsWith("https://") || url.startsWith("http://");
}

export function formatConfidencePercent(confidence: number): string {
  return `${Math.round(Math.max(0, Math.min(1, confidence)) * 100)}%`;
}

export function formatIsoTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function buildCaregiverSummaryText(session: SessionState): string {
  const lines: string[] = [];
  lines.push("RxBridge AI Caregiver Summary");
  lines.push("Verify with Doctor or Pharmacist");
  lines.push("");

  const formatSlot = (
    heading: string,
    items: SessionState["schedule_timeline"]["morning"],
    isAsNeeded = false,
  ) => {
    lines.push(`${heading}:`);
    if (items.length === 0) {
      lines.push("  - None");
      return;
    }
    for (const item of items) {
      const strength = item.dosage_strength ? ` (${item.dosage_strength})` : "";
      const dose = isAsNeeded
        ? "As needed / confirm timing"
        : `${item.dose_count} ${item.dose_count === 1 ? "tablet" : "tablets"}`;
      const food = formatFoodShort(item.food_relation);
      const alertMark = item.has_risk_flag ? " [Safety alert]" : "";
      lines.push(`  - ${item.brand_name}${strength}: ${dose}, ${food}${alertMark}`);
    }
  };

  formatSlot("Morning", session.schedule_timeline.morning);
  formatSlot("Afternoon", session.schedule_timeline.afternoon);
  formatSlot("Night", session.schedule_timeline.night);
  formatSlot(
    "As Needed / Confirm Timing",
    session.schedule_timeline.as_needed_or_confirm,
    true,
  );

  const flags = session.verification?.risk_flags ?? [];
  if (flags.length > 0) {
    lines.push("");
    lines.push("Safety Alerts:");
    for (const flag of sortRisksBySeverity(flags)) {
      lines.push(`  - [${flag.severity}] ${flag.title}`);
      lines.push(`    ${flag.action_required}`);
    }
  }

  if (session.strip_matches.length > 0) {
    const flaggedStrips = session.strip_matches.filter((m) => m.status !== "MATCHED");
    if (flaggedStrips.length > 0) {
      lines.push("");
      lines.push("Blister Strip Warnings:");
      for (const sm of flaggedStrips) {
        lines.push(`  - [${formatStripStatus(sm.status)}] ${sm.message}`);
      }
    }
  }

  lines.push("");
  lines.push("Note: Verify with Doctor or Pharmacist before giving or changing any dose.");
  return lines.join("\n");
}

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Printer,
  ShieldAlert,
  Utensils,
  X,
} from "lucide-react";
import {
  SAFETY_BANNER,
  type FhirBundle,
  type FoodRelation,
  type GenericMapping,
  type MoleculeLoad,
  type RiskFlag,
  type ScheduleSlotItem,
  type SessionState,
  type StripMatch,
} from "../types/rx";
import {
  buildCaregiverSummaryText,
  extractSafeSearchLinks,
  formatFoodShort,
  formatIsoTime,
  formatSlotDose,
  formatStripStatus,
  isCriticalSeverity,
  isValidExternalUrl,
  sortRisksBySeverity,
} from "../lib/domain";
import {
  SPRING_SNAPPY,
  STAGGER_CONTAINER,
  STAGGER_ITEM,
  SWISS_EASE,
} from "../lib/motion";
import { AnimatedNumber } from "./AnimatedNumber";
import { PipelineTrace } from "./PipelineTrace";

export interface CarePlanProps {
  session: SessionState;
  isExportingFhir: boolean;
  fhirError: string | null;
  onExportFhir: () => Promise<FhirBundle | null>;
  onOpenVoiceGuide: () => void;
}

type ScheduleFilter = "all" | "morning" | "afternoon" | "night" | "as_needed";

const SCHEDULE_FILTERS: ReadonlyArray<{ id: ScheduleFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "morning", label: "Morning" },
  { id: "afternoon", label: "Afternoon" },
  { id: "night", label: "Evening / Night" },
  { id: "as_needed", label: "As Needed" },
];

function FoodBadgeIcon({ relation }: { relation: FoodRelation }) {
  if (relation === "before_food") {
    return (
      <span className="inline-flex items-center gap-1 border border-border bg-canvas px-1.5 py-0.5 text-[0.7rem] font-medium text-ink-muted">
        <Utensils className="h-3 w-3 text-amber" aria-hidden="true" />
        <span>Before food</span>
      </span>
    );
  }
  if (relation === "after_food" || relation === "with_food") {
    return (
      <span className="inline-flex items-center gap-1 border border-border bg-canvas px-1.5 py-0.5 text-[0.7rem] font-medium text-ink-muted">
        <Utensils className="h-3 w-3 text-teal" aria-hidden="true" />
        <span>{formatFoodShort(relation)}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 border border-border bg-canvas px-1.5 py-0.5 text-[0.7rem] font-medium text-ink-subtle">
      <span>{formatFoodShort(relation)}</span>
    </span>
  );
}

function TimelineSlot({
  title,
  subtitle,
  items,
  isAsNeeded,
  hiddenOnScreen = false,
}: {
  title: string;
  subtitle: string;
  items: readonly ScheduleSlotItem[];
  isAsNeeded?: boolean;
  hiddenOnScreen?: boolean;
}) {
  return (
    <motion.div
      variants={STAGGER_ITEM}
      data-testid={`timeline-slot-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
      className={`print-card flex-col border p-4 transition-colors duration-150 ${
        hiddenOnScreen ? "hidden print:flex" : "flex"
      } ${
        isAsNeeded
          ? "border-amber-border/75 bg-amber-fill/20"
          : "border-border bg-canvas hover:border-teal"
      }`}
    >
      <div className="mb-3 border-b border-border pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[0.94rem] font-semibold text-ink">{title}</h3>
          <span className="font-mono text-[0.72rem] font-semibold tabular-nums text-ink-subtle">
            {items.length}
          </span>
        </div>
        <p className="mt-0.5 text-[0.74rem] text-ink-subtle">{subtitle}</p>
      </div>

      {items.length === 0 ? (
        <p className="py-3 text-[0.8rem] text-ink-subtle">
          No medicines scheduled
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((item) => {
            const isHighRisk =
              item.has_risk_flag &&
              (item.risk_severity === "CRITICAL" ||
                item.risk_severity === "HIGH");
            return (
              <li
                key={`${title}-${item.drug_id}`}
                className="py-2.5 first:pt-0 last:pb-0"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[0.88rem] font-semibold text-ink">
                      {item.brand_name}
                    </p>
                    {item.dosage_strength && (
                      <p className="font-mono text-[0.75rem] tabular-nums text-ink-subtle">
                        {item.dosage_strength}
                      </p>
                    )}
                  </div>
                  <span
                    className={`shrink-0 px-2 py-0.5 font-mono text-[0.72rem] font-semibold tabular-nums ${
                      isAsNeeded
                        ? "bg-amber-fill text-amber"
                        : "bg-surface-muted text-ink"
                    }`}
                  >
                    {formatSlotDose(item, isAsNeeded)}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <FoodBadgeIcon relation={item.food_relation} />
                  {item.has_risk_flag && (
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 font-mono text-[0.68rem] font-semibold uppercase ${
                        isHighRisk
                          ? "bg-crimson-fill text-crimson"
                          : "bg-amber-fill text-amber"
                      }`}
                    >
                      Alert
                    </span>
                  )}
                </div>
                {item.notes && (
                  <p className="mt-1 text-[0.74rem] text-ink-muted">
                    {item.notes}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </motion.div>
  );
}

function RiskAlertCard({
  flag,
  genericMappings,
  moleculeLoads,
}: {
  flag: RiskFlag;
  genericMappings: readonly GenericMapping[];
  moleculeLoads: readonly MoleculeLoad[];
}) {
  const [expanded, setExpanded] = useState(false);
  const critical = isCriticalSeverity(flag.severity);
  const searchLinks = extractSafeSearchLinks(flag.search_rendered_content);

  const normalizedMols = new Set(
    flag.involved_molecules.map((m) => m.trim().toLowerCase()),
  );
  const moleculeOnlyMappings = genericMappings.filter((m) =>
    normalizedMols.has(m.generic_molecule.trim().toLowerCase()),
  );
  const matchingMappings =
    normalizedMols.size > 0 && moleculeOnlyMappings.length > 0
      ? moleculeOnlyMappings
      : genericMappings.filter((m) => flag.involved_drug_ids.includes(m.drug_id));
  const matchingLoads = moleculeLoads.filter((l) =>
    normalizedMols.has(l.generic_molecule.trim().toLowerCase()),
  );
  const hasDoseMath =
    matchingMappings.length > 0 || matchingLoads.length > 0;

  return (
    <motion.article
      variants={STAGGER_ITEM}
      data-testid={`risk-flag-${flag.id}`}
      className={`print-card border p-5 ${
        critical
          ? "border-crimson-border/75 bg-crimson-fill/40"
          : "border-amber-border/80 bg-amber-fill/40"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center ${
              critical ? "bg-crimson text-canvas" : "bg-amber text-canvas"
            }`}
          >
            {critical ? (
              <AlertOctagon className="h-5 w-5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            )}
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-2 py-0.5 font-mono text-[0.68rem] font-bold uppercase tracking-wider ${
                  critical
                    ? "bg-crimson text-canvas"
                    : "bg-amber text-canvas"
                }`}
              >
                {flag.severity}
              </span>
              <span className="font-mono text-[0.7rem] font-medium uppercase tracking-wider text-ink-subtle">
                {flag.type.replace(/_/g, " ")}
              </span>
            </div>
            <h3 className="mt-1.5 text-[1.04rem] font-semibold tracking-[-0.01em] text-ink">
              {flag.title}
            </h3>
          </div>
        </div>

        {flag.daily_load_mg !== null && flag.daily_load_mg !== undefined && (
          <div className="border border-border bg-canvas px-3 py-1.5 text-right">
            <p className="font-mono text-[0.65rem] font-medium uppercase tracking-wider text-ink-subtle">
              Combined daily load
            </p>
            <p
              className={`font-mono text-[0.95rem] font-bold tabular-nums ${
                critical ? "text-crimson" : "text-amber"
              }`}
            >
              {Math.round(flag.daily_load_mg).toLocaleString("en-US")} mg
              {flag.max_safe_daily_mg
                ? ` / ${Math.round(flag.max_safe_daily_mg).toLocaleString("en-US")} mg`
                : ""}
            </p>
          </div>
        )}
      </div>

      <p className="mt-3 text-[0.9rem] leading-relaxed text-ink">
        {flag.details}
      </p>

      {flag.involved_molecules.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[0.76rem]">
          <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
            Active molecules:
          </span>
          {flag.involved_molecules.map((mol) => (
            <span
              key={mol}
              className="border border-border bg-canvas px-2 py-0.5 font-medium text-ink"
            >
              {mol}
            </span>
          ))}
        </div>
      )}

      {/* Mandatory clinical action notice */}
      <div className="mt-3 border border-border bg-canvas/90 px-3 py-2 text-[0.82rem] font-medium text-ink">
        Action: {flag.action_required}
      </div>

      {/* Citations & safe Google Search links */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
          Sources:
        </span>
        {flag.citations.map((citation, idx) =>
          isValidExternalUrl(citation.url) ? (
            <a
              key={`${citation.title}-${idx}`}
              href={citation.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 border border-border-strong bg-canvas px-2.5 py-0.5 text-[0.74rem] font-medium text-ink transition-colors duration-150 hover:border-teal hover:text-teal-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
            >
              <span>
                {citation.source}: {citation.title}
              </span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : (
            <span
              key={`${citation.title}-${idx}`}
              className="inline-flex items-center border border-border-strong bg-canvas px-2.5 py-0.5 text-[0.74rem] font-medium text-ink"
            >
              {citation.source}: {citation.title}
            </span>
          ),
        )}
        {searchLinks.map((link) => (
          <a
            key={link.url}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 border border-teal/35 bg-teal-tint px-2.5 py-0.5 text-[0.74rem] font-medium text-teal-dark transition-colors duration-150 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
          >
            <span>{link.label}</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        ))}

        {hasDoseMath && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            data-testid={`dose-math-toggle-${flag.id}`}
            className="no-print ml-auto inline-flex items-center gap-1 border border-border-strong bg-canvas px-2.5 py-1 text-[0.74rem] font-semibold text-ink transition-all duration-150 hover:border-teal hover:text-teal-dark active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
          >
            <span>{expanded ? "Hide dose math" : "View dose math"}</span>
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      {/* Expandable Active-Molecule Dose Math & Citations Drawer (INV-02, INV-03) */}
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="dose-math-drawer"
            data-testid={`dose-math-drawer-${flag.id}`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.28, ease: SWISS_EASE }}
            className="overflow-hidden"
          >
            <div className="mt-3 border border-border bg-canvas p-4">
              <p className="mb-2 font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
                Active molecule dose math
              </p>

              {/* Exact combined formula line */}
              {matchingLoads.map((load) => {
                const targetMol = load.generic_molecule.trim().toLowerCase();
                const molTerms = matchingMappings
                  .filter(
                    (m) => m.generic_molecule.trim().toLowerCase() === targetMol,
                  )
                  .map((m) => {
                    const mult = m.dose_multiplier_per_day;
                    return mult !== null && mult !== undefined && mult > 0
                      ? `${m.brand_name} x${mult}`
                      : m.brand_name;
                  });
                const lhs =
                  molTerms.length > 0
                    ? molTerms.join(" + ")
                    : load.source_drugs.join(" + ");
                const totalText = `${Math.round(load.total_daily_mg).toLocaleString("en-US")} ${load.unit}`;
                const ceilingText = load.max_safe_daily_mg
                  ? ` / ${Math.round(load.max_safe_daily_mg).toLocaleString("en-US")} ${load.unit} daily ceiling`
                  : " / day";

                return (
                  <p
                    key={`formula-${load.generic_molecule}`}
                    data-testid={`dose-formula-${load.generic_molecule.toLowerCase().replace(/\s+/g, "-")}`}
                    className="mb-3 border-b border-border pb-2.5 font-mono text-[0.84rem] font-semibold tabular-nums text-ink"
                  >
                    {lhs} = {totalText}
                    {ceilingText}
                  </p>
                );
              })}

              {matchingMappings.length > 0 && (
                <ul className="divide-y divide-border text-[0.82rem]">
                  {matchingMappings.map((m, idx) => {
                    const strength = m.strength_mg;
                    const mult = m.dose_multiplier_per_day;
                    const daily = m.daily_dose_mg;
                    return (
                      <li
                        key={`${m.drug_id}-${m.generic_molecule}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                      >
                        <span className="font-medium text-ink">
                          {m.brand_name}{" "}
                          <span className="text-ink-subtle">
                            ({m.generic_molecule}
                            {m.is_fdc ? ", FDC" : ""})
                          </span>
                        </span>
                        <span className="font-mono text-[0.8rem] font-semibold tabular-nums text-ink">
                          {strength !== null &&
                          strength !== undefined &&
                          mult !== null &&
                          mult !== undefined &&
                          daily !== null &&
                          daily !== undefined
                            ? `${strength} ${m.unit} x ${mult}/day = ${Math.round(daily).toLocaleString("en-US")} ${m.unit}`
                            : daily !== null && daily !== undefined
                              ? `${Math.round(daily).toLocaleString("en-US")} ${m.unit}/day`
                              : strength !== null && strength !== undefined
                                ? `${strength} ${m.unit}/dose`
                                : "Confirm dosing"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* Grounded citations inside drawer (SAFETY_BANNER kept outside drawer) */}
              {(flag.citations.length > 0 || searchLinks.length > 0) && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-2.5 text-[0.74rem]">
                  <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
                    References:
                  </span>
                  {flag.citations.map((citation, idx) =>
                    isValidExternalUrl(citation.url) ? (
                      <a
                        key={`drawer-cite-${citation.title}-${idx}`}
                        href={citation.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-teal-dark hover:underline"
                      >
                        <span>
                          {citation.source}: {citation.title}
                        </span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span
                        key={`drawer-cite-${citation.title}-${idx}`}
                        className="font-medium text-ink-muted"
                      >
                        {citation.source}: {citation.title}
                      </span>
                    ),
                  )}
                  {searchLinks.map((link) => (
                    <a
                      key={`drawer-search-${link.url}`}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-teal-dark hover:underline"
                    >
                      <span>{link.label}</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.article>
  );
}

function StripMatchRow({ match }: { match: StripMatch }) {
  const isMatched = match.status === "MATCHED";
  const isCritical =
    match.status === "STRENGTH_MISMATCH" ||
    match.status === "DUPLICATE_STRIP" ||
    match.status === "EXPIRED_STRIP" ||
    match.severity === "CRITICAL" ||
    match.severity === "HIGH";

  return (
    <div
      data-testid={`strip-match-${match.status}`}
      className={`print-card border p-4 ${
        isMatched
          ? "border-teal/35 bg-teal-tint/35"
          : isCritical
            ? "border-crimson-border/75 bg-crimson-fill/35"
            : "border-amber-border/75 bg-amber-fill/30"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 font-mono text-[0.68rem] font-bold uppercase tracking-wider ${
            isMatched
              ? "bg-teal text-canvas"
              : isCritical
                ? "bg-crimson text-canvas"
                : "bg-amber text-canvas"
          }`}
        >
          {isMatched ? (
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{formatStripStatus(match.status)}</span>
        </span>
        <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
          Severity: {match.severity}
        </span>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-px border border-border bg-border sm:grid-cols-2">
        <div className="bg-canvas px-3 py-2.5">
          <p className="font-mono text-[0.65rem] font-medium uppercase tracking-wider text-ink-subtle">
            Prescribed on Rx
          </p>
          <p className="mt-0.5 text-[0.88rem] font-semibold text-ink">
            {match.rx_brand_name ?? "Not on prescription"}
          </p>
          {match.rx_strength && (
            <p className="font-mono text-[0.78rem] tabular-nums text-ink-muted">
              {match.rx_strength}
            </p>
          )}
        </div>
        <div className="bg-canvas px-3 py-2.5">
          <p className="font-mono text-[0.65rem] font-medium uppercase tracking-wider text-ink-subtle">
            Physical blister strip
          </p>
          <p className="mt-0.5 text-[0.88rem] font-semibold text-ink">
            {match.strip_brand_name ?? "No matching strip photo"}
          </p>
          {match.strip_strength && (
            <p className="font-mono text-[0.78rem] tabular-nums text-ink-muted">
              {match.strip_strength}
            </p>
          )}
        </div>
      </div>

      <p className="mt-2.5 text-[0.85rem] text-ink">{match.message}</p>
      <p className="mt-1 text-[0.8rem] font-medium text-ink-muted">
        Action: {match.action_required}
      </p>
    </div>
  );
}

export function CarePlan({
  session,
  isExportingFhir,
  fhirError,
  onExportFhir,
  onOpenVoiceGuide,
}: CarePlanProps) {
  const [fhirBundle, setFhirBundle] = useState<FhirBundle | null>(null);
  const [fhirDownloaded, setFhirDownloaded] = useState(false);
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [scheduleFilter, setScheduleFilter] = useState<ScheduleFilter>("all");

  const report = session.verification;
  const sortedFlags = sortRisksBySeverity(report?.risk_flags ?? []);
  const moleculeLoads = report?.molecule_loads ?? [];
  const fdcMappings = report?.generic_mappings ?? [];
  const timeline = session.schedule_timeline;

  const totalScheduledSlots =
    timeline.morning.length +
    timeline.afternoon.length +
    timeline.night.length +
    timeline.as_needed_or_confirm.length;

  async function handleCopySummary() {
    const text = buildCaregiverSummaryText(session);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      setSummaryCopied(true);
      window.setTimeout(() => setSummaryCopied(false), 2400);
    } catch {
      setSummaryCopied(false);
    }
  }

  async function handleFhirClick() {
    const bundle = await onExportFhir();
    if (!bundle) return;
    setFhirBundle(bundle);
    setFhirDownloaded(false);
  }

  function downloadFhirJson(bundle: FhirBundle) {
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: "application/fhir+json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `rxbridge-fhir-${session.session_id}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setFhirDownloaded(true);
  }

  const fdcGroups = fdcMappings.reduce<Map<string, typeof fdcMappings>>(
    (acc, mapping) => {
      const list = acc.get(mapping.brand_name) ?? [];
      list.push(mapping);
      acc.set(mapping.brand_name, list);
      return acc;
    },
    new Map(),
  );

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: SWISS_EASE }}
      className="mx-auto max-w-[1360px] px-5 py-10 md:px-10 md:py-14"
    >
      {/* Single persistent INV-02 Clinical Safety Banner */}
      <div
        role="note"
        data-testid="safety-banner"
        className="mb-8 flex flex-wrap items-center justify-between gap-3 border border-teal/35 bg-teal-tint px-4 py-3 text-teal-dark"
      >
        <div className="flex items-center gap-2.5">
          <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span className="text-[0.9rem] font-semibold">
            {report?.safety_banner ?? SAFETY_BANNER}
          </span>
          <span className="hidden text-[0.8rem] text-ink-muted sm:inline">
            Informational safety check only. Never stop or change prescribed medicine on your own.
          </span>
        </div>
        {session.confirmed_at && (
          <span className="font-mono text-[0.74rem] font-medium tabular-nums text-teal-dark">
            Verified at {formatIsoTime(session.confirmed_at)}
          </span>
        )}
      </div>

      {/* Print-only header */}
      <div className="print-only mb-4 hidden border-b border-border pb-3">
        <h1 className="text-[1.4rem] font-semibold text-ink">
          RxBridge AI caregiver summary
        </h1>
        <p className="text-[0.85rem] text-ink-muted">
          Session {session.session_id}. {SAFETY_BANNER}.
        </p>
      </div>

      {/* Swiss Header */}
      <div className="mb-8 border-b border-border pb-6">
        <p className="type-eyebrow mb-2">STEP 03 · VERIFIED REGIMEN</p>
        <h1 className="type-section">Care Plan</h1>
        <p className="type-body text-muted-accessible mt-2">
          {sortedFlags.length === 0
            ? "No duplicate active ingredients or dispensing mismatches found."
            : `${sortedFlags.length} clinical safety ${sortedFlags.length === 1 ? "alert" : "alerts"} with source citations.`}
        </p>
      </div>

      {fhirError !== null && (
        <div
          role="alert"
          className="mb-6 border border-crimson-border/60 bg-crimson-fill px-4 py-3 text-[0.86rem] text-crimson"
        >
          {fhirError}
        </div>
      )}

      {/* AI pipeline timing trace */}
      <PipelineTrace mode="summary" timings={session.pipeline_telemetry ?? []} />

      {/* 12-column Swiss workspace */}
      <div className="grid grid-cols-4 items-start gap-x-6 gap-y-8 md:grid-cols-12">
        {/* LEFT: Clinical content stack */}
        <div className="col-span-4 space-y-12 md:col-span-8">
          {/* 1. Clinical Safety Alerts */}
          {sortedFlags.length > 0 && (
            <section aria-label="Clinical Safety Alerts">
              <div className="mb-4 flex items-baseline justify-between gap-2 border-b border-border pb-2.5">
                <h2 className="type-card">
                  Clinical Safety Alerts (
                  <span className="font-mono tabular-nums">
                    {sortedFlags.length}
                  </span>
                  )
                </h2>
                <span className="font-mono text-[0.7rem] uppercase tracking-wider text-ink-subtle">
                  Sorted by severity
                </span>
              </div>
              <motion.div
                variants={STAGGER_CONTAINER}
                initial="hidden"
                whileInView="visible"
                viewport={{ once: true, amount: 0.15 }}
                className="space-y-4"
              >
                {sortedFlags.map((flag) => (
                  <RiskAlertCard
                    key={flag.id}
                    flag={flag}
                    genericMappings={fdcMappings}
                    moleculeLoads={moleculeLoads}
                  />
                ))}
              </motion.div>
            </section>
          )}

          {/* 2. Daily Active Molecule Load & Brand-to-Molecule Map (INV-03) */}
          <section aria-label="Daily active molecule load">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-2.5">
              <h2 className="type-card">Active molecule load</h2>
              <span className="font-mono text-[0.7rem] uppercase tracking-wider text-ink-subtle">
                Combined daily mg across prescribed brands
              </span>
            </div>

            <div className="grid grid-cols-1 divide-y divide-border overflow-hidden border border-border bg-canvas lg:grid-cols-12 lg:divide-x lg:divide-y-0">
              {/* Molecule Load Rows */}
              <div className="divide-y divide-border lg:col-span-7">
                {moleculeLoads.length === 0 ? (
                  <p className="p-5 text-[0.85rem] text-ink-subtle">
                    No scheduled daily molecule totals computed.
                  </p>
                ) : (
                  moleculeLoads.map((load) => {
                    const maxVal = load.max_safe_daily_mg ?? null;
                    const rawRatio =
                      load.ratio_to_max ??
                      (maxVal && maxVal > 0
                        ? load.total_daily_mg / maxVal
                        : null);
                    const percent =
                      rawRatio !== null
                        ? Math.min(100, Math.round(rawRatio * 100))
                        : 35;
                    const isDanger =
                      load.exceeds_recommended_max ||
                      (rawRatio !== null && rawRatio >= 0.85);
                    const isCaution =
                      !isDanger && rawRatio !== null && rawRatio >= 0.65;

                    return (
                      <div
                        key={load.generic_molecule}
                        data-testid={`molecule-load-${load.generic_molecule.toLowerCase().replace(/\s+/g, "-")}`}
                        className="p-4"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-[0.94rem] font-semibold text-ink">
                            {load.generic_molecule}
                          </span>
                          <span
                            className={`font-mono text-[0.88rem] font-bold tabular-nums ${
                              isDanger
                                ? "text-crimson"
                                : isCaution
                                  ? "text-amber"
                                  : "text-teal-dark"
                            }`}
                          >
                            <AnimatedNumber
                              value={Math.round(load.total_daily_mg)}
                            />{" "}
                            {load.unit}
                            {maxVal !== null
                              ? ` / ${Math.round(maxVal)} ${load.unit} max`
                              : " / day"}
                          </span>
                        </div>

                        <div className="relative mt-2.5 h-2 overflow-hidden bg-surface-muted">
                          <motion.div
                            className={`h-full origin-left ${
                              isDanger
                                ? "bg-crimson"
                                : isCaution
                                  ? "bg-amber"
                                  : "bg-teal"
                            }`}
                            style={{
                              width: `${percent > 0 ? Math.max(3, percent) : 0}%`,
                            }}
                            initial={{ scaleX: 0 }}
                            whileInView={{ scaleX: 1 }}
                            viewport={{ once: true }}
                            transition={{ duration: 0.55, ease: SWISS_EASE }}
                          />
                        </div>

                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[0.76rem] text-ink-muted">
                          <span>{load.source_drugs.join(" + ")}</span>
                          {rawRatio !== null && (
                            <span className="font-mono font-semibold tabular-nums">
                              {Math.round(rawRatio * 100)}% of daily ceiling
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Brand to molecule map (flat 1px-divided rows) */}
              <div className="p-4 lg:col-span-5">
                <h3 className="mb-2.5 font-mono text-[0.7rem] font-medium uppercase tracking-wider text-ink-subtle">
                  Brand to molecule map
                </h3>
                {fdcGroups.size === 0 ? (
                  <p className="text-[0.84rem] text-ink-subtle">
                    No mappings recorded.
                  </p>
                ) : (
                  <ul className="divide-y divide-border">
                    {Array.from(fdcGroups.entries()).map(([brand, items]) => {
                      const isFdc =
                        items.some((i) => i.is_fdc) || items.length > 1;
                      return (
                        <li key={brand} className="py-2.5 first:pt-1 last:pb-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[0.88rem] font-semibold text-ink">
                              {brand}
                            </span>
                            {isFdc && (
                              <span className="bg-surface-muted px-2 py-0.5 font-mono text-[0.65rem] font-semibold uppercase tracking-wide text-ink-muted">
                                FDC
                              </span>
                            )}
                          </div>
                          <ul className="mt-1 space-y-0.5 text-[0.78rem] text-ink-muted">
                            {items.map((item, idx) => (
                              <li
                                key={`${brand}-${item.generic_molecule}-${idx}`}
                                className="flex items-center justify-between gap-2"
                              >
                                <span>{item.generic_molecule}</span>
                                <span className="font-mono text-[0.74rem] tabular-nums text-ink-subtle">
                                  {item.strength_mg !== null &&
                                  item.strength_mg !== undefined
                                    ? `${item.strength_mg} ${item.unit}`
                                    : item.unit}
                                  {item.daily_dose_mg
                                    ? ` (${Math.round(item.daily_dose_mg)} ${item.unit}/day)`
                                    : ""}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </section>

          {/* 3. Strip Cross-Match Section */}
          {session.strip_matches.length > 0 && (
            <section aria-label="Blister strip cross-match">
              <div className="mb-4 flex items-baseline justify-between gap-2 border-b border-border pb-2.5">
                <h2 className="type-card">
                  Prescription vs. physical pill strip check
                </h2>
                <span className="font-mono text-[0.72rem] tabular-nums text-ink-subtle">
                  {session.strip_matches.length}{" "}
                  {session.strip_matches.length === 1 ? "check" : "checks"}
                </span>
              </div>
              <div className="space-y-3">
                {session.strip_matches.map((match) => (
                  <StripMatchRow key={match.id} match={match} />
                ))}
              </div>
            </section>
          )}

          {/* 4. Zero-Jargon Visual Pill Timeline (INV-05) */}
          <section aria-label="Visual daily pill timeline">
            <div className="mb-4 flex flex-col gap-3 border-b border-border pb-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="type-card">Daily pill schedule</h2>
                <p className="mt-1 text-[0.78rem] text-ink-subtle">
                  SOS, PRN, and unconfirmed timings stay in As Needed / Confirm Timing
                </p>
              </div>

              {/* Sliding layoutId time-of-day filter bar */}
              <div
                role="tablist"
                aria-label="Filter daily pill schedule"
                className="no-print inline-flex flex-wrap items-center gap-1 border border-border bg-surface p-1"
              >
                {SCHEDULE_FILTERS.map((filter) => {
                  const active = scheduleFilter === filter.id;
                  return (
                    <button
                      key={filter.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setScheduleFilter(filter.id)}
                      data-testid={`schedule-filter-${filter.id}`}
                      className={`relative px-2.5 py-1 text-[0.75rem] font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
                        active ? "text-canvas" : "text-ink-muted hover:text-ink"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="schedule-filter-pill"
                          transition={SPRING_SNAPPY}
                          className="absolute inset-0 bg-ink"
                          aria-hidden="true"
                        />
                      )}
                      <span className="relative z-10 whitespace-nowrap">
                        {filter.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <motion.div
              variants={STAGGER_CONTAINER}
              initial="hidden"
              whileInView="visible"
              viewport={{ once: true, amount: 0.15 }}
              className={`print-grid-compact grid grid-cols-1 gap-4 ${
                scheduleFilter === "all" ? "sm:grid-cols-2" : "sm:grid-cols-1"
              }`}
            >
              <TimelineSlot
                title="Morning"
                subtitle="After waking / breakfast"
                items={timeline.morning}
                hiddenOnScreen={
                  scheduleFilter !== "all" && scheduleFilter !== "morning"
                }
              />
              <TimelineSlot
                title="Afternoon"
                subtitle="Midday / lunch"
                items={timeline.afternoon}
                hiddenOnScreen={
                  scheduleFilter !== "all" && scheduleFilter !== "afternoon"
                }
              />
              <TimelineSlot
                title="Evening / Night"
                subtitle="Dinner / bedtime"
                items={timeline.night}
                hiddenOnScreen={
                  scheduleFilter !== "all" && scheduleFilter !== "night"
                }
              />
              <TimelineSlot
                title="As Needed / Confirm Timing"
                subtitle="Do not take on a fixed schedule"
                items={timeline.as_needed_or_confirm}
                isAsNeeded
                hiddenOnScreen={
                  scheduleFilter !== "all" && scheduleFilter !== "as_needed"
                }
              />
            </motion.div>

            {/* Weekly Schedule Section */}
            {(timeline.weekly?.length ?? 0) > 0 && (
              <div
                data-testid="weekly-schedule-section"
                className="print-card mt-5 border border-crimson-border/65 bg-crimson-fill/35 p-4"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-crimson-border/30 pb-2.5">
                  <h3 className="text-[0.95rem] font-semibold text-ink">
                    Weekly Schedule
                  </h3>
                  <span className="bg-crimson px-2.5 py-0.5 font-mono text-[0.68rem] font-bold uppercase tracking-wide text-canvas">
                    Once Weekly Only - Do Not Take Daily
                  </span>
                </div>
                <ul className="divide-y divide-crimson-border/20">
                  {(timeline.weekly ?? []).map((item) => (
                    <li
                      key={`weekly-${item.drug_id}`}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0"
                    >
                      <div>
                        <p className="text-[0.9rem] font-semibold text-ink">
                          {item.brand_name}{" "}
                          {item.dosage_strength && (
                            <span className="font-mono text-[0.82rem] font-normal tabular-nums text-ink-muted">
                              {item.dosage_strength}
                            </span>
                          )}
                        </p>
                        {item.weekly_day_note && (
                          <p className="text-[0.78rem] font-medium text-crimson">
                            {item.weekly_day_note}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="border border-border bg-canvas px-2 py-0.5 font-mono text-[0.74rem] font-semibold tabular-nums text-ink">
                          {formatSlotDose(item)}
                        </span>
                        <FoodBadgeIcon relation={item.food_relation} />
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Tapering Regimen Section */}
            {(timeline.tapering?.length ?? 0) > 0 && (
              <div
                data-testid="tapering-regimen-section"
                className="print-card mt-5 border border-border bg-canvas p-4"
              >
                <div className="mb-3 border-b border-border pb-2">
                  <h3 className="text-[0.95rem] font-semibold text-ink">
                    Tapering Regimen
                  </h3>
                  <p className="text-[0.76rem] text-ink-subtle">
                    Follow the step-down schedule in exact order.
                  </p>
                </div>
                <ul className="divide-y divide-border">
                  {(timeline.tapering ?? []).map((item) => (
                    <li
                      key={`taper-${item.drug_id}`}
                      className="py-3 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[0.9rem] font-semibold text-ink">
                          {item.brand_name}{" "}
                          {item.dosage_strength && (
                            <span className="font-mono text-[0.82rem] font-normal tabular-nums text-ink-muted">
                              {item.dosage_strength}
                            </span>
                          )}
                        </p>
                        <FoodBadgeIcon relation={item.food_relation} />
                      </div>
                      {item.taper_steps && item.taper_steps.length > 0 && (
                        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[0.82rem] text-ink-muted">
                          {item.taper_steps.map((step, sIdx) => (
                            <li key={`${item.drug_id}-step-${sIdx}`}>{step}</li>
                          ))}
                        </ol>
                      )}
                      {item.notes && (
                        <p className="mt-1.5 text-[0.76rem] text-ink-subtle">
                          {item.notes}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Cancelled on Rx Section */}
            {(timeline.cancelled?.length ?? 0) > 0 && (
              <div
                data-testid="cancelled-on-rx-section"
                className="print-card mt-5 border border-border bg-surface px-4 py-3"
              >
                <h3 className="font-mono text-[0.72rem] font-semibold uppercase tracking-wider text-ink-subtle">
                  Cancelled on Rx (Excluded from Schedule)
                </h3>
                <ul className="mt-2 space-y-1 text-[0.84rem] text-ink-muted">
                  {(timeline.cancelled ?? []).map((item) => (
                    <li
                      key={`cancelled-${item.drug_id}`}
                      className="flex items-center gap-2"
                    >
                      <span className="line-through">{item.brand_name}</span>
                      {item.dosage_strength && (
                        <span className="font-mono text-[0.76rem] tabular-nums text-ink-subtle">
                          {item.dosage_strength}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>

        {/* RIGHT: Sticky Voice Guide & Clinical Utility Rail */}
        <aside className="no-print col-span-4 space-y-5 md:sticky md:top-28 md:col-span-4">
          {/* Voice Guide Launch Panel */}
          <div className="border border-border bg-canvas p-5">
            <p className="type-eyebrow mb-2">MULTILINGUAL GUIDANCE</p>
            <h2 className="type-card">Voice Guide</h2>
            <p className="mt-1.5 text-[0.84rem] leading-relaxed text-ink-muted">
              Ask grounded follow-up questions about your verified medicines in plain language or live voice.
            </p>
            <p className="mt-3 border-t border-border pt-3 font-mono text-[0.74rem] font-medium tracking-wider text-ink-subtle">
              EN · TE · HI · TA · KN · ML
            </p>
            <button
              type="button"
              onClick={onOpenVoiceGuide}
              data-testid="open-voice-guide-btn"
              className="mt-4 inline-flex w-full items-center justify-center gap-2 bg-teal px-4 py-2.5 text-[0.86rem] font-semibold text-canvas transition-all duration-150 hover:bg-teal-dark active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
            >
              <span>Open Voice Guide</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {/* Export & Caregiver Summary Panel */}
          <div className="border border-border bg-canvas p-5">
            <p className="type-eyebrow mb-2">CLINICAL EXPORTS</p>
            <h2 className="type-card mb-3">Export &amp; Summary</h2>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={isExportingFhir}
                onClick={handleFhirClick}
                data-testid="export-fhir-btn"
                className="inline-flex w-full items-center justify-center gap-2 border border-teal bg-teal-tint px-3.5 py-2.5 text-[0.82rem] font-semibold text-teal-dark transition-all duration-150 hover:bg-teal hover:text-canvas active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:opacity-50"
              >
                <FileCode2 className="h-4 w-4" aria-hidden="true" />
                <span>
                  {isExportingFhir
                    ? "Generating FHIR..."
                    : "Download ABDM FHIR R4"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex w-full items-center justify-center gap-2 border border-border-strong bg-canvas px-3.5 py-2 text-[0.82rem] font-medium text-ink transition-all duration-150 hover:border-teal hover:bg-surface active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                <Printer className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                <span>Print Summary</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopySummary()}
                data-testid="copy-summary-btn"
                className="inline-flex w-full items-center justify-center gap-2 border border-border-strong bg-canvas px-3.5 py-2 text-[0.82rem] font-medium text-ink transition-all duration-150 hover:border-teal hover:bg-surface active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                {summaryCopied ? (
                  <>
                    <Check className="h-4 w-4 text-teal" aria-hidden="true" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy
                      className="h-4 w-4 text-ink-muted"
                      aria-hidden="true"
                    />
                    <span>Copy Caregiver Summary</span>
                  </>
                )}
              </button>
            </div>

            <dl className="mt-4 space-y-1.5 border-t border-border pt-3 text-[0.75rem]">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-subtle">Session ID</dt>
                <dd className="font-mono tabular-nums text-ink">
                  {session.session_id}
                </dd>
              </div>
              {session.confirmed_at && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-ink-subtle">Verified at</dt>
                  <dd className="font-mono tabular-nums text-ink">
                    {formatIsoTime(session.confirmed_at)}
                  </dd>
                </div>
              )}
            </dl>
          </div>

          {/* Regimen Snapshot */}
          <div className="border border-border bg-canvas p-5">
            <p className="type-eyebrow mb-3">REGIMEN SNAPSHOT</p>
            <div className="grid grid-cols-3 gap-px border border-border bg-border">
              <div className="bg-surface p-3 text-center">
                <p
                  className={`font-mono text-[1.25rem] font-semibold tabular-nums ${
                    sortedFlags.length > 0 ? "text-crimson" : "text-teal-dark"
                  }`}
                >
                  {sortedFlags.length}
                </p>
                <p className="mt-0.5 font-mono text-[0.65rem] uppercase tracking-wider text-ink-subtle">
                  Alerts
                </p>
              </div>
              <div className="bg-surface p-3 text-center">
                <p className="font-mono text-[1.25rem] font-semibold tabular-nums text-ink">
                  {session.strip_matches.length}
                </p>
                <p className="mt-0.5 font-mono text-[0.65rem] uppercase tracking-wider text-ink-subtle">
                  Strips
                </p>
              </div>
              <div className="bg-surface p-3 text-center">
                <p className="font-mono text-[1.25rem] font-semibold tabular-nums text-ink">
                  {totalScheduledSlots}
                </p>
                <p className="mt-0.5 font-mono text-[0.65rem] uppercase tracking-wider text-ink-subtle">
                  Slots
                </p>
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* FHIR R4 Preview Modal (INV-09) */}
      <AnimatePresence>
        {fhirBundle !== null && (
          <motion.div
            key="fhir-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="ABDM FHIR R4 Bundle preview"
            data-testid="fhir-preview-modal"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: SWISS_EASE }}
            className="no-print fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-xs"
          >
            <motion.div
              key="fhir-modal-panel"
              initial={{ opacity: 0, scale: 0.97, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 10 }}
              transition={{ duration: 0.24, ease: SWISS_EASE }}
              className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden border border-border-strong bg-canvas"
            >
              <div className="flex items-center justify-between border-b border-border px-5 py-4">
                <div>
                  <h2 className="text-[1.05rem] font-semibold text-ink">
                    ABDM-ready FHIR R4 Bundle
                  </h2>
                  <p className="font-mono text-[0.75rem] tabular-nums text-ink-subtle">
                    {fhirBundle.entry.length} MedicationRequest{" "}
                    {fhirBundle.entry.length === 1 ? "resource" : "resources"} ·
                    Bundle type: {fhirBundle.type}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFhirBundle(null)}
                  aria-label="Close FHIR preview"
                  className="p-2 text-ink-muted transition-colors duration-150 hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <div className="flex-1 overflow-auto bg-surface p-4">
                <pre className="whitespace-pre-wrap break-words border border-border bg-canvas p-4 font-mono text-[0.74rem] leading-relaxed text-ink">
                  {JSON.stringify(fhirBundle, null, 2)}
                </pre>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-canvas px-5 py-3.5">
                <span className="font-mono text-[0.76rem] font-medium text-teal-dark">
                  {fhirDownloaded
                    ? `Downloaded rxbridge-fhir-${session.session_id}.json`
                    : "Validated FHIR R4 JSON ready for download."}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setFhirBundle(null)}
                    className="border border-border px-3.5 py-2 text-[0.82rem] font-medium text-ink transition-colors duration-150 hover:border-teal hover:bg-surface active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadFhirJson(fhirBundle)}
                    data-testid="fhir-download-confirm"
                    className="inline-flex items-center gap-1.5 bg-teal px-4 py-2 text-[0.85rem] font-semibold text-canvas transition-all duration-150 hover:bg-teal-dark active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>Download JSON</span>
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.section>
  );
}

import { useState } from "react";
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
import { PipelineTrace } from "./PipelineTrace";

export interface CarePlanProps {
  session: SessionState;
  isExportingFhir: boolean;
  fhirError: string | null;
  onExportFhir: () => Promise<FhirBundle | null>;
  onOpenVoiceGuide: () => void;
}

function formatCitationDisplay(
  source: string,
  title: string,
): { label: string; fullTitle: string } {
  const fullTitle = `${source}: ${title}`;
  if (
    source.includes("Deterministic FDC Engine") ||
    title.includes("Deterministic FDC Engine")
  ) {
    return { label: "NLEM 2022 FDC Engine", fullTitle };
  }
  return { label: fullTitle, fullTitle };
}

function FoodBadgeIcon({ relation }: { relation: FoodRelation }) {
  if (relation === "before_food") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[0.7rem] font-medium text-ink-muted">
        <Utensils className="h-3 w-3 text-amber" aria-hidden="true" />
        <span>Before food</span>
      </span>
    );
  }
  if (relation === "after_food" || relation === "with_food") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[0.7rem] font-medium text-ink-muted">
        <Utensils className="h-3 w-3 text-teal" aria-hidden="true" />
        <span>{formatFoodShort(relation)}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-border bg-canvas px-1.5 py-0.5 text-[0.7rem] font-medium text-ink-subtle">
      <span>{formatFoodShort(relation)}</span>
    </span>
  );
}

function TimelineSlot({
  title,
  subtitle,
  items,
  isAsNeeded,
}: {
  title: string;
  subtitle: string;
  items: readonly ScheduleSlotItem[];
  isAsNeeded?: boolean;
}) {
  return (
    <div
      data-testid={`timeline-slot-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
      className={`print-card flex flex-col rounded-xl border p-4 ${
        isAsNeeded
          ? "border-amber-border/70 bg-amber-fill/20"
          : "border-border bg-canvas"
      }`}
    >
      <div className="mb-3 border-b border-border pb-2">
        <h3 className="text-[0.92rem] font-semibold text-ink">{title}</h3>
        <p className="text-[0.72rem] text-ink-subtle">{subtitle}</p>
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
                      <p className="tabular-nums text-[0.76rem] text-ink-subtle">
                        {item.dosage_strength}
                      </p>
                    )}
                  </div>
                  <span
                    className={`shrink-0 rounded-md px-2 py-0.5 text-[0.72rem] font-semibold tabular-nums ${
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
                      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.7rem] font-semibold ${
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
    </div>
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
    <article
      data-testid={`risk-flag-${flag.id}`}
      className={`print-card rounded-2xl border p-5 ${
        critical
          ? "border-crimson-border/70 bg-crimson-fill/45"
          : "border-amber-border/80 bg-amber-fill/45"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-3">
          <span
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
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
                className={`rounded-full px-2 py-0.5 text-[0.68rem] font-bold uppercase tracking-wider ${
                  critical
                    ? "bg-crimson text-canvas"
                    : "bg-amber text-canvas"
                }`}
              >
                {flag.severity}
              </span>
              <span className="text-[0.72rem] font-semibold uppercase tracking-wide text-ink-subtle">
                {flag.type.replace(/_/g, " ")}
              </span>
            </div>
            <h3 className="mt-1.5 text-[1.02rem] font-semibold text-ink">
              {flag.title}
            </h3>
          </div>
        </div>

        {flag.daily_load_mg !== null && flag.daily_load_mg !== undefined && (
          <div className="rounded-lg border border-border bg-canvas px-3 py-1.5 text-right">
            <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-ink-subtle">
              Combined daily load
            </p>
            <p
              className={`tabular-nums text-[0.95rem] font-bold ${
                critical ? "text-crimson" : "text-amber"
              }`}
            >
              {Math.round(flag.daily_load_mg)} mg
              {flag.max_safe_daily_mg
                ? ` / ${Math.round(flag.max_safe_daily_mg)} mg`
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
          <span className="font-semibold text-ink-subtle">Active molecules:</span>
          {flag.involved_molecules.map((mol) => (
            <span
              key={mol}
              className="rounded-md border border-border bg-canvas px-2 py-0.5 font-medium text-ink"
            >
              {mol}
            </span>
          ))}
        </div>
      )}

      {/* Mandatory clinical action notice */}
      <div className="mt-3 rounded-lg border border-border bg-canvas/90 px-3 py-2 text-[0.82rem] font-medium text-ink">
        Action: {flag.action_required}
      </div>

      {/* Citations & safe Google Search links */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-[0.72rem] font-semibold uppercase tracking-wide text-ink-subtle">
          Sources:
        </span>
        {flag.citations.map((citation, idx) => {
          const { label, fullTitle } = formatCitationDisplay(
            citation.source,
            citation.title,
          );
          return isValidExternalUrl(citation.url) ? (
            <a
              key={`${citation.title}-${idx}`}
              href={citation.url}
              target="_blank"
              rel="noopener noreferrer"
              title={fullTitle}
              className="inline-flex max-w-full items-center gap-1 break-words rounded-xl border border-border-strong bg-canvas px-2.5 py-1 text-[0.74rem] font-medium text-ink hover:border-teal hover:text-teal-dark"
            >
              <span className="min-w-0 break-words">{label}</span>
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
            </a>
          ) : (
            <span
              key={`${citation.title}-${idx}`}
              title={fullTitle}
              className="inline-flex max-w-full items-center break-words rounded-xl border border-border-strong bg-canvas px-2.5 py-1 text-[0.74rem] font-medium text-ink"
            >
              {label}
            </span>
          );
        })}
        {searchLinks.map((link) => (
          <a
            key={link.url}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            title={link.label}
            className="inline-flex max-w-full items-center gap-1 break-words rounded-xl border border-teal/30 bg-teal-tint px-2.5 py-1 text-[0.74rem] font-medium text-teal-dark hover:underline"
          >
            <span className="min-w-0 break-words">{link.label}</span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
        ))}

        {hasDoseMath && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            data-testid={`dose-math-toggle-${flag.id}`}
            className="no-print inline-flex min-h-[42px] w-full items-center justify-center gap-1 rounded-lg border border-border-strong bg-canvas px-3 py-2 text-[0.74rem] font-semibold text-ink transition-colors hover:border-teal hover:text-teal-dark sm:ml-auto sm:w-auto sm:py-1"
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
      {expanded && (
        <div
          data-testid={`dose-math-drawer-${flag.id}`}
          className="mt-3 rounded-xl border border-border bg-canvas p-4"
        >
          <p className="mb-2 text-[0.72rem] font-semibold uppercase tracking-wider text-ink-subtle">
            Active molecule dose math
          </p>

          {/* Exact combined formula line */}
          {matchingLoads.map((load) => {
            const targetMol = load.generic_molecule.trim().toLowerCase();
            const molTerms = matchingMappings
              .filter((m) => m.generic_molecule.trim().toLowerCase() === targetMol)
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
                className="mb-3 border-b border-border pb-2.5 text-[0.86rem] font-semibold tabular-nums text-ink"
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
                    <span className="tabular-nums font-semibold text-ink">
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

          {/* Grounded citations inside drawer */}
          {(flag.citations.length > 0 || searchLinks.length > 0) && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-2.5 text-[0.74rem]">
              <span className="font-semibold uppercase tracking-wide text-ink-subtle">
                References:
              </span>
              {flag.citations.map((citation, idx) => {
                const { label, fullTitle } = formatCitationDisplay(
                  citation.source,
                  citation.title,
                );
                return isValidExternalUrl(citation.url) ? (
                  <a
                    key={`drawer-cite-${citation.title}-${idx}`}
                    href={citation.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={fullTitle}
                    className="inline-flex max-w-full items-center gap-1 break-words rounded-lg font-medium text-teal-dark hover:underline"
                  >
                    <span className="min-w-0 break-words">{label}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                ) : (
                  <span
                    key={`drawer-cite-${citation.title}-${idx}`}
                    title={fullTitle}
                    className="max-w-full break-words rounded-lg font-medium text-ink-muted"
                  >
                    {label}
                  </span>
                );
              })}
              {searchLinks.map((link) => (
                <a
                  key={`drawer-search-${link.url}`}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={link.label}
                  className="inline-flex max-w-full items-center gap-1 break-words rounded-lg font-medium text-teal-dark hover:underline"
                >
                  <span className="min-w-0 break-words">{link.label}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </article>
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
      className={`print-card rounded-xl border p-4 ${
        isMatched
          ? "border-teal/30 bg-teal-tint/35"
          : isCritical
            ? "border-crimson-border/70 bg-crimson-fill/40"
            : "border-amber-border/70 bg-amber-fill/35"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-wider ${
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
        <span className="text-[0.72rem] font-medium uppercase tracking-wide text-ink-subtle">
          Severity: {match.severity}
        </span>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-border bg-canvas px-3 py-2">
          <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-ink-subtle">
            Prescribed on Rx
          </p>
          <p className="mt-0.5 text-[0.88rem] font-semibold text-ink">
            {match.rx_brand_name ?? "Not on prescription"}
          </p>
          {match.rx_strength && (
            <p className="tabular-nums text-[0.8rem] text-ink-muted">
              {match.rx_strength}
            </p>
          )}
        </div>
        <div className="rounded-lg border border-border bg-canvas px-3 py-2">
          <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-ink-subtle">
            Physical blister strip
          </p>
          <p className="mt-0.5 text-[0.88rem] font-semibold text-ink">
            {match.strip_brand_name ?? "No matching strip photo"}
          </p>
          {match.strip_strength && (
            <p className="tabular-nums text-[0.8rem] text-ink-muted">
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

  const report = session.verification;
  const sortedFlags = sortRisksBySeverity(report?.risk_flags ?? []);
  const moleculeLoads = report?.molecule_loads ?? [];
  const fdcMappings = report?.generic_mappings ?? [];
  const timeline = session.schedule_timeline;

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
    <section className="rx-fade-in mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      {/* Persistent INV-02 Clinical Safety Banner */}
      <div
        role="note"
        data-testid="safety-banner"
        className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal/35 bg-teal-tint px-4 py-3 text-teal-dark"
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
          <span className="tabular-nums text-[0.75rem] font-medium text-teal-dark">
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

      {/* Action Header */}
      <div className="mb-6 flex flex-col gap-4 border-b border-border pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-[1.5rem] font-semibold tracking-[-0.025em] text-ink sm:text-[1.85rem]">
            Your Daily Medicine Schedule
          </h1>
          <p className="text-muted-accessible mt-1 text-[0.9rem] text-ink-muted">
            {sortedFlags.length === 0
              ? "No duplicate medicines or strength mismatches were found."
              : `${sortedFlags.length} important ${sortedFlags.length === 1 ? "warning" : "warnings"} found — read below and check with your doctor or pharmacist.`}
          </p>
        </div>

        <div className="no-print flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <button
            type="button"
            onClick={onOpenVoiceGuide}
            data-testid="open-voice-guide-btn"
            className="inline-flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl bg-teal px-4 py-2.5 text-center text-[0.92rem] font-semibold leading-tight text-canvas transition-colors hover:bg-teal-dark sm:order-last sm:min-h-[44px] sm:w-auto sm:text-[0.85rem]"
          >
            <span>Ask &amp; Listen in Your Language</span>
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <button
              type="button"
              onClick={() => void handleCopySummary()}
              data-testid="copy-summary-btn"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-canvas px-2.5 py-2 text-center text-[0.82rem] font-medium leading-tight text-ink transition-colors hover:bg-surface sm:px-3.5"
            >
              {summaryCopied ? (
                <>
                  <Check className="h-4 w-4 shrink-0 text-teal" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  <span>Copy Schedule</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-canvas px-2.5 py-2 text-center text-[0.82rem] font-medium leading-tight text-ink transition-colors hover:bg-surface sm:px-3.5"
            >
              <Printer className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
              <span>Print Chart</span>
            </button>
          </div>

          <button
            type="button"
            disabled={isExportingFhir}
            onClick={handleFhirClick}
            data-testid="export-fhir-btn"
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-teal/50 bg-teal-tint px-3 py-2 text-center text-[0.82rem] font-semibold leading-tight text-teal-dark transition-colors hover:bg-teal hover:text-canvas disabled:opacity-50 sm:w-auto sm:px-3.5"
          >
            <FileCode2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {isExportingFhir ? "Preparing file..." : "Doctor File (ABDM FHIR)"}
            </span>
          </button>
        </div>
      </div>

      {fhirError !== null && (
        <div
          role="alert"
          className="mb-5 rounded-xl border border-crimson-border/60 bg-crimson-fill px-4 py-3 text-[0.86rem] text-crimson"
        >
          {fhirError}
        </div>
      )}

      {/* AI pipeline timing trace */}
      <PipelineTrace mode="summary" timings={session.pipeline_telemetry ?? []} />

      {/* Risk Alert Cards */}
      {sortedFlags.length > 0 && (
        <section aria-label="Clinical Safety Alerts" className="mb-8 space-y-3">
          <h2 className="text-[1.1rem] font-semibold text-ink">
            Clinical Safety Alerts ({sortedFlags.length})
          </h2>
          {sortedFlags.map((flag) => (
            <RiskAlertCard
              key={flag.id}
              flag={flag}
              genericMappings={fdcMappings}
              moleculeLoads={moleculeLoads}
            />
          ))}
        </section>
      )}

      {/* Strip Cross-Match Section (placed immediately after warnings) */}
      {session.strip_matches.length > 0 && (
        <section aria-label="Blister strip cross-match" className="mb-8">
          <h2 className="mb-3 text-[1.1rem] font-semibold text-ink">
            Pharmacy strip check
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {session.strip_matches.map((match) => (
              <StripMatchRow key={match.id} match={match} />
            ))}
          </div>
        </section>
      )}

      {/* Zero-Jargon Visual Pill Timeline (prioritized BEFORE ingredient math for patients) */}
      <section aria-label="Visual daily pill timeline" className="mb-8">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[1.15rem] font-semibold text-ink">
            When to take each medicine
          </h2>
          <span className="text-[0.78rem] font-medium text-ink-muted">
            Check before/after food tags on each row
          </span>
        </div>

        <div className="print-grid-compact grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <TimelineSlot
            title="Morning"
            subtitle="After waking / Breakfast"
            items={timeline.morning}
          />
          <TimelineSlot
            title="Afternoon"
            subtitle="Lunchtime"
            items={timeline.afternoon}
          />
          <TimelineSlot
            title="Evening / Night"
            subtitle="Dinner / Bedtime"
            items={timeline.night}
          />
          <TimelineSlot
            title="As Needed / Confirm Timing"
            subtitle="Only when needed — do not take daily unless advised"
            items={timeline.as_needed_or_confirm}
            isAsNeeded
          />
        </div>

        {/* Weekly Schedule Section */}
        {(timeline.weekly?.length ?? 0) > 0 && (
          <div
            data-testid="weekly-schedule-section"
            className="print-card mt-5 rounded-xl border border-crimson-border/60 bg-crimson-fill/35 p-4"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-crimson-border/30 pb-2.5">
              <h3 className="text-[0.95rem] font-semibold text-ink">
                Weekly Schedule
              </h3>
              <span className="rounded-full bg-crimson px-2.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-wide text-canvas">
                Once Weekly Only — Do Not Take Daily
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
                        <span className="tabular-nums font-normal text-ink-muted">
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
                    <span className="rounded-md bg-canvas px-2 py-0.5 text-[0.74rem] font-semibold tabular-nums text-ink">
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
            className="print-card mt-5 rounded-xl border border-border bg-canvas p-4"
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
                <li key={`taper-${item.drug_id}`} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[0.9rem] font-semibold text-ink">
                      {item.brand_name}{" "}
                      {item.dosage_strength && (
                        <span className="tabular-nums font-normal text-ink-muted">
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
            className="print-card mt-5 rounded-xl border border-border bg-surface px-4 py-3"
          >
            <h3 className="text-[0.84rem] font-semibold uppercase tracking-wider text-ink-subtle">
              Cancelled on Rx (Excluded from Schedule)
            </h3>
            <ul className="mt-2 space-y-1 text-[0.84rem] text-ink-muted">
              {(timeline.cancelled ?? []).map((item) => (
                <li key={`cancelled-${item.drug_id}`} className="flex items-center gap-2">
                  <span className="line-through">{item.brand_name}</span>
                  {item.dosage_strength && (
                    <span className="tabular-nums text-[0.78rem] text-ink-subtle">
                      {item.dosage_strength}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Active Ingredient Breakdown (technical detail placed after schedule) */}
      <section aria-label="Daily active molecule load" className="mb-8">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[1.1rem] font-semibold text-ink">
            Active Ingredient Breakdown
          </h2>
          <span className="text-[0.76rem] font-medium text-ink-subtle">
            Combined daily amount across all brands — useful for your doctor or pharmacist
          </span>
        </div>

        <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-xl border border-border bg-canvas lg:grid-cols-12 lg:divide-x lg:divide-y-0">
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
                  (maxVal && maxVal > 0 ? load.total_daily_mg / maxVal : null);
                const percent =
                  rawRatio !== null ? Math.min(100, Math.round(rawRatio * 100)) : 35;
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
                      <span className="text-[0.92rem] font-semibold text-ink">
                        {load.generic_molecule}
                      </span>
                      <span
                        className={`tabular-nums text-[0.9rem] font-bold ${
                          isDanger
                            ? "text-crimson"
                            : isCaution
                              ? "text-amber"
                              : "text-teal-dark"
                        }`}
                      >
                        {Math.round(load.total_daily_mg)} {load.unit}
                        {maxVal !== null
                          ? ` / ${Math.round(maxVal)} ${load.unit} max`
                          : " / day"}
                      </span>
                    </div>

                    <div className="relative mt-2 h-2.5 overflow-hidden rounded-full bg-surface-muted">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isDanger
                            ? "bg-crimson"
                            : isCaution
                              ? "bg-amber"
                              : "bg-teal"
                        }`}
                        style={{ width: `${percent > 0 ? Math.max(3, percent) : 0}%` }}
                      />
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[0.76rem] text-ink-muted">
                      <span>{load.source_drugs.join(" + ")}</span>
                      {rawRatio !== null && (
                        <span className="tabular-nums font-semibold">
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
            <h3 className="mb-2 text-[0.82rem] font-semibold uppercase tracking-wider text-ink-subtle">
              Brand to ingredient map
            </h3>
            {fdcGroups.size === 0 ? (
              <p className="text-[0.84rem] text-ink-subtle">
                No mappings recorded.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {Array.from(fdcGroups.entries()).map(([brand, items]) => {
                  const isFdc = items.some((i) => i.is_fdc) || items.length > 1;
                  return (
                    <li key={brand} className="py-2.5 first:pt-1 last:pb-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[0.88rem] font-semibold text-ink">
                          {brand}
                        </span>
                        {isFdc && (
                          <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[0.66rem] font-semibold uppercase tracking-wide text-ink-muted">
                            Combination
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
                            <span className="tabular-nums text-ink-subtle">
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

      {/* Bottom next-step CTA */}
      <div className="no-print mb-6 flex flex-col gap-3 rounded-2xl border border-teal/30 bg-teal-tint/50 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[1.02rem] font-semibold text-ink">
            Have a question about these medicines?
          </h2>
          <p className="mt-0.5 text-[0.85rem] text-ink-muted">
            Ask aloud or tap a common question in Telugu, Hindi, Tamil, Kannada, Malayalam, or English.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenVoiceGuide}
          className="inline-flex min-h-[50px] w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-teal px-5 py-2.5 text-[0.92rem] font-semibold text-canvas transition-colors hover:bg-teal-dark sm:w-auto"
        >
          <span>Ask by Voice or Text</span>
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      {/* FHIR R4 Preview Modal (INV-09) */}
      {fhirBundle !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="ABDM FHIR R4 Bundle preview"
          data-testid="fhir-preview-modal"
          className="no-print fixed inset-0 z-50 flex items-end justify-center bg-ink/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
        >
          <div className="flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border-strong bg-canvas pb-[env(safe-area-inset-bottom)] sm:max-w-3xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div>
                <h2 className="text-[1.05rem] font-semibold text-ink">
                  ABDM-ready FHIR R4 Bundle
                </h2>
                <p className="text-[0.78rem] text-ink-subtle">
                  {fhirBundle.entry.length} MedicationRequest{" "}
                  {fhirBundle.entry.length === 1 ? "resource" : "resources"} ·{" "}
                  Bundle type: {fhirBundle.type}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFhirBundle(null)}
                aria-label="Close FHIR preview"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 text-ink-muted hover:bg-surface hover:text-ink"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 overflow-auto bg-surface p-4">
              <pre className="whitespace-pre-wrap break-words rounded-xl border border-border bg-canvas p-4 font-mono text-[0.74rem] leading-relaxed text-ink">
                {JSON.stringify(fhirBundle, null, 2)}
              </pre>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-canvas px-5 py-3.5">
              <span className="text-[0.8rem] font-medium text-teal-dark">
                {fhirDownloaded
                  ? `Downloaded rxbridge-fhir-${session.session_id}.json`
                  : "Validated FHIR R4 JSON ready for download."}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFhirBundle(null)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-border px-4 py-2 text-[0.82rem] font-medium text-ink hover:bg-surface"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => downloadFhirJson(fhirBundle)}
                  data-testid="fhir-download-confirm"
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-teal px-4 py-2 text-[0.85rem] font-semibold text-canvas hover:bg-teal-dark"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Download JSON</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

import { useState } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileCode2,
  Moon,
  Pill,
  Printer,
  ShieldAlert,
  Sun,
  Sunrise,
  Utensils,
  X,
} from "lucide-react";
import {
  SAFETY_BANNER,
  type FhirBundle,
  type FoodRelation,
  type RiskFlag,
  type ScheduleSlotItem,
  type SessionState,
  type StripMatch,
} from "../types/rx";
import {
  extractSafeSearchLinks,
  formatFoodShort,
  formatIsoTime,
  formatStripStatus,
  isCriticalSeverity,
  isValidExternalUrl,
  sortRisksBySeverity,
} from "../lib/domain";

export interface CarePlanProps {
  session: SessionState;
  isExportingFhir: boolean;
  fhirError: string | null;
  onExportFhir: () => Promise<FhirBundle | null>;
  onOpenVoiceGuide: () => void;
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
  icon,
  items,
  isAsNeeded,
}: {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  items: readonly ScheduleSlotItem[];
  isAsNeeded?: boolean;
}) {
  return (
    <div
      data-testid={`timeline-slot-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
      className={`print-card flex flex-col rounded-2xl border p-4 ${
        isAsNeeded
          ? "border-amber-border/70 bg-amber-fill/25"
          : "border-border bg-surface"
      }`}
    >
      <div className="mb-3 flex items-center gap-2.5 border-b border-border pb-2.5">
        <span
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
            isAsNeeded
              ? "bg-amber text-canvas"
              : "border border-border bg-canvas text-teal-dark"
          }`}
        >
          {icon}
        </span>
        <div>
          <h3 className="text-[0.92rem] font-semibold text-ink">{title}</h3>
          <p className="text-[0.72rem] text-ink-subtle">{subtitle}</p>
        </div>
      </div>

      {items.length === 0 ? (
        <p className="py-4 text-center text-[0.8rem] text-ink-subtle">
          No medicines scheduled
        </p>
      ) : (
        <ul className="space-y-2.5">
          {items.map((item) => {
            const isHighRisk =
              item.has_risk_flag &&
              (item.risk_severity === "CRITICAL" ||
                item.risk_severity === "HIGH");
            return (
              <li
                key={`${title}-${item.drug_id}`}
                className={`rounded-xl border bg-canvas p-3 ${
                  isHighRisk
                    ? "border-crimson-border/60"
                    : item.has_risk_flag
                      ? "border-amber-border/70"
                      : "border-border"
                }`}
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
                        : "bg-teal-tint text-teal-dark"
                    }`}
                  >
                    {isAsNeeded
                      ? "PRN / Confirm"
                      : `${item.dose_count} ${item.dose_count === 1 ? "tablet" : "tablets"}`}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <FoodBadgeIcon relation={item.food_relation} />
                  {item.has_risk_flag && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.7rem] font-semibold ${
                        isHighRisk
                          ? "bg-crimson-fill text-crimson"
                          : "bg-amber-fill text-amber"
                      }`}
                    >
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      Alert linked
                    </span>
                  )}
                </div>
                {item.notes && (
                  <p className="mt-1.5 text-[0.74rem] text-ink-muted">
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

function RiskAlertCard({ flag }: { flag: RiskFlag }) {
  const critical = isCriticalSeverity(flag.severity);
  const searchLinks = extractSafeSearchLinks(flag.search_rendered_content);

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
        {flag.citations.map((citation, idx) =>
          isValidExternalUrl(citation.url) ? (
            <a
              key={`${citation.title}-${idx}`}
              href={citation.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-canvas px-2.5 py-0.5 text-[0.74rem] font-medium text-ink hover:border-teal hover:text-teal-dark"
            >
              <span>
                {citation.source}: {citation.title}
              </span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : (
            <span
              key={`${citation.title}-${idx}`}
              className="inline-flex items-center rounded-full border border-border-strong bg-canvas px-2.5 py-0.5 text-[0.74rem] font-medium text-ink"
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
            className="inline-flex items-center gap-1 rounded-full border border-teal/30 bg-teal-tint px-2.5 py-0.5 text-[0.74rem] font-medium text-teal-dark hover:underline"
          >
            <span>{link.label}</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        ))}
      </div>
    </article>
  );
}

function StripMatchRow({ match }: { match: StripMatch }) {
  const isMatched = match.status === "MATCHED";
  const isCritical =
    match.status === "STRENGTH_MISMATCH" ||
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

  const report = session.verification;
  const sortedFlags = sortRisksBySeverity(report?.risk_flags ?? []);
  const moleculeLoads = report?.molecule_loads ?? [];
  const fdcMappings = report?.generic_mappings ?? [];
  const timeline = session.schedule_timeline;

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
          <p className="text-[0.75rem] font-semibold uppercase tracking-wider text-teal-dark">
            Step 3: Verified safety report and daily schedule
          </p>
          <h1 className="mt-1 text-[1.5rem] font-semibold tracking-[-0.025em] text-ink sm:text-[1.85rem]">
            Care Plan
          </h1>
          <p className="text-muted-accessible mt-1 text-[0.88rem] text-ink-muted">
            {sortedFlags.length === 0
              ? "No duplicate molecule or dispensing alerts detected across verified items."
              : `${sortedFlags.length} clinical safety ${sortedFlags.length === 1 ? "alert" : "alerts"} flagged with source citations.`}
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-canvas px-3.5 py-2 text-[0.82rem] font-medium text-ink transition-colors hover:bg-surface"
          >
            <Printer className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            <span>Print Summary</span>
          </button>
          <button
            type="button"
            disabled={isExportingFhir}
            onClick={handleFhirClick}
            data-testid="export-fhir-btn"
            className="inline-flex items-center gap-1.5 rounded-lg border border-teal bg-teal-tint px-3.5 py-2 text-[0.82rem] font-semibold text-teal-dark transition-colors hover:bg-teal hover:text-canvas disabled:opacity-50"
          >
            <FileCode2 className="h-4 w-4" aria-hidden="true" />
            <span>
              {isExportingFhir ? "Generating FHIR..." : "Download ABDM FHIR R4"}
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenVoiceGuide}
            data-testid="open-voice-guide-btn"
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal px-4 py-2 text-[0.85rem] font-semibold text-canvas transition-colors hover:bg-teal-dark"
          >
            <span>Open Voice Guide</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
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

      {/* Risk Alert Cards */}
      {sortedFlags.length > 0 && (
        <section aria-label="Safety risk alerts" className="mb-8 space-y-3">
          <h2 className="text-[1.1rem] font-semibold text-ink">
            Risk alerts ({sortedFlags.length})
          </h2>
          {sortedFlags.map((flag) => (
            <RiskAlertCard key={flag.id} flag={flag} />
          ))}
        </section>
      )}

      {/* Daily Active Molecule Load & FDC Decomposition (INV-03) */}
      <section aria-label="Daily active molecule load" className="mb-8">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[1.1rem] font-semibold text-ink">
            Daily active molecule load and FDC breakdown
          </h2>
          <span className="text-[0.76rem] font-medium text-ink-subtle">
            Fixed-dose combination brands split into constituent molecules
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Molecule Load Bars */}
          <div className="space-y-3 rounded-2xl border border-border bg-canvas p-5 lg:col-span-7">
            {moleculeLoads.length === 0 ? (
              <p className="text-[0.85rem] text-ink-subtle">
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
                    className="rounded-xl border border-border bg-surface p-3.5"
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

                    <div className="relative mt-2.5 h-3 overflow-hidden rounded-full bg-surface-muted">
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

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[0.76rem] text-ink-muted">
                      <span>
                        Sources: {load.source_drugs.join(" + ")}
                      </span>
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

          {/* FDC Brand Decomposition Cards */}
          <div className="rounded-2xl border border-border bg-canvas p-5 lg:col-span-5">
            <h3 className="mb-3 flex items-center gap-2 text-[0.9rem] font-semibold text-ink">
              <Pill className="h-4 w-4 text-teal" aria-hidden="true" />
              <span>Brand to molecule map</span>
            </h3>
            {fdcGroups.size === 0 ? (
              <p className="text-[0.84rem] text-ink-subtle">
                No mappings recorded.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {Array.from(fdcGroups.entries()).map(([brand, items]) => {
                  const isFdc = items.some((i) => i.is_fdc) || items.length > 1;
                  return (
                    <li
                      key={brand}
                      className="rounded-xl border border-border bg-surface px-3.5 py-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[0.88rem] font-semibold text-ink">
                          {brand}
                        </span>
                        {isFdc && (
                          <span className="rounded-full bg-amber-fill px-2 py-0.5 text-[0.66rem] font-bold uppercase tracking-wide text-amber">
                            FDC
                          </span>
                        )}
                      </div>
                      <ul className="mt-1.5 space-y-1 text-[0.78rem] text-ink-muted">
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

      {/* Strip Cross-Match Section */}
      {session.strip_matches.length > 0 && (
        <section aria-label="Blister strip cross-match" className="mb-8">
          <h2 className="mb-3 text-[1.1rem] font-semibold text-ink">
            Prescription vs. physical pill strip check
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {session.strip_matches.map((match) => (
              <StripMatchRow key={match.id} match={match} />
            ))}
          </div>
        </section>
      )}

      {/* Zero-Jargon Visual Pill Timeline (INV-05) */}
      <section aria-label="Visual daily pill timeline" className="mb-8">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[1.1rem] font-semibold text-ink">
            Daily pill schedule
          </h2>
          <span className="text-[0.76rem] font-medium text-ink-subtle">
            SOS, PRN, and unconfirmed timings stay in As Needed / Confirm Timing
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <TimelineSlot
            title="Morning"
            subtitle="After waking / breakfast"
            icon={<Sunrise className="h-4 w-4" aria-hidden="true" />}
            items={timeline.morning}
          />
          <TimelineSlot
            title="Afternoon"
            subtitle="Midday / lunch"
            icon={<Sun className="h-4 w-4" aria-hidden="true" />}
            items={timeline.afternoon}
          />
          <TimelineSlot
            title="Night"
            subtitle="Dinner / bedtime"
            icon={<Moon className="h-4 w-4" aria-hidden="true" />}
            items={timeline.night}
          />
          <TimelineSlot
            title="As Needed / Confirm Timing"
            subtitle="Do not take on a fixed schedule"
            icon={<Clock className="h-4 w-4" aria-hidden="true" />}
            items={timeline.as_needed_or_confirm}
            isAsNeeded
          />
        </div>
      </section>

      {/* FHIR R4 Preview Modal (INV-09) */}
      {fhirBundle !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="ABDM FHIR R4 Bundle preview"
          data-testid="fhir-preview-modal"
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-xs"
        >
          <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border-strong bg-canvas">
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
                className="rounded-lg p-2 text-ink-muted hover:bg-surface hover:text-ink"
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
                  className="rounded-lg border border-border px-3.5 py-2 text-[0.82rem] font-medium text-ink hover:bg-surface"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => downloadFhirJson(fhirBundle)}
                  data-testid="fhir-download-confirm"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal px-4 py-2 text-[0.85rem] font-semibold text-canvas hover:bg-teal-dark"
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

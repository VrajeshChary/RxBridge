import { useRef, useState, type DragEvent } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  Lock,
  RefreshCw,
  ShieldAlert,
  Upload,
  X,
} from "lucide-react";
import type {
  DemoScenarioSummary,
  QualityRejectError,
  ScenarioId,
} from "../types/rx";
import { DEMO_SCENARIO_LABELS, formatDocumentType } from "../lib/domain";
import {
  prepareUploadFile,
  type PreparedUploadFile,
} from "../lib/imagePrep";
import { PipelineTrace } from "./PipelineTrace";

export interface UploadPanelProps {
  scenarios: readonly DemoScenarioSummary[];
  ephemeral: boolean;
  isExtracting: boolean;
  isLoadingScenario: ScenarioId | null;
  qualityError: QualityRejectError | null;
  generalError: string | null;
  generalErrorRetryable?: boolean;
  wipeNotice: string | null;
  onExtract: (rxFiles: File[], stripFiles: File[]) => void;
  onLaunchDemo: (scenarioId: ScenarioId) => void;
  onDismissErrors: () => void;
}

const FALLBACK_SCENARIO_ORDER: readonly ScenarioId[] = [
  "scenario-a",
  "scenario-b",
  "scenario-c",
];

const BASELINE_METRICS = [
  { value: "44.5%", label: "Handwritten prescriptions rated illegible", source: "IJBCP" },
  { value: "33.7%", label: "Seniors taking five or more daily drugs", source: "PMC" },
  { value: "18-20%", label: "Readmission rise from dosing errors", source: "IJPRD" },
  { value: "$42B", label: "Annual global cost of medication harm", source: "WHO" },
] as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UploadPanel({
  scenarios,
  ephemeral,
  isExtracting,
  isLoadingScenario,
  qualityError,
  generalError,
  generalErrorRetryable = false,
  wipeNotice,
  onExtract,
  onLaunchDemo,
  onDismissErrors,
}: UploadPanelProps) {
  const [rxFiles, setRxFiles] = useState<PreparedUploadFile[]>([]);
  const [stripFiles, setStripFiles] = useState<PreparedUploadFile[]>([]);
  const [isPreparing, setIsPreparing] = useState(false);
  const [dragTarget, setDragTarget] = useState<"rx" | "strip" | null>(null);

  const rxInputRef = useRef<HTMLInputElement | null>(null);
  const rxCameraRef = useRef<HTMLInputElement | null>(null);
  const stripInputRef = useRef<HTMLInputElement | null>(null);

  async function addFiles(target: "rx" | "strip", list: FileList | null) {
    if (!list || list.length === 0) return;
    onDismissErrors();
    setIsPreparing(true);
    try {
      const incoming = Array.from(list);
      const prepared = await Promise.all(incoming.map((f) => prepareUploadFile(f)));
      if (target === "rx") {
        setRxFiles((prev) => [...prev, ...prepared]);
      } else {
        setStripFiles((prev) => [...prev, ...prepared]);
      }
    } finally {
      setIsPreparing(false);
    }
  }

  function removeFile(target: "rx" | "strip", index: number) {
    if (target === "rx") {
      setRxFiles((prev) => prev.filter((_, i) => i !== index));
    } else {
      setStripFiles((prev) => prev.filter((_, i) => i !== index));
    }
  }

  function handleDrop(target: "rx" | "strip", event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragTarget(null);
    void addFiles(target, event.dataTransfer.files);
  }

  function handleSubmit() {
    if (rxFiles.length === 0 || isExtracting || isPreparing) return;
    onExtract(
      rxFiles.map((p) => p.file),
      stripFiles.map((p) => p.file),
    );
  }

  function handleRetakeReset() {
    setRxFiles([]);
    onDismissErrors();
    rxInputRef.current?.click();
  }

  const demoCards = FALLBACK_SCENARIO_ORDER.map((id) => {
    const serverCard = scenarios.find((s) => s.id === id);
    const localMeta = DEMO_SCENARIO_LABELS[id];
    return {
      id,
      title: serverCard?.title ?? `${localMeta.shortTitle}: ${localMeta.chipTitle}`,
      subtitle: serverCard?.subtitle ?? localMeta.tag,
      description: serverCard?.description ?? localMeta.blurb,
      highlightTag: serverCard?.highlight_tag ?? localMeta.tag,
      expectedGate: serverCard?.expected_gate ?? id === "scenario-b",
    };
  });

  const hasBlurryQueuedFile = [...rxFiles, ...stripFiles].some(
    (item) => item.qualityLevel === "blurry" || item.qualityLevel === "warn",
  );

  return (
    <section className="rx-fade-in mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      {/* Wipe confirmation notice */}
      {wipeNotice !== null && (
        <div
          role="status"
          data-testid="wipe-notice"
          className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-teal/30 bg-teal-tint px-4 py-3 text-[0.875rem] text-teal-dark"
        >
          <span className="font-medium">{wipeNotice}</span>
          <button
            type="button"
            onClick={onDismissErrors}
            className="rounded-md p-1 hover:bg-teal/10"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Hero header */}
      <div className="mb-8 max-w-3xl">
        <h1 className="text-[2rem] font-semibold leading-[1.12] tracking-[-0.03em] text-ink sm:text-[2.4rem]">
          Scan Prescription &amp; Strips
        </h1>
        <p className="text-muted-accessible mt-2.5 text-[1rem] leading-relaxed text-ink-muted">
          Upload prescription photos, discharge PDFs, or blister strips to review each line beside its bounding box and check for duplicate active ingredients.
        </p>
      </div>

      {/* INV-04 Quality Reject Retake Prompt */}
      {qualityError !== null && (
        <div
          role="alert"
          data-testid="quality-reject-alert"
          className="mb-6 rounded-xl border border-amber-border bg-amber-fill p-5 text-ink"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber text-canvas">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[1rem] font-semibold text-ink">
                    Retake required before extraction
                  </h2>
                  {qualityError.quality_check.document_type && (
                    <span
                      data-testid="quality-reject-doctype"
                      className="rounded-full border border-amber-border/60 bg-canvas px-2.5 py-0.5 text-[0.72rem] font-semibold text-ink"
                    >
                      Detected: {formatDocumentType(qualityError.quality_check.document_type)}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[0.9rem] font-medium text-ink">
                  {qualityError.retake_prompt}
                </p>
                {qualityError.quality_check.issues.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-[0.85rem] text-ink-muted">
                    {qualityError.quality_check.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                )}
                <p className="mt-3 text-[0.8rem] font-medium text-amber">
                  Zero medications were extracted to prevent unsafe guesses. Hold the camera flat in bright light and fill the frame with the prescription.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRetakeReset}
              className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-ink px-4 py-2.5 text-[0.85rem] font-semibold text-canvas transition-colors hover:bg-teal"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Upload clearer photo</span>
            </button>
          </div>
        </div>
      )}

      {/* General extraction / HTTP 503 upstream error */}
      {generalError !== null && qualityError === null && (
        <div
          role="alert"
          data-testid="general-error-alert"
          className="mb-6 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-crimson-border/50 bg-crimson-fill p-4 text-[0.9rem] text-crimson"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{generalError}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {generalErrorRetryable && rxFiles.length > 0 && (
              <button
                type="button"
                disabled={isExtracting}
                onClick={handleSubmit}
                data-testid="extract-retry-btn"
                className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-[0.8rem] font-semibold text-canvas transition-colors hover:bg-teal disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
            )}
            <button
              type="button"
              onClick={onDismissErrors}
              className="rounded-md p-1 hover:bg-crimson/10"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Simultaneous dual upload zones */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Zone 1: Prescription / Discharge PDF */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragTarget("rx");
          }}
          onDragLeave={() => setDragTarget(null)}
          onDrop={(e) => handleDrop("rx", e)}
          className={`flex flex-col justify-between rounded-2xl border bg-canvas p-6 transition-colors ${
            dragTarget === "rx"
              ? "border-teal bg-teal-tint/50"
              : "border-border hover:border-border-strong"
          }`}
        >
          <div>
            <div>
              <h2 className="text-[1.05rem] font-semibold text-ink">
                Prescription or discharge PDF
              </h2>
              <p className="text-muted-accessible mt-0.5 text-[0.82rem] text-ink-subtle">
                JPEG, PNG, WEBP, or multi-page PDF up to 10 MB.
              </p>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap">
              <button
                type="button"
                onClick={() => rxInputRef.current?.click()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-surface px-2.5 py-2.5 text-[0.85rem] font-medium text-ink transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:gap-2 sm:px-4"
              >
                <Upload className="h-4 w-4 shrink-0 text-teal" aria-hidden="true" />
                <span className="whitespace-nowrap">Choose files</span>
              </button>
              <button
                type="button"
                onClick={() => rxCameraRef.current?.click()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border bg-canvas px-2.5 py-2.5 text-[0.85rem] font-medium text-ink transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:gap-2 sm:px-4"
              >
                <Camera className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                <span className="whitespace-nowrap">Capture photo</span>
              </button>
              <input
                ref={rxInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp,application/pdf"
                className="hidden"
                data-testid="rx-file-input"
                onChange={(e) => {
                  void addFiles("rx", e.target.files);
                  e.target.value = "";
                }}
              />
              <input
                ref={rxCameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  void addFiles("rx", e.target.files);
                  e.target.value = "";
                }}
              />
            </div>

            {rxFiles.length > 0 ? (
              <ul className="mt-4 space-y-2" aria-label="Selected prescription files">
                {rxFiles.map((item, idx) => (
                  <li
                    key={`${item.originalName}-${idx}`}
                    data-testid={`rx-queued-file-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-[0.82rem]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-ink">
                        {item.originalName}
                      </span>
                      <span
                        data-testid={`quality-badge-${idx}`}
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[0.68rem] font-semibold ${
                          item.qualityLevel === "blurry"
                            ? "bg-crimson-fill text-crimson"
                            : item.qualityLevel === "warn"
                              ? "bg-amber-fill text-amber"
                              : item.qualityLevel === "crisp"
                                ? "bg-teal-tint text-teal-dark"
                                : "bg-surface-muted text-ink-subtle"
                        }`}
                      >
                        {item.qualityLabel}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="tabular-nums text-ink-subtle">
                        {formatBytes(item.preparedBytes)}
                        {item.compressed ? " (optimized)" : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeFile("rx", idx)}
                        aria-label={`Remove ${item.originalName}`}
                        className="rounded p-1 text-ink-subtle hover:bg-surface-muted hover:text-crimson"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 border-t border-dashed border-border pt-3 text-[0.82rem] text-ink-subtle">
                Drop prescription photos or discharge PDFs here. Duplicate pages merge automatically.
              </p>
            )}
          </div>
        </div>

        {/* Zone 2: Physical Blister Strips (optional) */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragTarget("strip");
          }}
          onDragLeave={() => setDragTarget(null)}
          onDrop={(e) => handleDrop("strip", e)}
          className={`flex flex-col justify-between rounded-2xl border bg-canvas p-6 transition-colors ${
            dragTarget === "strip"
              ? "border-teal bg-teal-tint/50"
              : "border-border hover:border-border-strong"
          }`}
        >
          <div>
            <div>
              <h2 className="text-[1.05rem] font-semibold text-ink">
                Physical blister strips
              </h2>
              <p className="text-muted-accessible mt-0.5 text-[0.82rem] text-ink-subtle">
                Optional. Compare dispensed tablets against prescribed strength.
              </p>
            </div>

            <div className="mt-5 flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => stripInputRef.current?.click()}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface px-4 py-2.5 text-[0.85rem] font-medium text-ink transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:w-auto"
              >
                <Upload className="h-4 w-4 text-teal" aria-hidden="true" />
                <span>Add strip photos</span>
              </button>
              <input
                ref={stripInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                data-testid="strip-file-input"
                onChange={(e) => {
                  void addFiles("strip", e.target.files);
                  e.target.value = "";
                }}
              />
            </div>

            {stripFiles.length > 0 ? (
              <ul className="mt-4 space-y-2" aria-label="Selected blister strip files">
                {stripFiles.map((item, idx) => (
                  <li
                    key={`${item.originalName}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-[0.82rem]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-ink">
                        {item.originalName}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[0.68rem] font-semibold ${
                          item.qualityLevel === "blurry"
                            ? "bg-crimson-fill text-crimson"
                            : item.qualityLevel === "warn"
                              ? "bg-amber-fill text-amber"
                              : item.qualityLevel === "crisp"
                                ? "bg-teal-tint text-teal-dark"
                                : "bg-surface-muted text-ink-subtle"
                        }`}
                      >
                        {item.qualityLabel}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="tabular-nums text-ink-subtle">
                        {formatBytes(item.preparedBytes)}
                        {item.compressed ? " (optimized)" : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeFile("strip", idx)}
                        aria-label={`Remove ${item.originalName}`}
                        className="rounded p-1 text-ink-subtle hover:bg-surface-muted hover:text-crimson"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 border-t border-dashed border-border pt-3 text-[0.82rem] text-ink-subtle">
                Drop foil strip photos here, or add them later in the Audit Room.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Inline non-blocking client-side blur warning */}
      {hasBlurryQueuedFile && (
        <div
          role="status"
          data-testid="client-blur-warning"
          className="mt-4 flex items-center gap-2.5 rounded-xl border border-amber-border bg-amber-fill px-4 py-2.5 text-[0.84rem] text-ink"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber" aria-hidden="true" />
          <span>
            Photo appears blurry. Retake in bright light for sharper extraction, or continue to upload.
          </span>
        </div>
      )}

      {/* Primary Extract CTA + Privacy Notice */}
      <div className="mt-5 flex flex-col gap-4 rounded-2xl border border-border bg-surface px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5 text-[0.83rem] text-ink-muted">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-teal" aria-hidden="true" />
          <p>
            <strong className="font-semibold text-ink">
              Ephemeral Session (Auto-Wipe) is {ephemeral ? "on" : "off"}.
            </strong>{" "}
            {ephemeral
              ? "Uploaded photos and session data delete automatically when you close this tab."
              : "Use the header toggle for automatic tab-close cleanup, or click Wipe Patient Data at any time."}
          </p>
        </div>

        <button
          type="button"
          disabled={rxFiles.length === 0 || isExtracting || isPreparing}
          onClick={handleSubmit}
          data-testid="extract-submit-btn"
          className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-2 rounded-lg bg-teal px-5 py-2.5 text-[0.9rem] font-semibold text-canvas transition-colors hover:bg-teal-dark disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:w-auto"
        >
          <span>
            {isPreparing
              ? "Checking image quality..."
              : isExtracting
                ? "Extracting medications..."
                : "Extract and open Audit Room"}
          </span>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Live AI pipeline trace while extracting */}
      {isExtracting && (
        <div className="mt-4">
          <PipelineTrace mode="active" activePhase="extract" />
        </div>
      )}

      {/* Sample clinical cases for first-time exploration */}
      <div className="mt-12">
        <div className="mb-4">
          <h2 className="text-[1.25rem] font-semibold tracking-[-0.02em] text-ink">
            Try a sample clinical case
          </h2>
          <p className="text-muted-accessible mt-1 text-[0.88rem] text-ink-muted">
            No prescription on hand? Open a real-world sample to inspect extraction, dose math, and strip verification.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {demoCards.map((card) => {
            const isBusy = isLoadingScenario === card.id;

            return (
              <button
                key={card.id}
                type="button"
                disabled={isLoadingScenario !== null}
                onClick={() => onLaunchDemo(card.id)}
                data-testid={`demo-card-${card.id}`}
                className="group flex flex-col justify-between rounded-2xl border border-border bg-canvas p-5 text-left transition-colors hover:border-teal hover:bg-teal-tint/25 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-[0.7rem] font-semibold uppercase tracking-wide text-ink-muted">
                      {card.highlightTag}
                    </span>
                    <span className="text-[0.72rem] font-medium uppercase tracking-wide text-ink-subtle">
                      {DEMO_SCENARIO_LABELS[card.id].shortTitle}
                    </span>
                  </div>
                  <h3 className="mt-3 text-[1.05rem] font-semibold tracking-[-0.015em] text-ink">
                    {card.title}
                  </h3>
                  <p className="text-muted-accessible mt-1.5 text-[0.85rem] leading-relaxed text-ink-muted">
                    {card.description}
                  </p>
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-border pt-3 text-[0.82rem] font-semibold text-teal-dark">
                  <span>{isBusy ? "Opening sample..." : "Open sample"}</span>
                  <ArrowRight
                    className="h-4 w-4 transition-transform group-hover:translate-x-1"
                    aria-hidden="true"
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Clinical problem baselines */}
      <div className="mt-12 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border lg:grid-cols-4">
        {BASELINE_METRICS.map((metric) => (
          <div key={metric.label} className="bg-surface p-5">
            <p className="tabular-nums text-[1.6rem] font-semibold tracking-[-0.03em] text-ink">
              {metric.value}
            </p>
            <p className="text-muted-accessible mt-1 text-[0.8rem] leading-snug text-ink-muted">
              {metric.label}
            </p>
            <p className="mt-2 text-[0.68rem] font-semibold uppercase tracking-wider text-ink-subtle">
              Source: {metric.source}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

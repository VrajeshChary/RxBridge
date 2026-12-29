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
  const [optionalStripsOpen, setOptionalStripsOpen] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const [dragTarget, setDragTarget] = useState<"rx" | "strip" | null>(null);

  const rxInputRef = useRef<HTMLInputElement | null>(null);
  const rxCameraRef = useRef<HTMLInputElement | null>(null);
  const stripInputRef = useRef<HTMLInputElement | null>(null);
  const stripCameraRef = useRef<HTMLInputElement | null>(null);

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
        setOptionalStripsOpen(true);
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
    <section className="rx-fade-in mx-auto max-w-7xl px-4 py-4 sm:px-6 sm:py-9 lg:px-8">
      {/* Wipe confirmation notice */}
      {wipeNotice !== null && (
        <div
          role="status"
          data-testid="wipe-notice"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-teal/30 bg-teal-tint px-4 py-3 text-[0.875rem] text-teal-dark sm:mb-6"
        >
          <span className="font-medium">{wipeNotice}</span>
          <button
            type="button"
            onClick={onDismissErrors}
            className="min-h-[38px] min-w-[38px] rounded-md p-1 hover:bg-teal/10"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Hero header */}
      <div className="mb-5 max-w-3xl sm:mb-8">
        <h1 className="text-[1.6rem] font-semibold leading-[1.14] tracking-[-0.03em] text-ink sm:text-[2.3rem]">
          Check Your Prescription
        </h1>
        <p className="text-muted-accessible mt-2 text-[0.95rem] leading-relaxed text-ink-muted sm:text-[1rem]">
          Take a photo of your prescription. We check for duplicate medicines, make a daily pill chart, and explain it in your language.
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
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-5">
        {/* Zone 1: Prescription / Discharge PDF (Primary focus) */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragTarget("rx");
          }}
          onDragLeave={() => setDragTarget(null)}
          onDrop={(e) => handleDrop("rx", e)}
          className={`flex flex-col justify-between rounded-2xl border bg-canvas p-5 transition-colors sm:p-6 ${
            dragTarget === "rx"
              ? "border-teal bg-teal-tint/50"
              : "border-border hover:border-border-strong"
          }`}
        >
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="rounded-full bg-teal-tint px-2.5 py-0.5 text-[0.68rem] font-bold uppercase tracking-wider text-teal-dark">
                Step 1 · Required
              </span>
              {rxFiles.length > 0 && (
                <span className="rounded-full bg-teal px-2.5 py-0.5 text-[0.68rem] font-bold text-canvas">
                  {rxFiles.length} ready
                </span>
              )}
            </div>

            <div className="mt-2.5">
              <h2 className="text-[1.15rem] font-semibold text-ink">
                Add Your Prescription
              </h2>
              <p className="text-muted-accessible mt-0.5 text-[0.86rem] text-ink-muted">
                Works with handwritten paper, doctor notes, or hospital PDFs.
              </p>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => rxCameraRef.current?.click()}
                className="inline-flex min-h-[54px] items-center justify-center gap-2 rounded-xl bg-teal px-4 py-3 text-[0.98rem] font-semibold text-canvas transition-colors hover:bg-teal-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                <Camera className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span>Take Prescription Photo</span>
              </button>
              <button
                type="button"
                onClick={() => rxInputRef.current?.click()}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-border-strong bg-surface px-4 py-2.5 text-[0.92rem] font-medium text-ink transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                <Upload className="h-4 w-4 shrink-0 text-teal" aria-hidden="true" />
                <span>Choose Photo or PDF</span>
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
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="tabular-nums text-ink-subtle">
                        {formatBytes(item.preparedBytes)}
                        {item.compressed ? " (optimized)" : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeFile("rx", idx)}
                        aria-label={`Remove ${item.originalName}`}
                        className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-ink-subtle hover:bg-surface-muted hover:text-crimson"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <>
                <p className="mt-3.5 border-t border-dashed border-border pt-3 text-[0.82rem] text-ink-muted sm:hidden">
                  Tip: Place the paper flat in bright light so every line is sharp.
                </p>
                <p className="mt-4 hidden border-t border-dashed border-border pt-3 text-[0.82rem] text-ink-subtle sm:block">
                  Drop prescription photos or discharge PDFs here. Duplicate pages merge automatically.
                </p>
              </>
            )}
          </div>
        </div>

        {/* Zone 2: Physical Blister Strips (optional, collapsed on < lg until toggled or files added) */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragTarget("strip");
          }}
          onDragLeave={() => setDragTarget(null)}
          onDrop={(e) => handleDrop("strip", e)}
          className={`flex flex-col justify-between rounded-2xl border bg-canvas p-4 transition-colors sm:p-6 ${
            dragTarget === "strip"
              ? "border-teal bg-teal-tint/50"
              : "border-border hover:border-border-strong"
          }`}
        >
          <div>
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-[0.68rem] font-bold uppercase tracking-wider text-ink-muted">
                  Step 2 · Optional
                </span>
                <h2 className="mt-2 text-[1.05rem] font-semibold text-ink">
                  Have your tablet strips?
                </h2>
                <p className="text-muted-accessible mt-0.5 text-[0.84rem] text-ink-muted">
                  Check if the pharmacy gave the exact strength written by the doctor.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOptionalStripsOpen((prev) => !prev)}
                aria-expanded={optionalStripsOpen || stripFiles.length > 0}
                className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-[0.82rem] font-semibold text-ink hover:bg-surface-muted lg:hidden"
              >
                {optionalStripsOpen || stripFiles.length > 0 ? "Hide" : "+ Add"}
              </button>
            </div>

            {/* Keep inputs always mounted for reliable test & file access */}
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
            <input
              ref={stripCameraRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                void addFiles("strip", e.target.files);
                e.target.value = "";
              }}
            />

            <div className={optionalStripsOpen || stripFiles.length > 0 ? "block" : "hidden lg:block"}>
              <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => stripCameraRef.current?.click()}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-teal/50 bg-teal-tint/60 px-4 py-2.5 text-[0.9rem] font-semibold text-teal-dark transition-colors hover:bg-teal-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Take Strip Photo</span>
                </button>
                <button
                  type="button"
                  onClick={() => stripInputRef.current?.click()}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-border-strong bg-surface px-4 py-2.5 text-[0.9rem] font-medium text-ink transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  <Upload className="h-4 w-4 shrink-0 text-teal" aria-hidden="true" />
                  <span>Choose Strip Photo</span>
                </button>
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
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="tabular-nums text-ink-subtle">
                          {formatBytes(item.preparedBytes)}
                          {item.compressed ? " (optimized)" : ""}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeFile("strip", idx)}
                          aria-label={`Remove ${item.originalName}`}
                          className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-ink-subtle hover:bg-surface-muted hover:text-crimson"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-4 border-t border-dashed border-border pt-3 text-[0.82rem] text-ink-subtle">
                  You can skip this now and add tablet strip photos on the next step.
                </p>
              )}
            </div>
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

      {/* Primary Extract CTA — sticky thumb-zone bar on mobile only once a file is queued */}
      <div
        className={`mt-5 rounded-2xl border border-border bg-surface px-4 py-3.5 sm:px-5 sm:py-4 ${
          rxFiles.length > 0
            ? "sticky bottom-0 z-30 -mx-4 rounded-none border-x-0 border-b-0 border-t-border-strong bg-canvas/95 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm sm:static sm:mx-0 sm:rounded-2xl sm:border sm:border-border sm:bg-surface"
            : ""
        }`}
      >
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center justify-between gap-2 text-[0.84rem] text-ink-muted sm:justify-start">
            {rxFiles.length === 0 ? (
              <>
                <span>Add a prescription photo above to continue.</span>
                <a
                  href="#sample-prescriptions"
                  className="shrink-0 font-semibold text-teal-dark hover:underline sm:ml-2"
                >
                  Or try a sample ↓
                </a>
              </>
            ) : (
              <span className="font-semibold text-teal-dark">
                {rxFiles.length} prescription {rxFiles.length === 1 ? "file" : "files"} ready. Tap below to continue.
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={rxFiles.length === 0 || isExtracting || isPreparing}
            onClick={handleSubmit}
            data-testid="extract-submit-btn"
            className="inline-flex min-h-[52px] w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-teal px-5 py-3 text-[0.95rem] font-semibold text-canvas transition-colors hover:bg-teal-dark disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:w-auto"
          >
            <span>
              {isPreparing
                ? "Checking photo sharpness..."
                : isExtracting
                  ? "Reading your prescription..."
                  : "Read My Prescription"}
            </span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Plain privacy note */}
      <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-border bg-surface/70 px-4 py-3 text-[0.82rem] text-ink-muted">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-teal" aria-hidden="true" />
        <p>
          <strong className="font-semibold text-ink">
            Auto-Delete is {ephemeral ? "On" : "Off"}:
          </strong>{" "}
          {ephemeral
            ? "Your photos are erased automatically when you close this page."
            : "Tap Auto-Delete in the top bar to erase photos automatically when closing this page."}
        </p>
      </div>

      {/* Live AI pipeline trace while extracting */}
      {isExtracting && (
        <div className="mt-4">
          <PipelineTrace mode="active" activePhase="extract" />
        </div>
      )}

      {/* Sample clinical cases for first-time exploration */}
      <div id="sample-prescriptions" className="mt-10 scroll-mt-24 sm:mt-12">
        <div className="mb-4">
          <h2 className="text-[1.25rem] font-semibold tracking-[-0.02em] text-ink">
            Try a Sample Prescription
          </h2>
          <p className="text-muted-accessible mt-1 text-[0.88rem] text-ink-muted">
            No prescription nearby? Tap an example below to see how it works.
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

                <div className="mt-5 flex items-center justify-between border-t border-border pt-3 text-[0.85rem] font-semibold text-teal-dark">
                  <span>{isBusy ? "Opening example..." : "Try This Example"}</span>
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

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
import { motion, useScroll, useTransform } from "framer-motion";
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
import {
  HERO_ITEM_ANIMATE,
  HERO_ITEM_INITIAL,
  HERO_REVEAL_DELAYS,
  STAGGER_CONTAINER,
  STAGGER_ITEM,
  createRevealTransition,
} from "../lib/motion";
import { AnimatedNumber } from "./AnimatedNumber";
import { PipelineTrace } from "./PipelineTrace";
import { WebGLHeroCanvas } from "./WebGLHeroCanvas";

export interface UploadPanelProps {
  scenarios: readonly DemoScenarioSummary[];
  ephemeral: boolean;
  largeText?: boolean;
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
  {
    value: "44.5%",
    label: "Handwritten prescriptions rated illegible",
    source: "IJBCP",
  },
  {
    value: "33.7%",
    label: "Seniors taking five or more daily drugs",
    source: "PMC",
  },
  {
    value: "18-20%",
    label: "Readmission rise from dosing errors",
    source: "IJPRD",
  },
  {
    value: "$42B",
    label: "Annual global cost of medication harm",
    source: "WHO",
  },
] as const;

interface SpecimenItem {
  id: string;
  brand: string;
  strength: string;
  confidence: number;
  molecules: string;
  statusLabel: string;
  box: { x: number; y: number; width: number; height: number };
  scenarioId: ScenarioId;
  scenarioCta: string;
  needsReview: boolean;
}

const SPECIMEN_ITEMS: readonly [SpecimenItem, SpecimenItem, SpecimenItem] = [
  {
    id: "dolo",
    brand: "Dolo 650",
    strength: "650 mg · 1-1-1",
    confidence: 0.96,
    molecules: "Paracetamol 650 mg",
    statusLabel: "Verified box",
    box: { x: 24, y: 66, width: 246, height: 34 },
    scenarioId: "scenario-a",
    scenarioCta: "Launch duplicate-molecule demo",
    needsReview: false,
  },
  {
    id: "combiflam",
    brand: "Combiflam",
    strength: "400/325 mg · 1-0-1",
    confidence: 0.91,
    molecules: "Ibuprofen 400 + Paracetamol 325 mg",
    statusLabel: "FDC split",
    box: { x: 24, y: 112, width: 274, height: 34 },
    scenarioId: "scenario-a",
    scenarioCta: "Launch FDC decomposition demo",
    needsReview: false,
  },
  {
    id: "augmentin",
    brand: "Augmentin 625",
    strength: "625 mg · confirm",
    confidence: 0.62,
    molecules: "Amoxicillin 500 + Clavulanate 125 mg",
    statusLabel: "HITL review",
    box: { x: 24, y: 158, width: 262, height: 34 },
    scenarioId: "scenario-b",
    scenarioCta: "Launch HITL gate demo",
    needsReview: true,
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function CornerBrackets({ active }: { active: boolean }) {
  const colorClass = active ? "border-teal" : "border-border-strong";
  const insetClass = active ? "scale-100 opacity-100" : "scale-95 opacity-60";
  return (
    <>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -top-px -left-px h-3 w-3 border-t-2 border-l-2 transition-all duration-150 ${colorClass} ${insetClass}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -top-px -right-px h-3 w-3 border-t-2 border-r-2 transition-all duration-150 ${colorClass} ${insetClass}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-px -left-px h-3 w-3 border-b-2 border-l-2 transition-all duration-150 ${colorClass} ${insetClass}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute -bottom-px -right-px h-3 w-3 border-b-2 border-r-2 transition-all duration-150 ${colorClass} ${insetClass}`}
      />
    </>
  );
}

export function UploadPanel({
  scenarios,
  ephemeral,
  largeText = false,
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
  const [activeSpecimenId, setActiveSpecimenId] = useState<string>("augmentin");

  const heroRef = useRef<HTMLDivElement | null>(null);
  const rxInputRef = useRef<HTMLInputElement | null>(null);
  const rxCameraRef = useRef<HTMLInputElement | null>(null);
  const stripInputRef = useRef<HTMLInputElement | null>(null);

  const { scrollYProgress: heroScrollProgress } = useScroll({
    target: heroRef,
    offset: ["start start", "end start"],
  });
  const heroParallaxY = useTransform(heroScrollProgress, [0, 1], [0, 24]);

  async function addFiles(target: "rx" | "strip", list: FileList | null) {
    if (!list || list.length === 0) return;
    onDismissErrors();
    setIsPreparing(true);
    try {
      const incoming = Array.from(list);
      const prepared = await Promise.all(
        incoming.map((f) => prepareUploadFile(f)),
      );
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

  function handleDrop(
    target: "rx" | "strip",
    event: DragEvent<HTMLDivElement>,
  ) {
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
      title:
        serverCard?.title ?? `${localMeta.shortTitle}: ${localMeta.chipTitle}`,
      subtitle: serverCard?.subtitle ?? localMeta.tag,
      description: serverCard?.description ?? localMeta.blurb,
      highlightTag: serverCard?.highlight_tag ?? localMeta.tag,
      expectedGate: serverCard?.expected_gate ?? id === "scenario-b",
    };
  });

  const hasBlurryQueuedFile = [...rxFiles, ...stripFiles].some(
    (item) => item.qualityLevel === "blurry" || item.qualityLevel === "warn",
  );

  const activeSpecimen =
    SPECIMEN_ITEMS.find((item) => item.id === activeSpecimenId) ??
    SPECIMEN_ITEMS[0];

  return (
    <section className="overflow-x-clip bg-canvas">
      {/* Wipe confirmation notice */}
      {wipeNotice !== null && (
        <div className="border-b border-teal/30 bg-teal-tint">
          <div
            role="status"
            data-testid="wipe-notice"
            className="mx-auto flex max-w-[1360px] items-center justify-between gap-3 px-5 py-3 text-[0.875rem] text-teal-dark md:px-10"
          >
            <span className="font-medium">{wipeNotice}</span>
            <button
              type="button"
              onClick={onDismissErrors}
              className="rounded-sm p-1 transition-colors hover:bg-teal/10"
              aria-label="Dismiss notification"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Hero section with subtle WebGL molecular lattice + scroll-linked parallax */}
      <div
        ref={heroRef}
        className="relative overflow-hidden border-b border-border bg-canvas"
      >
        <motion.div
          style={{ y: heroParallaxY }}
          className="pointer-events-none absolute inset-0"
        >
          <WebGLHeroCanvas disabled={largeText} />
        </motion.div>

        <div className="relative z-10 mx-auto grid max-w-[1360px] grid-cols-4 gap-x-6 gap-y-8 px-5 py-12 md:grid-cols-12 md:px-10 md:py-20">
          {/* Left column: 4-step orchestrated Swiss editorial hero + dual upload workspace */}
          <div className="col-span-4 min-w-0 md:col-span-7">
            <motion.p
              initial={HERO_ITEM_INITIAL}
              animate={HERO_ITEM_ANIMATE}
              transition={createRevealTransition(HERO_REVEAL_DELAYS.eyebrow)}
              className="type-eyebrow"
            >
              Clinical medication reconciliation · ABDM FHIR R4
            </motion.p>

            <motion.h1
              initial={HERO_ITEM_INITIAL}
              animate={HERO_ITEM_ANIMATE}
              transition={createRevealTransition(HERO_REVEAL_DELAYS.headline)}
              className="type-hero mt-3"
            >
              Scan Prescription &amp; Strips
            </motion.h1>

            <motion.div
              initial={HERO_ITEM_INITIAL}
              animate={HERO_ITEM_ANIMATE}
              transition={createRevealTransition(HERO_REVEAL_DELAYS.subtitle)}
              className="mt-4"
            >
              <p className="type-body text-muted-accessible">
                Upload prescription photos, discharge PDFs, or blister strips to
                review each extracted line beside its bounding box and verify
                daily molecule load.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded-sm border border-border bg-surface px-2.5 py-1 font-mono text-[0.7rem] text-ink-muted tabular-nums">
                  HITL gate &lt; 0.85
                </span>
                <span className="inline-flex items-center rounded-sm border border-border bg-surface px-2.5 py-1 font-mono text-[0.7rem] text-ink-muted">
                  FDC molecule split
                </span>
                <span className="inline-flex items-center rounded-sm border border-border bg-surface px-2.5 py-1 font-mono text-[0.7rem] text-ink-muted">
                  EN / TE / HI / TA
                </span>
              </div>
            </motion.div>

            {/* Step 4: Upload workspace, alerts, and primary action */}
            <motion.div
              initial={HERO_ITEM_INITIAL}
              animate={HERO_ITEM_ANIMATE}
              transition={createRevealTransition(HERO_REVEAL_DELAYS.workspace)}
              className="mt-8 space-y-4"
            >
              {/* INV-04 Quality Reject Retake Prompt */}
              {qualityError !== null && (
                <div
                  role="alert"
                  data-testid="quality-reject-alert"
                  className="rounded-sm border border-amber-border bg-amber-fill p-4 text-ink"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-amber text-canvas">
                        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-[0.95rem] font-semibold text-ink">
                            Retake required before extraction
                          </h2>
                          {qualityError.quality_check.document_type && (
                            <span
                              data-testid="quality-reject-doctype"
                              className="rounded-sm border border-amber-border/60 bg-canvas px-2 py-0.5 font-mono text-[0.68rem] font-medium text-ink"
                            >
                              Detected:{" "}
                              {formatDocumentType(
                                qualityError.quality_check.document_type,
                              )}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[0.875rem] font-medium text-ink">
                          {qualityError.retake_prompt}
                        </p>
                        {qualityError.quality_check.issues.length > 0 && (
                          <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[0.82rem] text-ink-muted">
                            {qualityError.quality_check.issues.map((issue) => (
                              <li key={issue}>{issue}</li>
                            ))}
                          </ul>
                        )}
                        <p className="mt-2 text-[0.78rem] font-medium text-amber">
                          Zero medications were extracted to prevent unsafe
                          guesses.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleRetakeReset}
                      className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-sm bg-ink px-3.5 py-2 text-[0.82rem] font-semibold text-canvas transition-colors duration-150 hover:bg-teal active:scale-[0.98]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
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
                  className="flex flex-wrap items-start justify-between gap-3 rounded-sm border border-crimson-border/60 bg-crimson-fill p-4 text-[0.875rem] text-crimson"
                >
                  <div className="flex items-start gap-2.5">
                    <ShieldAlert
                      className="mt-0.5 h-4 w-4 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{generalError}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {generalErrorRetryable && rxFiles.length > 0 && (
                      <button
                        type="button"
                        disabled={isExtracting}
                        onClick={handleSubmit}
                        data-testid="extract-retry-btn"
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-sm bg-ink px-3 py-1.5 text-[0.8rem] font-semibold text-canvas transition-colors duration-150 hover:bg-teal active:scale-[0.98] disabled:opacity-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onDismissErrors}
                      className="rounded-sm p-1 transition-colors hover:bg-crimson/10"
                      aria-label="Dismiss error"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {/* Simultaneous dual upload dropzones with optical corner-bracket lock-on */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {/* Zone 1: Prescription / Discharge PDF */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragTarget("rx");
                  }}
                  onDragLeave={() => setDragTarget(null)}
                  onDrop={(e) => handleDrop("rx", e)}
                  className={`relative flex flex-col justify-between rounded-sm border border-dashed bg-white/95 p-5 transition-colors duration-150 ${
                    dragTarget === "rx"
                      ? "border-teal bg-teal-tint/40"
                      : "border-border-strong hover:border-teal"
                  }`}
                >
                  <CornerBrackets active={dragTarget === "rx"} />
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-[1rem] font-semibold tracking-[-0.015em] text-ink">
                        Prescription or PDF
                      </h2>
                      <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-ink-subtle">
                        Required
                      </span>
                    </div>
                    <p className="text-muted-accessible mt-1 text-[0.8rem] text-ink-subtle">
                      JPEG, PNG, WEBP, or multi-page PDF up to 10 MB.
                    </p>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => rxInputRef.current?.click()}
                        className="inline-flex min-h-[40px] items-center gap-2 rounded-sm border border-border-strong bg-surface px-3.5 py-2 text-[0.82rem] font-medium text-ink transition-colors duration-150 hover:border-teal active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                      >
                        <Upload
                          className="h-3.5 w-3.5 text-teal"
                          aria-hidden="true"
                        />
                        <span>Choose files</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => rxCameraRef.current?.click()}
                        className="inline-flex min-h-[40px] items-center gap-2 rounded-sm border border-border bg-canvas px-3.5 py-2 text-[0.82rem] font-medium text-ink transition-colors duration-150 hover:border-teal active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                      >
                        <Camera
                          className="h-3.5 w-3.5 text-ink-muted"
                          aria-hidden="true"
                        />
                        <span>Capture</span>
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
                      <ul
                        className="mt-4 divide-y divide-border border-t border-border"
                        aria-label="Selected prescription files"
                      >
                        {rxFiles.map((item, idx) => (
                          <li
                            key={`${item.originalName}-${idx}`}
                            data-testid={`rx-queued-file-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-2 py-2 text-[0.8rem]"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate font-medium text-ink">
                                {item.originalName}
                              </span>
                              <span
                                data-testid={`quality-badge-${idx}`}
                                className={`shrink-0 rounded-sm px-1.5 py-0.5 font-mono text-[0.65rem] font-medium ${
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
                              <span className="font-mono text-[0.72rem] text-ink-subtle tabular-nums">
                                {formatBytes(item.preparedBytes)}
                              </span>
                              <button
                                type="button"
                                onClick={() => removeFile("rx", idx)}
                                aria-label={`Remove ${item.originalName}`}
                                className="rounded-sm p-1 text-ink-subtle transition-colors hover:bg-surface-muted hover:text-crimson"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-4 border-t border-border pt-2.5 text-[0.78rem] text-ink-subtle">
                        Drop prescription scans here. Duplicate pages merge
                        automatically.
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
                  className={`relative flex flex-col justify-between rounded-sm border border-dashed bg-white/95 p-5 transition-colors duration-150 ${
                    dragTarget === "strip"
                      ? "border-teal bg-teal-tint/40"
                      : "border-border-strong hover:border-teal"
                  }`}
                >
                  <CornerBrackets active={dragTarget === "strip"} />
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-[1rem] font-semibold tracking-[-0.015em] text-ink">
                        Blister strips
                      </h2>
                      <span className="font-mono text-[0.66rem] uppercase tracking-[0.08em] text-ink-subtle">
                        Optional
                      </span>
                    </div>
                    <p className="text-muted-accessible mt-1 text-[0.8rem] text-ink-subtle">
                      Cross-check dispensed foil strips against prescribed
                      strength.
                    </p>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => stripInputRef.current?.click()}
                        className="inline-flex min-h-[40px] items-center gap-2 rounded-sm border border-border-strong bg-surface px-3.5 py-2 text-[0.82rem] font-medium text-ink transition-colors duration-150 hover:border-teal active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                      >
                        <Upload
                          className="h-3.5 w-3.5 text-teal"
                          aria-hidden="true"
                        />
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
                      <ul
                        className="mt-4 divide-y divide-border border-t border-border"
                        aria-label="Selected blister strip files"
                      >
                        {stripFiles.map((item, idx) => (
                          <li
                            key={`${item.originalName}-${idx}`}
                            className="flex flex-wrap items-center justify-between gap-2 py-2 text-[0.8rem]"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate font-medium text-ink">
                                {item.originalName}
                              </span>
                              <span
                                className={`shrink-0 rounded-sm px-1.5 py-0.5 font-mono text-[0.65rem] font-medium ${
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
                              <span className="font-mono text-[0.72rem] text-ink-subtle tabular-nums">
                                {formatBytes(item.preparedBytes)}
                              </span>
                              <button
                                type="button"
                                onClick={() => removeFile("strip", idx)}
                                aria-label={`Remove ${item.originalName}`}
                                className="rounded-sm p-1 text-ink-subtle transition-colors hover:bg-surface-muted hover:text-crimson"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-4 border-t border-border pt-2.5 text-[0.78rem] text-ink-subtle">
                        Drop foil strip photos here, or append them in the Audit
                        Room.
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
                  className="flex items-center gap-2.5 rounded-sm border border-amber-border bg-amber-fill px-4 py-2.5 text-[0.84rem] text-ink"
                >
                  <AlertTriangle
                    className="h-4 w-4 shrink-0 text-amber"
                    aria-hidden="true"
                  />
                  <span>
                    Photo appears blurry. Retake in bright light for sharper
                    extraction, or continue to upload.
                  </span>
                </div>
              )}

              {/* Primary Extract CTA + Privacy Notice */}
              <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2.5 text-[0.8rem] text-ink-muted">
                  <Lock
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal"
                    aria-hidden="true"
                  />
                  <p>
                    <strong className="font-semibold text-ink">
                      Ephemeral Session (Auto-Wipe) is{" "}
                      {ephemeral ? "on" : "off"}.
                    </strong>{" "}
                    {ephemeral
                      ? "Uploads auto-delete on tab close."
                      : "Use Wipe Patient Data anytime."}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={rxFiles.length === 0 || isExtracting || isPreparing}
                  onClick={handleSubmit}
                  data-testid="extract-submit-btn"
                  className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-sm bg-teal px-5 py-2.5 text-[0.875rem] font-semibold text-canvas transition-colors duration-150 hover:bg-teal-dark active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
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
                <div className="pt-1">
                  <PipelineTrace mode="active" activePhase="extract" />
                </div>
              )}
            </motion.div>
          </div>

          {/* Right column: Interactive Verification Specimen card */}
          <motion.aside
            initial={HERO_ITEM_INITIAL}
            animate={HERO_ITEM_ANIMATE}
            transition={createRevealTransition(HERO_REVEAL_DELAYS.subtitle)}
            aria-label="Interactive verification specimen"
            className="col-span-4 flex flex-col justify-between border border-border bg-white md:col-span-5"
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
              <span className="type-eyebrow">
                Interactive verification specimen
              </span>
              <span className="font-mono text-[0.68rem] text-ink-subtle tabular-nums">
                {activeSpecimen.confidence.toFixed(2)} conf
              </span>
            </div>

            {/* Minimalist prescription SVG schematic with linked bounding boxes */}
            <div className="border-b border-border bg-surface/60 p-4">
              <svg
                viewBox="0 0 360 220"
                className="block h-auto w-full border border-border bg-white"
                role="img"
                aria-label="Prescription schematic with linked bounding boxes"
              >
                {/* Header lines */}
                <text
                  x="24"
                  y="32"
                  fill="#0b1220"
                  fontFamily="JetBrains Mono, monospace"
                  fontSize="10"
                  fontWeight="600"
                  letterSpacing="0.08em"
                >
                  RX · OUTPATIENT CHART
                </text>
                <text
                  x="336"
                  y="32"
                  textAnchor="end"
                  fill="#64748b"
                  fontFamily="JetBrains Mono, monospace"
                  fontSize="9"
                >
                  BOX_2D 0..1000
                </text>
                <line
                  x1="24"
                  y1="44"
                  x2="336"
                  y2="44"
                  stroke="#e2e8f0"
                  strokeWidth="1"
                />

                {SPECIMEN_ITEMS.map((item) => {
                  const isActive = item.id === activeSpecimen.id;
                  const stroke = item.needsReview ? "#d97706" : "#0d9488";
                  const fill = item.needsReview ? "#fef3c7" : "#f0fdfa";
                  return (
                    <g
                      key={item.id}
                      onMouseEnter={() => setActiveSpecimenId(item.id)}
                      onClick={() => setActiveSpecimenId(item.id)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={item.box.x}
                        y={item.box.y}
                        width={item.box.width}
                        height={item.box.height}
                        fill={isActive ? fill : "#ffffff"}
                        stroke={stroke}
                        strokeWidth={isActive ? 1.8 : 1}
                        strokeOpacity={isActive ? 1 : 0.45}
                      />
                      <text
                        x={item.box.x + 10}
                        y={item.box.y + 15}
                        fill="#0b1220"
                        fontFamily="Inter, sans-serif"
                        fontSize="10.5"
                        fontWeight="600"
                      >
                        {item.brand}
                      </text>
                      <text
                        x={item.box.x + 10}
                        y={item.box.y + 27}
                        fill="#475569"
                        fontFamily="JetBrains Mono, monospace"
                        fontSize="8.5"
                      >
                        {item.strength}
                      </text>
                      <text
                        x={item.box.x + item.box.width + 10}
                        y={item.box.y + 20}
                        fill={isActive ? stroke : "#64748b"}
                        fontFamily="JetBrains Mono, monospace"
                        fontSize="9.5"
                        fontWeight={isActive ? "600" : "400"}
                      >
                        {item.confidence.toFixed(2)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Clickable specimen rows */}
            <div className="divide-y divide-border">
              {SPECIMEN_ITEMS.map((item) => {
                const isActive = item.id === activeSpecimen.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setActiveSpecimenId(item.id)}
                    onFocus={() => setActiveSpecimenId(item.id)}
                    onClick={() => setActiveSpecimenId(item.id)}
                    className={`flex w-full min-h-[44px] items-center justify-between gap-3 px-5 py-3 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-teal ${
                      isActive
                        ? "bg-surface"
                        : "bg-white hover:bg-surface/60"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            item.needsReview ? "bg-amber" : "bg-teal"
                          }`}
                        />
                        <span className="font-display text-[0.92rem] font-semibold text-ink">
                          {item.brand}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate pl-4 text-[0.76rem] text-ink-muted">
                        {item.molecules}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p
                        className={`font-mono text-[0.82rem] font-semibold tabular-nums ${
                          item.needsReview ? "text-amber" : "text-teal-dark"
                        }`}
                      >
                        {item.confidence.toFixed(2)}
                      </p>
                      <p className="font-mono text-[0.64rem] uppercase tracking-[0.06em] text-ink-subtle">
                        {item.statusLabel}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Daily paracetamol ceiling readout + specimen CTA */}
            <div className="border-t border-border bg-surface/70 px-5 py-4">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-[0.68rem] uppercase tracking-[0.08em] text-ink-subtle">
                  Paracetamol ceiling
                </span>
                <span className="font-mono text-[0.85rem] font-semibold text-ink tabular-nums">
                  <AnimatedNumber
                    value={3775}
                    format={(n) => Math.round(n).toLocaleString("en-US")}
                  />{" "}
                  / 4,000 mg
                </span>
              </div>
              <div
                className="mt-2 h-[3px] w-full bg-border"
                aria-hidden="true"
              >
                <div className="h-full w-[94.4%] bg-amber" />
              </div>

              <button
                type="button"
                disabled={isLoadingScenario !== null}
                onClick={() => onLaunchDemo(activeSpecimen.scenarioId)}
                className="mt-4 inline-flex min-h-[42px] w-full items-center justify-between rounded-sm border border-border-strong bg-white px-4 py-2 text-[0.82rem] font-semibold text-ink transition-colors duration-150 hover:border-teal hover:text-teal-dark active:scale-[0.98] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                <span>{activeSpecimen.scenarioCta}</span>
                <ArrowRight className="h-4 w-4 text-teal" aria-hidden="true" />
              </button>
            </div>
          </motion.aside>
        </div>
      </div>

      {/* Judge Demo Scenarios section */}
      <div className="border-b border-border bg-canvas">
        <div className="mx-auto max-w-[1360px] px-5 py-16 md:px-10 md:py-24">
          <div className="mb-8 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
            <div>
              <p className="type-eyebrow">Offline verification suite</p>
              <h2 className="type-section mt-2">Judge demo scenarios</h2>
            </div>
            <p className="type-body text-muted-accessible">
              Run a pre-aligned sample prescription audit without an API key.
            </p>
          </div>

          <motion.div
            variants={STAGGER_CONTAINER}
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true, amount: 0.15 }}
            className="grid grid-cols-4 gap-x-6 gap-y-6 md:grid-cols-12"
          >
            {demoCards.map((card) => {
              const isBusy = isLoadingScenario === card.id;

              return (
                <motion.button
                  key={card.id}
                  variants={STAGGER_ITEM}
                  type="button"
                  disabled={isLoadingScenario !== null}
                  onClick={() => onLaunchDemo(card.id)}
                  data-testid={`demo-card-${card.id}`}
                  className="group col-span-4 flex flex-col justify-between rounded-sm border border-border bg-white p-6 text-left transition-colors duration-150 hover:border-teal active:scale-[0.98] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-sm bg-surface-muted px-2.5 py-0.5 font-mono text-[0.68rem] font-medium uppercase tracking-[0.06em] text-ink-muted">
                        {card.highlightTag}
                      </span>
                      <span className="font-mono text-[0.68rem] font-medium uppercase tracking-[0.08em] text-ink-subtle tabular-nums">
                        {DEMO_SCENARIO_LABELS[card.id].shortTitle}
                      </span>
                    </div>
                    <h3 className="type-card mt-4">{card.title}</h3>
                    <p className="text-muted-accessible mt-2 text-[0.875rem] leading-relaxed text-ink-muted">
                      {card.description}
                    </p>
                  </div>

                  <div className="mt-6 flex items-center justify-between border-t border-border pt-3.5 text-[0.82rem] font-semibold text-teal-dark">
                    <span>
                      {isBusy ? "Loading scenario..." : "Run scenario"}
                    </span>
                    <ArrowRight
                      className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-1"
                      aria-hidden="true"
                    />
                  </div>
                </motion.button>
              );
            })}
          </motion.div>
        </div>
      </div>

      {/* Clinical Problem Baselines 4-column architectural strip */}
      <div className="bg-canvas">
        <div className="mx-auto max-w-[1360px] px-5 py-16 md:px-10 md:py-24">
          <p className="type-eyebrow mb-6">Clinical problem baselines</p>
          <div className="grid grid-cols-2 border-t border-l border-border lg:grid-cols-4">
            {BASELINE_METRICS.map((metric) => (
              <div
                key={metric.label}
                className="border-r border-b border-border bg-surface/50 p-6"
              >
                <p className="font-mono text-[clamp(1.75rem,3vw,2.35rem)] font-semibold leading-none tracking-[-0.03em] text-ink tabular-nums">
                  {metric.value}
                </p>
                <p className="text-muted-accessible mt-3 text-[0.84rem] leading-snug text-ink-muted">
                  {metric.label}
                </p>
                <p className="mt-4 font-mono text-[0.66rem] font-medium uppercase tracking-[0.1em] text-ink-subtle">
                  Source: {metric.source}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

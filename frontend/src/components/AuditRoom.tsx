import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  GitMerge,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  ExtractedDrug,
  FoodRelation,
  HitlGateError,
  SessionState,
} from "../types/rx";
import {
  applyFrequencyEdit,
  boxToSvgRect,
  drugRequiresHitlReview,
  formatConfidencePercent,
  formatFoodShort,
  getUnconfirmedFlaggedIds,
  isAsNeededDrug,
  isCancelledDrug,
} from "../lib/domain";
import { resolveAssetUrl } from "../lib/api";
import { SPRING_SNAPPY, SWISS_EASE } from "../lib/motion";
import { PipelineTrace } from "./PipelineTrace";

export interface AuditRoomProps {
  session: SessionState;
  isConfirming: boolean;
  isUploadingStrips: boolean;
  hitlError: HitlGateError | null;
  actionError: string | null;
  actionErrorRetryable?: boolean;
  onConfirmSession: (drugs: ExtractedDrug[]) => void;
  onUploadStrips: (files: File[]) => void;
  onClearErrors: () => void;
}

const FOOD_OPTIONS: ReadonlyArray<{ value: FoodRelation; label: string }> = [
  { value: "before_food", label: "Before food (AC)" },
  { value: "after_food", label: "After food (PC)" },
  { value: "with_food", label: "With food" },
  { value: "any", label: "Any time" },
  { value: "unknown", label: "Confirm timing" },
];

export function AuditRoom({
  session,
  isConfirming,
  isUploadingStrips,
  hitlError,
  actionError,
  actionErrorRetryable = false,
  onConfirmSession,
  onUploadStrips,
  onClearErrors,
}: AuditRoomProps) {
  const [drugs, setDrugs] = useState<ExtractedDrug[]>(session.extracted_drugs);
  const [confirmedAtMap, setConfirmedAtMap] = useState<Record<string, string>>({});
  const [activeDrugId, setActiveDrugId] = useState<string | null>(
    session.extracted_drugs[0]?.id ?? null,
  );
  const [hoveredDrugId, setHoveredDrugId] = useState<string | null>(null);
  const [activePageIndex, setActivePageIndex] = useState<number>(0);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number }>({
    x: 0,
    y: 0,
    panX: 0,
    panY: 0,
  });
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const stripInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDrugs(session.extracted_drugs);
    setActiveDrugId(session.extracted_drugs[0]?.id ?? null);
    setActivePageIndex(0);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [session.session_id, session.extracted_drugs]);

  const unconfirmedFlaggedIds = getUnconfirmedFlaggedIds(drugs);
  const serverBlockedIds = new Set(hitlError?.unconfirmed_item_ids ?? []);
  const totalBlockedCount = unconfirmedFlaggedIds.length;
  const gateLocked = totalBlockedCount > 0;

  const pageUrls = session.image_urls;
  const currentImageUrl = pageUrls[activePageIndex] ?? pageUrls[0] ?? null;

  const drugsOnCurrentPage = drugs.filter((drug) => {
    if (pageUrls.length <= 1) return true;
    return drug.page_index === activePageIndex;
  });

  function updateDrugField(
    id: string,
    updater: (current: ExtractedDrug) => ExtractedDrug,
  ) {
    onClearErrors();
    setDrugs((prev) => prev.map((d) => (d.id === id ? updater(d) : d)));
  }

  function toggleConfirmDrug(id: string) {
    onClearErrors();
    const nowTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    setDrugs((prev) =>
      prev.map((d) => {
        if (d.id !== id) return d;
        const nextVerified = !d.verified_by_human;
        setConfirmedAtMap((times) => {
          const copy = { ...times };
          if (nextVerified) {
            copy[id] = nowTime;
          } else {
            delete copy[id];
          }
          return copy;
        });
        return {
          ...d,
          verified_by_human: nextVerified,
        };
      }),
    );
  }

  function confirmAllReady() {
    onClearErrors();
    const nowTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    const newTimes: Record<string, string> = { ...confirmedAtMap };
    setDrugs((prev) =>
      prev.map((d) => {
        if (!d.verified_by_human) {
          newTimes[d.id] = nowTime;
        }
        return { ...d, verified_by_human: true };
      }),
    );
    setConfirmedAtMap(newTimes);
  }

  function focusDrugFromBox(drug: ExtractedDrug) {
    setActiveDrugId(drug.id);
    const el = cardRefs.current.get(drug.id);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function focusDrugFromCard(drug: ExtractedDrug) {
    setActiveDrugId(drug.id);
    if (pageUrls.length > 1 && drug.page_index !== activePageIndex) {
      setActivePageIndex(drug.page_index);
    }
  }

  function handleZoomDelta(delta: number) {
    setZoom((prev) => {
      const next = Math.max(0.75, Math.min(3.0, Number((prev + delta).toFixed(2))));
      if (next <= 1) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  }

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    handleZoomDelta(event.deltaY < 0 ? 0.2 : -0.2);
  }

  function handleMouseDown(event: ReactMouseEvent<HTMLDivElement>) {
    if (zoom <= 1) return;
    setIsDragging(true);
    dragStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
    };
  }

  function handleMouseMove(event: ReactMouseEvent<HTMLDivElement>) {
    if (!isDragging) return;
    setPan({
      x: dragStartRef.current.panX + (event.clientX - dragStartRef.current.x),
      y: dragStartRef.current.panY + (event.clientY - dragStartRef.current.y),
    });
  }

  function stopDrag() {
    setIsDragging(false);
  }

  const dedup = session.dedup_summary;

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: SWISS_EASE }}
      className="mx-auto max-w-[1360px] px-5 py-10 md:px-10 md:py-14"
    >
      {/* Swiss header row */}
      <div className="mb-8 flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="type-eyebrow mb-2">
            STEP 02 · HUMAN-IN-THE-LOOP VERIFICATION
          </p>
          <h1 className="type-section">Audit Room</h1>
          <p className="type-body text-muted-accessible mt-2">
            Match each bounding box to its row and confirm every amber entry before safety checks run.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="hitl-gate-counter"
            className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 font-mono text-[0.78rem] font-semibold tabular-nums transition-colors duration-150 ${
              gateLocked
                ? "border-amber-border bg-amber-fill text-amber"
                : "border-teal/35 bg-teal-tint text-teal-dark"
            }`}
          >
            {gateLocked ? (
              <>
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  Confirm {totalBlockedCount} Unclear{" "}
                  {totalBlockedCount === 1 ? "Entry" : "Entries"}
                </span>
              </>
            ) : (
              <>
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>All Entries Verified</span>
              </>
            )}
          </span>
        </div>
      </div>

      {/* AI pipeline timing trace */}
      <PipelineTrace mode="summary" timings={session.pipeline_telemetry ?? []} />

      {/* Active verification pipeline trace while confirming */}
      {isConfirming && (
        <div className="mb-6">
          <PipelineTrace mode="active" activePhase="confirm" />
        </div>
      )}

      {/* INV-06 Deduplication banner */}
      {dedup.duplicates_merged > 0 && (
        <div
          data-testid="dedup-summary-banner"
          className="mb-6 flex items-start gap-3 border border-teal/30 bg-teal-tint/60 px-4 py-3 text-[0.85rem] text-ink"
        >
          <GitMerge className="mt-0.5 h-4 w-4 shrink-0 text-teal-dark" aria-hidden="true" />
          <div>
            <span className="font-semibold text-teal-dark">
              Multi-page deduplication applied:
            </span>{" "}
            Merged <span className="font-mono tabular-nums">{dedup.duplicates_merged}</span>{" "}
            duplicate {dedup.duplicates_merged === 1 ? "entry" : "entries"} across{" "}
            <span className="font-mono tabular-nums">{dedup.pages_processed}</span>{" "}
            {dedup.pages_processed === 1 ? "page" : "pages"} (
            <span className="font-mono tabular-nums">{dedup.raw_items_found}</span> raw lines
            found).
          </div>
        </div>
      )}

      {/* Server 409 HITL gate alert */}
      {hitlError !== null && (
        <div
          role="alert"
          data-testid="hitl-server-error"
          className="mb-6 flex items-start gap-3 border border-amber-border bg-amber-fill px-4 py-3 text-[0.88rem] text-ink"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber" aria-hidden="true" />
          <div>
            <p className="font-semibold">{hitlError.detail}</p>
            <p className="mt-1 font-mono text-[0.78rem] text-ink-muted">
              Unconfirmed IDs: {hitlError.unconfirmed_item_ids.join(", ")}
            </p>
          </div>
        </div>
      )}

      {actionError !== null && (
        <div
          role="alert"
          data-testid="audit-action-error"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-crimson-border/60 bg-crimson-fill px-4 py-3 text-[0.88rem] text-crimson"
        >
          <span>{actionError}</span>
          {actionErrorRetryable && (
            <button
              type="button"
              disabled={isConfirming}
              onClick={() => onConfirmSession(drugs)}
              data-testid="audit-retry-btn"
              className="inline-flex shrink-0 items-center gap-1.5 border border-ink bg-ink px-3 py-1.5 text-[0.8rem] font-semibold text-canvas transition-all duration-150 hover:border-teal hover:bg-teal active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {/* 12-column Swiss split-screen workspace */}
      <div className="grid grid-cols-4 items-start gap-x-6 gap-y-8 md:grid-cols-12">
        {/* LEFT: Interactive prescription canvas + aligned SVG bounding boxes */}
        <div className="col-span-4 flex flex-col gap-5 md:col-span-7">
          <div className="overflow-hidden border border-border bg-canvas">
            {/* Architectural viewer toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2.5">
              <div className="flex items-center gap-1.5 overflow-x-auto">
                {pageUrls.length > 0 ? (
                  pageUrls.map((url, idx) => (
                    <button
                      key={`${url}-${idx}`}
                      type="button"
                      onClick={() => {
                        setActivePageIndex(idx);
                        setZoom(1);
                        setPan({ x: 0, y: 0 });
                      }}
                      className={`border px-2.5 py-1 font-mono text-[0.75rem] font-medium tabular-nums transition-colors duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
                        activePageIndex === idx
                          ? "border-border-strong bg-canvas text-ink"
                          : "border-transparent text-ink-muted hover:border-border hover:text-ink"
                      }`}
                    >
                      Page {idx + 1}
                    </button>
                  ))
                ) : (
                  <span className="font-mono text-[0.75rem] font-medium uppercase tracking-wider text-ink-subtle">
                    Source image
                  </span>
                )}
                {(session.quality_check.rotation_applied_degrees ?? 0) !== 0 && (
                  <span
                    data-testid="rotation-applied-badge"
                    className="ml-1 border border-border bg-surface-muted px-2 py-0.5 font-mono text-[0.7rem] font-medium tabular-nums text-ink-muted"
                  >
                    Rotated {session.quality_check.rotation_applied_degrees}° upright
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleZoomDelta(-0.25)}
                  aria-label="Zoom out"
                  className="inline-flex h-8 w-8 items-center justify-center border border-border bg-canvas text-ink transition-colors duration-150 hover:border-teal hover:bg-surface-muted active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <span className="min-w-[3.4rem] text-center font-mono text-[0.76rem] font-semibold tabular-nums text-ink">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => handleZoomDelta(0.25)}
                  aria-label="Zoom in"
                  className="inline-flex h-8 w-8 items-center justify-center border border-border bg-canvas text-ink transition-colors duration-150 hover:border-teal hover:bg-surface-muted active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  aria-label="Reset zoom"
                  className="ml-1 inline-flex h-8 items-center gap-1 border border-border bg-canvas px-2.5 text-[0.75rem] font-medium text-ink-muted transition-colors duration-150 hover:border-teal hover:bg-surface-muted hover:text-ink active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            {/* Canvas with exact-fit SVG overlay */}
            <div
              onWheel={handleWheel}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={stopDrag}
              onMouseLeave={stopDrag}
              className={`rx-canvas-grid relative flex min-h-[380px] items-center justify-center overflow-hidden p-5 ${
                zoom > 1 ? (isDragging ? "cursor-grabbing" : "cursor-grab") : ""
              }`}
            >
              {currentImageUrl !== null ? (
                <div
                  className="relative inline-block max-w-full select-none transition-transform duration-150 ease-out"
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transformOrigin: "center center",
                  }}
                >
                  <img
                    src={resolveAssetUrl(currentImageUrl)}
                    alt={`Prescription page ${activePageIndex + 1}`}
                    draggable={false}
                    className="block max-h-[640px] w-auto max-w-full border border-border-strong bg-canvas"
                  />
                  {/* Aligned SVG bounding box overlay: preserveAspectRatio="none" fits rendered image bounds 1:1 */}
                  <svg
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    className="pointer-events-none absolute inset-0 h-full w-full"
                    aria-label="Extracted medication bounding boxes"
                    data-testid="bbox-svg-overlay"
                  >
                    {drugsOnCurrentPage.map((drug, idx) => {
                      const rect = boxToSvgRect(drug.box_2d);
                      const cancelled = isCancelledDrug(drug);
                      const needsReview =
                        !cancelled &&
                        drugRequiresHitlReview(drug) &&
                        !drug.verified_by_human;
                      const isServerFlagged =
                        !cancelled &&
                        serverBlockedIds.has(drug.id) &&
                        !drug.verified_by_human;
                      const isSelected =
                        activeDrugId === drug.id || hoveredDrugId === drug.id;
                      const strokeColor = cancelled
                        ? "#64748B"
                        : needsReview || isServerFlagged
                          ? "#D97706"
                          : "#0D9488";
                      const fillColor = cancelled
                        ? "#F1F5F9"
                        : needsReview || isServerFlagged
                          ? "#FEF3C7"
                          : "#CCFBF1";

                      return (
                        <g
                          key={drug.id}
                          className="pointer-events-auto cursor-pointer focus-visible:outline-none"
                          data-testid={`bbox-rect-${drug.id}`}
                          role="button"
                          tabIndex={0}
                          aria-label={`Inspect ${drug.brand_name} bounding box`}
                          onClick={(e) => {
                            e.stopPropagation();
                            focusDrugFromBox(drug);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              focusDrugFromBox(drug);
                            }
                          }}
                          onMouseEnter={() => setHoveredDrugId(drug.id)}
                          onMouseLeave={() => setHoveredDrugId(null)}
                        >
                          <rect
                            x={rect.x}
                            y={rect.y}
                            width={rect.width}
                            height={rect.height}
                            rx={6}
                            fill={fillColor}
                            fillOpacity={isSelected ? 0.3 : 0.12}
                            stroke={strokeColor}
                            strokeWidth={isSelected ? 4 : 2}
                            vectorEffect="non-scaling-stroke"
                            style={{
                              transition:
                                "stroke-width 150ms ease, fill-opacity 150ms ease, stroke-opacity 150ms ease",
                            }}
                            className={
                              needsReview || isServerFlagged || isSelected
                                ? "rx-bbox-pulse"
                                : ""
                            }
                          />
                          <title>
                            {idx + 1}. {drug.brand_name} (
                            {formatConfidencePercent(drug.confidence)})
                          </title>
                        </g>
                      );
                    })}
                  </svg>

                  {/* Crisp HTML pill badges pinned to box top-left so typography never distorts with SVG aspect scaling */}
                  {drugsOnCurrentPage.map((drug, idx) => {
                    const rect = boxToSvgRect(drug.box_2d);
                    const cancelled = isCancelledDrug(drug);
                    const needsReview =
                      !cancelled &&
                      drugRequiresHitlReview(drug) &&
                      !drug.verified_by_human;
                    const isSelected =
                      activeDrugId === drug.id || hoveredDrugId === drug.id;
                    return (
                      <button
                        key={`badge-${drug.id}`}
                        type="button"
                        onClick={() => focusDrugFromBox(drug)}
                        onMouseEnter={() => setHoveredDrugId(drug.id)}
                        onMouseLeave={() => setHoveredDrugId(null)}
                        style={{
                          top: `${rect.y / 10}%`,
                          left: `${rect.x / 10}%`,
                          transform: "translate(-4px, -55%)",
                        }}
                        className={`absolute flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 font-mono text-[0.65rem] font-bold tabular-nums text-canvas transition-transform duration-150 ${
                          cancelled
                            ? "bg-ink-subtle"
                            : needsReview
                              ? "bg-amber"
                              : "bg-teal"
                        } ${isSelected ? "scale-110 ring-2 ring-canvas" : ""}`}
                        aria-hidden="true"
                      >
                        {idx + 1}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[0.88rem] text-ink-subtle">
                  No source prescription image attached.
                </p>
              )}
            </div>

            {/* Color legend */}
            <div className="flex flex-wrap items-center gap-5 border-t border-border bg-surface px-4 py-2.5 text-[0.76rem] text-ink-muted">
              <span className="inline-flex items-center gap-2">
                <span className="h-3 w-3 border-2 border-teal bg-teal-soft/60" />
                High confidence or confirmed
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="h-3 w-3 border-2 border-amber bg-amber-fill" />
                Needs human review (&lt;85% or missing field)
              </span>
            </div>
          </div>

          {/* Flat architectural blister strip attachment panel */}
          <div className="border border-border bg-canvas p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="type-eyebrow mb-1">DISPENSED VERIFICATION</p>
                <h2 className="type-card">
                  Physical blister strips (
                  <span className="font-mono tabular-nums">
                    {session.strip_items.length}
                  </span>
                  )
                </h2>
                <p className="mt-1 text-[0.82rem] text-ink-subtle">
                  Attach strip photos to verify dispensed strength.
                </p>
              </div>
              <div>
                <button
                  type="button"
                  disabled={isUploadingStrips}
                  onClick={() => stripInputRef.current?.click()}
                  data-testid="audit-upload-strip-btn"
                  className="inline-flex items-center gap-1.5 border border-border-strong bg-surface px-3.5 py-2 text-[0.8rem] font-medium text-ink transition-all duration-150 hover:border-teal hover:bg-surface-muted active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5 text-teal" aria-hidden="true" />
                  <span>
                    {isUploadingStrips ? "Uploading..." : "Add blister strip"}
                  </span>
                </button>
                <input
                  ref={stripInputRef}
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const list = e.target.files;
                    if (list && list.length > 0) {
                      onUploadStrips(Array.from(list));
                    }
                    e.target.value = "";
                  }}
                />
              </div>
            </div>

            {session.strip_image_urls.length > 0 && (
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {session.strip_image_urls.map((url, idx) => (
                  <div
                    key={`${url}-${idx}`}
                    className="overflow-hidden border border-border bg-surface"
                  >
                    <img
                      src={resolveAssetUrl(url)}
                      alt={`Blister strip ${idx + 1}`}
                      className="h-24 w-full object-contain p-1.5"
                    />
                  </div>
                ))}
              </div>
            )}

            {session.strip_items.length > 0 && (
              <ul className="mt-4 flex flex-wrap gap-2">
                {session.strip_items.map((strip) => (
                  <li
                    key={strip.id}
                    className="inline-flex items-center gap-2 border border-border bg-surface px-3 py-1 text-[0.78rem] font-medium text-ink"
                  >
                    <span>{strip.brand_name}</span>
                    {strip.strength_label && (
                      <span className="font-mono text-[0.74rem] tabular-nums text-ink-subtle">
                        {strip.strength_label}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* RIGHT: Sticky verification rail with editable medication cards */}
        <div className="col-span-4 flex flex-col gap-4 md:sticky md:top-28 md:col-span-5">
          <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
            <h2 className="type-card">
              Extracted medications (
              <span className="font-mono tabular-nums">{drugs.length}</span>)
            </h2>
            {drugs.some((d) => !d.verified_by_human) && (
              <button
                type="button"
                onClick={confirmAllReady}
                className="text-[0.78rem] font-semibold text-teal-dark transition-colors duration-150 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                Mark all confirmed
              </button>
            )}
          </div>

          <div className="space-y-3">
            {drugs.map((drug, idx) => {
              const cancelled = isCancelledDrug(drug);
              const needsReview = drugRequiresHitlReview(drug);
              const unconfirmedReview =
                !cancelled && needsReview && !drug.verified_by_human;
              const isServerBlocked =
                !cancelled &&
                serverBlockedIds.has(drug.id) &&
                !drug.verified_by_human;
              const asNeeded = !cancelled && isAsNeededDrug(drug);
              const isWeekly =
                !cancelled &&
                (drug.schedule.timing_bucket === "WEEKLY" ||
                  drug.frequency_normalized === "WEEKLY");
              const isTapering =
                !cancelled &&
                (drug.schedule.timing_bucket === "TAPERING" ||
                  drug.frequency_normalized === "TAPERING");
              const isSelected =
                activeDrugId === drug.id || hoveredDrugId === drug.id;
              const confirmedTime = confirmedAtMap[drug.id];

              return (
                <div
                  key={drug.id}
                  ref={(node) => {
                    if (node) {
                      cardRefs.current.set(drug.id, node);
                    } else {
                      cardRefs.current.delete(drug.id);
                    }
                  }}
                  data-testid={`drug-card-${drug.id}`}
                  onClick={() => focusDrugFromCard(drug)}
                  onMouseEnter={() => setHoveredDrugId(drug.id)}
                  onMouseLeave={() => setHoveredDrugId(null)}
                  className={`border p-4 transition-colors duration-150 ${
                    cancelled
                      ? "border-border bg-surface/80 opacity-85"
                      : unconfirmedReview || isServerBlocked
                        ? isSelected
                          ? "border-amber-border bg-amber-fill/35 ring-1 ring-amber-border"
                          : "border-amber-border/80 bg-amber-fill/20 hover:border-amber-border"
                        : isSelected
                          ? "border-teal bg-canvas ring-1 ring-teal"
                          : "border-border bg-canvas hover:border-teal"
                  }`}
                >
                  {/* Card top bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 font-mono text-[0.72rem] font-bold tabular-nums text-canvas ${
                          cancelled
                            ? "bg-ink-subtle"
                            : unconfirmedReview
                              ? "bg-amber"
                              : "bg-teal"
                        }`}
                      >
                        {idx + 1}
                      </span>
                      {cancelled ? (
                        <span
                          data-testid={`cancelled-badge-${drug.id}`}
                          className="border border-border bg-surface-muted px-2 py-0.5 text-[0.7rem] font-semibold text-ink-muted"
                        >
                          Cancelled on Rx (Excluded)
                        </span>
                      ) : (
                        <span
                          className={`px-2 py-0.5 font-mono text-[0.7rem] font-semibold tabular-nums ${
                            drug.confidence < 0.85
                              ? "bg-amber-fill text-amber"
                              : "bg-teal-tint text-teal-dark"
                          }`}
                        >
                          {formatConfidencePercent(drug.confidence)} confidence
                        </span>
                      )}
                      {isWeekly && (
                        <span className="bg-crimson-fill px-2 py-0.5 text-[0.7rem] font-semibold text-crimson">
                          Weekly
                        </span>
                      )}
                      {isTapering && (
                        <span className="bg-surface-muted px-2 py-0.5 text-[0.7rem] font-semibold text-ink">
                          Tapering
                        </span>
                      )}
                      {drug.dose_unit && (
                        <span className="bg-surface-muted px-2 py-0.5 font-mono text-[0.7rem] font-semibold text-ink-muted">
                          {drug.dose_unit}
                        </span>
                      )}
                      {drug.schedule.eye_ear_laterality && (
                        <span className="bg-surface-muted px-2 py-0.5 font-mono text-[0.7rem] font-semibold text-ink-muted">
                          Eye/Ear: {drug.schedule.eye_ear_laterality}
                        </span>
                      )}
                      {!cancelled && drug.is_narrow_therapeutic_index && (
                        <span className="bg-crimson-fill px-2 py-0.5 text-[0.7rem] font-semibold text-crimson">
                          High-Risk NTI
                        </span>
                      )}
                      {!isWeekly && !isTapering && asNeeded && (
                        <span
                          data-testid={`as-needed-badge-${drug.id}`}
                          className="inline-flex items-center gap-1 bg-amber-fill px-2 py-0.5 text-[0.7rem] font-semibold text-amber"
                        >
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          As Needed / Confirm Timing
                        </span>
                      )}
                    </div>

                    {!cancelled && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleConfirmDrug(drug.id);
                        }}
                        data-testid={`confirm-drug-${drug.id}`}
                        aria-pressed={drug.verified_by_human}
                        className={`inline-flex items-center gap-1.5 border px-3 py-1.5 text-[0.78rem] font-semibold transition-all duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
                          drug.verified_by_human
                            ? "border-teal bg-teal text-canvas hover:bg-teal-dark"
                            : unconfirmedReview
                              ? "border-amber bg-amber text-canvas hover:bg-amber/90"
                              : "border-border-strong bg-surface text-ink hover:border-teal hover:text-teal-dark"
                        }`}
                      >
                        <AnimatePresence mode="wait" initial={false}>
                          {drug.verified_by_human ? (
                            <motion.span
                              key="verified"
                              initial={{ scale: 0.6, opacity: 0, rotate: -15 }}
                              animate={{ scale: 1, opacity: 1, rotate: 0 }}
                              exit={{ scale: 0.6, opacity: 0, rotate: 15 }}
                              transition={SPRING_SNAPPY}
                              className="inline-flex items-center"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </motion.span>
                          ) : unconfirmedReview ? (
                            <motion.span
                              key="locked"
                              initial={{ scale: 0.7, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={{ scale: 0.7, opacity: 0 }}
                              transition={SPRING_SNAPPY}
                              className="inline-flex items-center"
                            >
                              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                            </motion.span>
                          ) : (
                            <motion.span
                              key="ready"
                              initial={{ scale: 0.7, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              exit={{ scale: 0.7, opacity: 0 }}
                              transition={SPRING_SNAPPY}
                              className="inline-flex items-center"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </motion.span>
                          )}
                        </AnimatePresence>
                        <span>
                          {drug.verified_by_human ? "Confirmed" : "Confirm"}
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Review reasons & timestamp */}
                  {unconfirmedReview && drug.review_reasons.length > 0 && (
                    <div className="mt-2.5 flex items-start gap-2 border border-amber-border/40 bg-amber-fill px-3 py-2 text-[0.78rem] text-ink">
                      <AlertTriangle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber"
                        aria-hidden="true"
                      />
                      <span>{drug.review_reasons.join(". ")}</span>
                    </div>
                  )}

                  {drug.verified_by_human && (
                    <p className="mt-2 font-mono text-[0.72rem] font-medium tabular-nums text-teal-dark">
                      Verified by human reviewer
                      {confirmedTime ? ` at ${confirmedTime}` : ""}
                    </p>
                  )}

                  {/* Editable fields */}
                  <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label className="block sm:col-span-2">
                      <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
                        Brand or medicine name
                      </span>
                      <input
                        type="text"
                        value={drug.brand_name}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDrugField(drug.id, (cur) => ({
                            ...cur,
                            brand_name: val,
                            verified_by_human: false,
                          }));
                        }}
                        className={`mt-1 w-full border border-border bg-canvas px-3 py-2 text-[0.88rem] font-medium transition-colors duration-150 hover:border-border-strong focus:border-teal focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-teal ${
                          cancelled ? "text-ink-subtle line-through" : "text-ink"
                        }`}
                      />
                    </label>

                    <label className="block">
                      <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
                        Strength
                      </span>
                      <input
                        type="text"
                        value={drug.dosage_strength ?? ""}
                        placeholder="e.g., 500 mg"
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDrugField(drug.id, (cur) => ({
                            ...cur,
                            dosage_strength: val,
                            verified_by_human: false,
                          }));
                        }}
                        className="mt-1 w-full border border-border bg-canvas px-3 py-2 font-mono text-[0.84rem] tabular-nums text-ink transition-colors duration-150 hover:border-border-strong focus:border-teal focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-teal"
                      />
                    </label>

                    <label className="block">
                      <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
                        Frequency
                      </span>
                      <input
                        type="text"
                        value={drug.frequency_raw ?? ""}
                        placeholder="e.g., BD, TDS, 1-0-1, SOS"
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDrugField(drug.id, (cur) =>
                            applyFrequencyEdit(cur, val),
                          );
                        }}
                        className="mt-1 w-full border border-border bg-canvas px-3 py-2 font-mono text-[0.84rem] text-ink transition-colors duration-150 hover:border-border-strong focus:border-teal focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-teal"
                      />
                    </label>

                    <label className="block">
                      <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
                        Food timing
                      </span>
                      <select
                        value={drug.schedule.food_relation}
                        onChange={(e) => {
                          const selected = FOOD_OPTIONS.find(
                            (opt) => opt.value === e.target.value,
                          )?.value;
                          if (!selected) return;
                          updateDrugField(drug.id, (cur) => ({
                            ...cur,
                            verified_by_human: false,
                            schedule: {
                              ...cur.schedule,
                              food_relation: selected,
                            },
                          }));
                        }}
                        className="mt-1 w-full border border-border bg-canvas px-3 py-2 text-[0.84rem] text-ink transition-colors duration-150 hover:border-border-strong focus:border-teal focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-teal"
                      >
                        {FOOD_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block">
                      <span className="font-mono text-[0.68rem] font-medium uppercase tracking-wider text-ink-subtle">
                        Duration (days)
                      </span>
                      <input
                        type="number"
                        min={1}
                        value={drug.duration_days ?? ""}
                        placeholder="Optional"
                        onChange={(e) => {
                          const raw = e.target.value;
                          const parsed = raw === "" ? null : Number(raw);
                          updateDrugField(drug.id, (cur) => ({
                            ...cur,
                            duration_days:
                              parsed !== null && Number.isFinite(parsed) && parsed > 0
                                ? Math.round(parsed)
                                : null,
                            verified_by_human: false,
                          }));
                        }}
                        className="mt-1 w-full border border-border bg-canvas px-3 py-2 font-mono text-[0.84rem] tabular-nums text-ink transition-colors duration-150 hover:border-border-strong focus:border-teal focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-teal"
                      />
                    </label>
                  </div>

                  {/* Quick schedule summary footer */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-[0.74rem] text-ink-subtle">
                    <span className="font-mono tabular-nums">
                      {asNeeded
                        ? "As needed / confirm timing (0-0-0)"
                        : `Schedule: ${drug.schedule.morning}-${drug.schedule.afternoon}-${drug.schedule.night} · ${formatFoodShort(drug.schedule.food_relation)}`}
                    </span>
                    {drug.generic_hint && (
                      <span className="truncate font-medium text-ink-muted">
                        Hint: {drug.generic_hint}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Non-overlapping sticky safety gate action footer */}
          <div className="border border-border-strong bg-surface p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-[0.82rem]">
                {gateLocked ? (
                  <p className="font-semibold text-amber">
                    Confirm{" "}
                    <span className="font-mono tabular-nums">
                      {totalBlockedCount}
                    </span>{" "}
                    amber {totalBlockedCount === 1 ? "row" : "rows"} to unlock safety
                    verification.
                  </p>
                ) : (
                  <p className="font-semibold text-teal-dark">
                    All flagged rows verified. Ready for FDC, interaction, and strip analysis.
                  </p>
                )}
              </div>

              <button
                type="button"
                disabled={gateLocked || isConfirming}
                onClick={() => onConfirmSession(drugs)}
                data-testid="confirm-and-check-safety"
                className="inline-flex shrink-0 items-center justify-center gap-2 bg-teal px-5 py-2.5 text-[0.86rem] font-semibold text-canvas transition-all duration-150 hover:bg-teal-dark active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-subtle"
              >
                <span>
                  {isConfirming ? "Checking safety..." : "Confirm & Check Safety"}
                </span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </motion.section>
  );
}

import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent,
} from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  GitMerge,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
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
  { value: "before_food", label: "Before food" },
  { value: "after_food", label: "After food" },
  { value: "with_food", label: "With food" },
  { value: "any", label: "Any time" },
  { value: "unknown", label: "Not sure yet" },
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
  const [photoCollapsed, setPhotoCollapsed] = useState<boolean>(false);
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
  const hasBlankName = drugs.some((d) => !isCancelledDrug(d) && d.brand_name.trim().length === 0);
  const gateLocked = totalBlockedCount > 0 || drugs.length === 0 || hasBlankName;

  function hasValidBox(box: readonly number[]): boolean {
    return box.length === 4 && box[2]! > box[0]! && box[3]! > box[1]!;
  }

  function addManualMedication() {
    onClearErrors();
    const id = `manual-${Date.now()}`;
    const nextDrug: ExtractedDrug = {
      id,
      brand_name: "",
      dosage_strength: "",
      frequency_raw: "OD",
      frequency_normalized: "OD",
      duration_days: null,
      schedule: {
        morning: 1,
        afternoon: 0,
        night: 0,
        as_needed: false,
        timing_bucket: "SCHEDULED",
        food_relation: "after_food",
      },
      box_2d: [0, 0, 0, 0],
      page_index: activePageIndex,
      confidence: 1.0,
      verified_by_human: false,
      needs_review: true,
      review_reasons: ["Added manually — enter medicine name and tap Confirm"],
      component_molecules: [],
    };
    setDrugs((prev) => [...prev, nextDrug]);
    setActiveDrugId(id);
  }

  function removeDrug(id: string) {
    onClearErrors();
    setDrugs((prev) => prev.filter((d) => d.id !== id));
    setConfirmedAtMap((times) => {
      const copy = { ...times };
      delete copy[id];
      return copy;
    });
    if (activeDrugId === id) {
      setActiveDrugId(null);
    }
  }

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

  function jumpToFirstYellowItem() {
    const firstId = unconfirmedFlaggedIds[0];
    if (!firstId) return;
    const targetDrug = drugs.find((d) => d.id === firstId);
    if (targetDrug) {
      focusDrugFromCard(targetDrug);
    }
    const el = cardRefs.current.get(firstId);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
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

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (zoom <= 1) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
    dragStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
    };
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!isDragging) return;
    setPan({
      x: dragStartRef.current.panX + (event.clientX - dragStartRef.current.x),
      y: dragStartRef.current.panY + (event.clientY - dragStartRef.current.y),
    });
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsDragging(false);
  }

  const dedup = session.dedup_summary;

  return (
    <section className="rx-fade-in mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      {/* Header row */}
      <div className="mb-5 flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[1.5rem] font-semibold tracking-[-0.025em] text-ink sm:text-[1.75rem]">
            Check Your Medicines
          </h1>
          <p className="text-muted-accessible mt-1 text-[0.9rem] text-ink-muted">
            Compare the list below with your photo. Fix any mistake, then tap &ldquo;Confirm&rdquo; on every yellow card.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="hitl-gate-counter"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[0.8rem] font-semibold tabular-nums ${
              gateLocked
                ? "border-amber-border bg-amber-fill text-amber"
                : "border-teal/30 bg-teal-tint text-teal-dark"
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
        <div className="mb-5">
          <PipelineTrace mode="active" activePhase="confirm" />
        </div>
      )}

      {/* INV-06 Deduplication banner */}
      {dedup.duplicates_merged > 0 && (
        <div
          data-testid="dedup-summary-banner"
          className="mb-5 flex items-start gap-3 rounded-xl border border-teal/25 bg-teal-tint/60 px-4 py-3 text-[0.85rem] text-ink"
        >
          <GitMerge className="mt-0.5 h-4 w-4 shrink-0 text-teal-dark" aria-hidden="true" />
          <div>
            <span className="font-semibold text-teal-dark">
              Multi-page deduplication applied:
            </span>{" "}
            Merged {dedup.duplicates_merged} duplicate{" "}
            {dedup.duplicates_merged === 1 ? "entry" : "entries"} across{" "}
            {dedup.pages_processed} {dedup.pages_processed === 1 ? "page" : "pages"}{" "}
            ({dedup.raw_items_found} raw lines found).
          </div>
        </div>
      )}

      {/* Server 409 HITL gate alert */}
      {hitlError !== null && (
        <div
          role="alert"
          data-testid="hitl-server-error"
          className="mb-5 flex items-start gap-3 rounded-xl border border-amber-border bg-amber-fill px-4 py-3 text-[0.88rem] text-ink"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber" aria-hidden="true" />
          <div>
            <p className="font-semibold">{hitlError.detail}</p>
            <p className="mt-1 text-[0.8rem] text-ink-muted">
              Unconfirmed IDs: {hitlError.unconfirmed_item_ids.join(", ")}
            </p>
          </div>
        </div>
      )}

      {actionError !== null && (
        <div
          role="alert"
          data-testid="audit-action-error"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-crimson-border/50 bg-crimson-fill px-4 py-3 text-[0.88rem] text-crimson"
        >
          <span>{actionError}</span>
          {actionErrorRetryable && (
            <button
              type="button"
              disabled={isConfirming}
              onClick={() => onConfirmSession(drugs)}
              data-testid="audit-retry-btn"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-[0.8rem] font-semibold text-canvas transition-colors hover:bg-teal disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {/* Actionable jump banner for unconfirmed yellow items */}
      {totalBlockedCount > 0 && (
        <div
          role="status"
          data-testid="yellow-jump-banner"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-border bg-amber-fill px-4 py-3 text-[0.88rem] text-ink"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber" aria-hidden="true" />
            <span className="font-semibold">
              {totalBlockedCount} yellow {totalBlockedCount === 1 ? "medicine needs" : "medicines need"} your confirmation before continuing.
            </span>
          </div>
          <button
            type="button"
            onClick={jumpToFirstYellowItem}
            data-testid="jump-to-yellow-btn"
            className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-lg bg-amber px-3.5 py-1.5 text-[0.82rem] font-semibold text-canvas transition-colors hover:bg-amber/90"
          >
            Jump to Yellow Item
          </button>
        </div>
      )}

      {/* Split-screen workspace */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
        {/* LEFT: Image viewer + aligned SVG bounding boxes */}
        <div className="flex flex-col gap-4 md:col-span-6 md:sticky md:top-4 md:self-start lg:col-span-7 lg:top-28">
          <div className="overflow-hidden rounded-2xl border border-border bg-canvas">
            {/* Viewer toolbar */}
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
                      className={`rounded-md px-2.5 py-1 text-[0.78rem] font-medium transition-colors ${
                        activePageIndex === idx
                          ? "bg-canvas text-ink ring-1 ring-border-strong"
                          : "text-ink-muted hover:text-ink"
                      }`}
                    >
                      Page {idx + 1}
                    </button>
                  ))
                ) : (
                  <span className="text-[0.8rem] font-medium text-ink-subtle">
                    Source image
                  </span>
                )}
                {(session.quality_check.rotation_applied_degrees ?? 0) !== 0 && (
                  <span
                    data-testid="rotation-applied-badge"
                    className="ml-1 rounded-full bg-surface-muted px-2 py-0.5 text-[0.7rem] font-medium text-ink-muted"
                  >
                    Rotated {session.quality_check.rotation_applied_degrees}° upright
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setPhotoCollapsed((prev) => !prev)}
                  className="mr-1 inline-flex min-h-[40px] shrink-0 items-center justify-center whitespace-nowrap rounded-md border border-border-strong bg-canvas px-2.5 text-[0.75rem] font-semibold text-ink hover:bg-surface-muted md:hidden"
                >
                  {photoCollapsed ? "Show Photo" : "Hide Photo"}
                </button>
                <button
                  type="button"
                  onClick={() => handleZoomDelta(-0.25)}
                  aria-label="Zoom out"
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-md border border-border bg-canvas text-ink hover:bg-surface-muted lg:min-h-[34px] lg:min-w-[34px]"
                >
                  <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <span className="min-w-[3.2rem] text-center text-[0.78rem] font-semibold tabular-nums text-ink">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => handleZoomDelta(0.25)}
                  aria-label="Zoom in"
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-md border border-border bg-canvas text-ink hover:bg-surface-muted lg:min-h-[34px] lg:min-w-[34px]"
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
                  className="ml-1 inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1 rounded-md border border-border bg-canvas px-2 text-[0.75rem] font-medium text-ink-muted hover:bg-surface-muted hover:text-ink lg:min-h-[34px] lg:min-w-[34px]"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            {/* Canvas with exact-fit SVG overlay */}
            <div
              onWheel={handleWheel}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd}
              onPointerCancel={handlePointerEnd}
              className={`rx-canvas-grid relative items-center justify-center overflow-hidden p-4 ${
                photoCollapsed ? "hidden md:flex" : "flex min-h-[340px]"
              } ${
                zoom > 1
                  ? `touch-none ${isDragging ? "cursor-grabbing" : "cursor-grab"}`
                  : "touch-pan-y"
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
                    className="block max-h-[48vh] w-auto max-w-full rounded-lg border border-border-strong bg-canvas sm:max-h-[620px]"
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
                      if (!hasValidBox(drug.box_2d)) return null;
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
                          className="pointer-events-auto cursor-pointer"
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
                            rx={8}
                            fill={fillColor}
                            fillOpacity={isSelected ? 0.28 : 0.12}
                            stroke={strokeColor}
                            strokeWidth={isSelected ? 3.5 : 2}
                            vectorEffect="non-scaling-stroke"
                            className={
                              needsReview || isServerFlagged ? "rx-bbox-pulse" : ""
                            }
                          />
                          <title>
                            {idx + 1}. {drug.brand_name} ({formatConfidencePercent(drug.confidence)})
                          </title>
                        </g>
                      );
                    })}
                  </svg>

                  {/* Crisp HTML pill badges pinned to box top-left so typography never distorts with SVG aspect scaling */}
                  {drugsOnCurrentPage.map((drug, idx) => {
                    if (!hasValidBox(drug.box_2d)) return null;
                    const rect = boxToSvgRect(drug.box_2d);
                    const needsReview =
                      drugRequiresHitlReview(drug) && !drug.verified_by_human;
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
                        className={`absolute flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[0.65rem] font-bold tabular-nums text-canvas transition-transform ${
                          needsReview ? "bg-amber" : "bg-teal"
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
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-4 py-2.5 text-[0.78rem] text-ink-muted">
              <span className="font-medium text-ink">
                Tap a colored box to jump to that medicine
              </span>
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-3 w-3 rounded-sm border-2 border-teal bg-teal-soft/60" />
                  Teal = Clear
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-3 w-3 rounded-sm border-2 border-amber bg-amber-fill" />
                  Yellow = Please check
                </span>
              </div>
            </div>
          </div>

          {/* Blister strip attachment card */}
          <div className="rounded-2xl border border-border bg-canvas p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[0.9rem] font-semibold text-ink">
                  Physical blister strips ({session.strip_items.length})
                </h2>
                <p className="text-[0.76rem] text-ink-subtle">
                  Attach strip photos to verify dispensed strength.
                </p>
              </div>
              <div>
                <button
                  type="button"
                  disabled={isUploadingStrips}
                  onClick={() => stripInputRef.current?.click()}
                  data-testid="audit-upload-strip-btn"
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-[0.8rem] font-medium text-ink transition-colors hover:bg-surface-muted disabled:opacity-50 lg:min-h-[34px] lg:min-w-[34px]"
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
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {session.strip_image_urls.map((url, idx) => (
                  <div
                    key={`${url}-${idx}`}
                    className="overflow-hidden rounded-lg border border-border bg-surface"
                  >
                    <img
                      src={resolveAssetUrl(url)}
                      alt={`Blister strip ${idx + 1}`}
                      className="h-24 w-full object-contain p-1"
                    />
                  </div>
                ))}
              </div>
            )}

            {session.strip_items.length > 0 && (
              <ul className="mt-3 flex flex-wrap gap-2">
                {session.strip_items.map((strip) => (
                  <li
                    key={strip.id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 text-[0.78rem] font-medium text-ink"
                  >
                    <span>{strip.brand_name}</span>
                    {strip.strength_label && (
                      <span className="tabular-nums text-ink-subtle">
                        {strip.strength_label}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* RIGHT: Editable medication cards */}
        <div className="flex flex-col gap-3 md:col-span-6 lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[1rem] font-semibold text-ink">
              Extracted medications ({drugs.length})
            </h2>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={addManualMedication}
                data-testid="add-manual-drug-btn"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1 rounded-md border border-border-strong bg-canvas px-2.5 py-1 text-[0.76rem] font-semibold text-ink transition-colors hover:border-teal hover:text-teal-dark lg:min-h-[34px] lg:min-w-[34px]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add medication</span>
              </button>
              {drugs.some((d) => !d.verified_by_human) && (
                <button
                  type="button"
                  onClick={confirmAllReady}
                  className="text-[0.78rem] font-semibold text-teal-dark hover:underline"
                >
                  Mark all confirmed
                </button>
              )}
            </div>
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
                  className={`rounded-2xl border p-4 transition-colors ${
                    cancelled
                      ? "border-border bg-surface/80 opacity-85"
                      : unconfirmedReview || isServerBlocked
                        ? isSelected
                          ? "border-amber-border bg-amber-fill/35 ring-1 ring-amber-border"
                          : "border-amber-border/80 bg-amber-fill/20"
                        : isSelected
                          ? "border-teal bg-canvas ring-1 ring-teal"
                          : "border-border bg-canvas hover:border-border-strong"
                  }`}
                >
                  {/* Card top bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[0.72rem] font-bold tabular-nums text-canvas ${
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
                          className="rounded-full bg-surface-muted px-2.5 py-0.5 text-[0.7rem] font-semibold text-ink-muted"
                        >
                          Cancelled on Rx (Excluded)
                        </span>
                      ) : (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[0.7rem] font-semibold tabular-nums ${
                            drug.confidence < 0.85
                              ? "bg-amber-fill text-amber"
                              : "bg-teal-tint text-teal-dark"
                          }`}
                        >
                          {formatConfidencePercent(drug.confidence)} confidence
                        </span>
                      )}
                      {isWeekly && (
                        <span className="rounded-full bg-crimson-fill px-2 py-0.5 text-[0.7rem] font-semibold text-crimson">
                          Weekly
                        </span>
                      )}
                      {isTapering && (
                        <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[0.7rem] font-semibold text-ink">
                          Tapering
                        </span>
                      )}
                      {drug.dose_unit && (
                        <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[0.7rem] font-semibold text-ink-muted">
                          {drug.dose_unit}
                        </span>
                      )}
                      {drug.schedule.eye_ear_laterality && (
                        <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[0.7rem] font-semibold text-ink-muted">
                          Eye/Ear: {drug.schedule.eye_ear_laterality}
                        </span>
                      )}
                      {!cancelled && drug.is_narrow_therapeutic_index && (
                        <span className="rounded-full bg-crimson-fill px-2 py-0.5 text-[0.7rem] font-semibold text-crimson">
                          High-Risk NTI
                        </span>
                      )}
                      {!isWeekly && !isTapering && asNeeded && (
                        <span
                          data-testid={`as-needed-badge-${drug.id}`}
                          className="inline-flex items-center gap-1 rounded-full bg-amber-fill px-2 py-0.5 text-[0.7rem] font-semibold text-amber"
                        >
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          As Needed / Confirm Timing
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!cancelled && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleConfirmDrug(drug.id);
                          }}
                          data-testid={`confirm-drug-${drug.id}`}
                          aria-pressed={drug.verified_by_human}
                          className={`inline-flex min-h-[46px] min-w-[96px] items-center justify-center gap-1.5 rounded-lg border px-3.5 py-2 text-[0.84rem] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal lg:min-h-[38px] lg:min-w-[88px] lg:text-[0.78rem] ${
                            drug.verified_by_human
                              ? "border-teal bg-teal text-canvas hover:bg-teal-dark"
                              : unconfirmedReview
                                ? "border-amber bg-amber text-canvas hover:bg-amber/90"
                                : "border-border-strong bg-surface text-ink hover:border-teal hover:text-teal-dark"
                          }`}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {drug.verified_by_human ? "Confirmed" : "Confirm"}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove ${drug.brand_name || "medication"}`}
                        data-testid={`remove-drug-${drug.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeDrug(drug.id);
                        }}
                        className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-border bg-canvas text-ink-subtle transition-colors hover:border-crimson-border/60 hover:bg-crimson-fill/50 hover:text-crimson lg:min-h-[34px] lg:min-w-[34px]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Review reasons & timestamp */}
                  {unconfirmedReview && drug.review_reasons.length > 0 && (
                    <div className="mt-2.5 flex items-start gap-2 rounded-lg bg-amber-fill px-3 py-2 text-[0.78rem] text-ink">
                      <AlertTriangle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber"
                        aria-hidden="true"
                      />
                      <span>{drug.review_reasons.join(". ")}</span>
                    </div>
                  )}

                  {drug.verified_by_human && (
                    <p className="mt-2 text-[0.74rem] font-medium text-teal-dark">
                      Verified by human reviewer
                      {confirmedTime ? ` at ${confirmedTime}` : ""}
                    </p>
                  )}

                  {/* Editable fields */}
                  <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label className="block sm:col-span-2">
                      <span className="text-[0.74rem] font-semibold uppercase tracking-wide text-ink-subtle">
                        Medicine name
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
                        className={`mt-1 min-h-[44px] w-full rounded-lg border border-border bg-canvas px-3 py-2 text-[1rem] font-medium focus:border-teal focus:outline-none focus:ring-1 focus:ring-teal xl:min-h-[38px] xl:text-[0.85rem] ${
                          cancelled ? "text-ink-subtle line-through" : "text-ink"
                        }`}
                      />
                    </label>

                    <label className="block">
                      <span className="text-[0.72rem] font-semibold uppercase tracking-wide text-ink-subtle">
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
                        className="mt-1 min-h-[44px] w-full rounded-lg border border-border bg-canvas px-3 py-2 text-[1rem] tabular-nums text-ink focus:border-teal focus:outline-none focus:ring-1 focus:ring-teal xl:min-h-[38px] xl:text-[0.85rem]"
                      />
                    </label>

                    <label className="block">
                      <span className="text-[0.74rem] font-semibold uppercase tracking-wide text-ink-subtle">
                        How often
                      </span>
                      <input
                        type="text"
                        value={drug.frequency_raw ?? ""}
                        placeholder="e.g., 1-0-1, Morning & Night, or SOS"
                        onChange={(e) => {
                          const val = e.target.value;
                          updateDrugField(drug.id, (cur) =>
                            applyFrequencyEdit(cur, val),
                          );
                        }}
                        className="mt-1 min-h-[44px] w-full rounded-lg border border-border bg-canvas px-3 py-2 text-[1rem] text-ink focus:border-teal focus:outline-none focus:ring-1 focus:ring-teal xl:min-h-[38px] xl:text-[0.85rem]"
                      />
                    </label>

                    <label className="block md:col-span-2 lg:col-span-1">
                      <span className="text-[0.74rem] font-semibold uppercase tracking-wide text-ink-subtle">
                        With food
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
                        className="mt-1 min-h-[44px] w-full rounded-lg border border-border bg-canvas px-3 py-2 text-[1rem] text-ink focus:border-teal focus:outline-none focus:ring-1 focus:ring-teal xl:min-h-[38px] xl:text-[0.85rem]"
                      >
                        {FOOD_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block md:col-span-2 lg:col-span-1">
                      <span className="text-[0.74rem] font-semibold uppercase tracking-wide text-ink-subtle">
                        How many days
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
                        className="mt-1 min-h-[44px] w-full rounded-lg border border-border bg-canvas px-3 py-2 text-[1rem] tabular-nums text-ink focus:border-teal focus:outline-none focus:ring-1 focus:ring-teal xl:min-h-[38px] xl:text-[0.85rem]"
                      />
                    </label>
                  </div>

                  {/* Quick schedule summary footer */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-[0.78rem] text-ink-muted">
                    <span className="tabular-nums font-medium">
                      {asNeeded
                        ? "Only when needed — confirm timing"
                        : `Morning: ${drug.schedule.morning} · Afternoon: ${drug.schedule.afternoon} · Night: ${drug.schedule.night} · ${formatFoodShort(drug.schedule.food_relation)}`}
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

          {/* Non-overlapping Safety Gate Action Footer */}
          <div className="sticky bottom-0 z-30 -mx-4 border-t border-border-strong bg-canvas/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm md:static md:mx-0 md:mt-2 md:rounded-2xl md:border md:bg-surface md:p-4">
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[0.84rem]">
                {drugs.length === 0 ? (
                  <p className="font-semibold text-amber">
                    Add at least one medicine to continue.
                  </p>
                ) : hasBlankName ? (
                  <p className="font-semibold text-amber">
                    Enter a medicine name for every added row before continuing.
                  </p>
                ) : totalBlockedCount > 0 ? (
                  <>
                    <p className="font-semibold text-amber">
                      Tap &ldquo;Confirm&rdquo; on {totalBlockedCount} yellow{" "}
                      {totalBlockedCount === 1 ? "medicine" : "medicines"} above.
                    </p>
                    <button
                      type="button"
                      onClick={jumpToFirstYellowItem}
                      className="rounded-md bg-amber-fill px-2.5 py-1 text-[0.78rem] font-semibold text-amber hover:bg-amber hover:text-canvas"
                    >
                      Next Yellow Item
                    </button>
                  </>
                ) : (
                  <p className="font-semibold text-teal-dark">
                    All medicines checked. Ready to build your daily schedule.
                  </p>
                )}
              </div>

              <button
                type="button"
                disabled={gateLocked || isConfirming}
                onClick={() => onConfirmSession(drugs)}
                data-testid="confirm-and-check-safety"
                className="inline-flex min-h-[50px] w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-teal px-5 py-2.5 text-[0.92rem] font-semibold text-canvas transition-colors hover:bg-teal-dark disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:w-auto"
              >
                <span>
                  {isConfirming ? "Checking safety..." : "Check Safety & Make Schedule"}
                </span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

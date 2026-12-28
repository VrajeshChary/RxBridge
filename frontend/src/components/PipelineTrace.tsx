import { useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import type { PipelineStageTiming } from "../types/rx";

export interface PipelineTraceProps {
  mode: "active" | "summary";
  activePhase?: "extract" | "confirm";
  timings?: readonly PipelineStageTiming[];
}

const DEFAULT_PIPELINE_STEPS: ReadonlyArray<{
  key: string;
  label: string;
  phase: "extract" | "confirm";
}> = [
  { key: "gemini_vision", label: "Vision Extract", phase: "extract" },
  { key: "hitl_boxes", label: "HITL Audit", phase: "extract" },
  { key: "fdc_molecule_graph", label: "Molecule Graph", phase: "confirm" },
  { key: "clinical_grounding", label: "OpenFDA/NLEM Grounding", phase: "confirm" },
  { key: "care_plan_builder", label: "Care Plan", phase: "confirm" },
];

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function PipelineTrace({
  mode,
  activePhase = "extract",
  timings = [],
}: PipelineTraceProps) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (mode !== "active") {
      setElapsedMs(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedMs(0);
    const id = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => {
      window.clearInterval(id);
    };
  }, [mode, activePhase]);

  if (mode === "active") {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="pipeline-trace-active"
        className="border-y border-border bg-surface px-4 py-3"
      >
        <div className="mb-2 flex items-center justify-between gap-2 text-[0.76rem] font-semibold text-teal-dark">
          <span className="inline-flex items-center gap-2 uppercase tracking-wider">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>
              {activePhase === "extract"
                ? "Running extraction"
                : "Running safety check"}
            </span>
          </span>
          <span
            data-testid="pipeline-elapsed"
            className="tabular-nums font-semibold text-ink"
          >
            {(elapsedMs / 1000).toFixed(1)} s
          </span>
        </div>
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {DEFAULT_PIPELINE_STEPS.map((step, idx) => {
            const isCurrentPhase = step.phase === activePhase;
            const isPast = activePhase === "confirm" && step.phase === "extract";
            return (
              <li key={step.key} className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 text-[0.76rem] font-medium ${
                    isPast
                      ? "text-teal-dark"
                      : isCurrentPhase
                        ? "font-semibold text-ink"
                        : "text-ink-subtle"
                  }`}
                >
                  {isPast && (
                    <CheckCircle2 className="h-3.5 w-3.5 text-teal" aria-hidden="true" />
                  )}
                  <span>{step.label}</span>
                </span>
                {idx < DEFAULT_PIPELINE_STEPS.length - 1 && (
                  <span
                    className="h-px w-3 bg-border-strong"
                    aria-hidden="true"
                  />
                )}
              </li>
            );
          })}
        </ol>
      </div>
    );
  }

  if (timings.length === 0) {
    return null;
  }

  const totalMs = timings.reduce((sum, item) => sum + Math.max(0, item.duration_ms), 0);

  return (
    <div
      data-testid="pipeline-trace-summary"
      className="no-print mb-5 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-y border-border py-2.5 text-[0.76rem]"
    >
      <span className="font-semibold uppercase tracking-wider text-ink-subtle">
        Pipeline timing
      </span>
      {timings.map((item) => (
        <span
          key={`${item.stage}-${item.label}`}
          title={item.detail ?? undefined}
          className="inline-flex items-center gap-1.5 text-ink-muted"
        >
          <span>{item.label}</span>
          <span className="tabular-nums font-semibold text-ink">
            {formatDuration(item.duration_ms)}
          </span>
        </span>
      ))}
      <span className="ml-auto tabular-nums font-semibold text-teal-dark">
        Total {formatDuration(totalMs)}
      </span>
    </div>
  );
}

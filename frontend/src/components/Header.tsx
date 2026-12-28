import {
  Check,
  ShieldCheck,
  Trash2,
  Type,
  EyeOff,
  AlertCircle,
} from "lucide-react";
import type {
  AppMode,
  ScenarioId,
  SessionState,
  WorkflowStep,
} from "../types/rx";
import { DEMO_SCENARIO_LABELS } from "../lib/domain";

export interface HeaderProps {
  mode: AppMode | null;
  activeStep: WorkflowStep;
  session: SessionState | null;
  largeText: boolean;
  ephemeral: boolean;
  isLoadingScenario: ScenarioId | null;
  isWiping: boolean;
  onSelectStep: (step: WorkflowStep) => void;
  onLaunchDemo: (scenarioId: ScenarioId) => void;
  onToggleLargeText: () => void;
  onToggleEphemeral: () => void;
  onWipeData: () => void;
  onGoHome: () => void;
}

const SCENARIO_ORDER: readonly ScenarioId[] = [
  "scenario-a",
  "scenario-b",
  "scenario-c",
];

const STEPS: ReadonlyArray<{ id: WorkflowStep; num: string; label: string }> = [
  { id: "upload", num: "1", label: "Upload" },
  { id: "audit", num: "2", label: "Audit Room" },
  { id: "plan", num: "3", label: "Care Plan" },
  { id: "voice", num: "4", label: "Voice Guide" },
];

export function Header({
  mode,
  activeStep,
  session,
  largeText,
  ephemeral,
  isLoadingScenario,
  isWiping,
  onSelectStep,
  onLaunchDemo,
  onToggleLargeText,
  onToggleEphemeral,
  onWipeData,
  onGoHome,
}: HeaderProps) {
  function isStepEnabled(step: WorkflowStep): boolean {
    switch (step) {
      case "upload":
        return true;
      case "audit":
        return session !== null && session.status !== "WIPED";
      case "plan":
      case "voice":
        return session !== null && session.status === "VERIFIED";
      default: {
        const _exhaustive: never = step;
        return _exhaustive;
      }
    }
  }

  function isStepComplete(step: WorkflowStep): boolean {
    if (!session) return false;
    switch (step) {
      case "upload":
        return session.status === "EXTRACTED" || session.status === "VERIFIED";
      case "audit":
        return session.status === "VERIFIED";
      case "plan":
        return session.status === "VERIFIED" && activeStep === "voice";
      case "voice":
        return false;
      default: {
        const _exhaustive: never = step;
        return _exhaustive;
      }
    }
  }

  return (
    <header className="no-print sticky top-0 z-40 border-b border-border bg-canvas/95 backdrop-blur-sm">
      {/* Row 1: Brand, status pill, accessibility & privacy controls */}
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
        <button
          type="button"
          onClick={onGoHome}
          className="group flex items-center gap-3 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink text-canvas transition-colors group-hover:bg-teal">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-5 w-5"
              aria-hidden="true"
            >
              <path
                d="M12 3L4.5 6.2V11.8C4.5 16.5 7.7 20.4 12 21.6C16.3 20.4 19.5 16.5 19.5 11.8V6.2L12 3Z"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinejoin="round"
              />
              <path
                d="M12 8.2V15.4M8.4 11.8H15.6"
                stroke="currentColor"
                strokeWidth="1.85"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <span className="text-[1.05rem] font-semibold tracking-[-0.02em] text-ink">
                RxBridge AI
              </span>
              {mode !== null && (
                <span
                  className={
                    mode === "live"
                      ? "inline-flex items-center gap-1.5 rounded-full border border-teal/30 bg-teal-tint px-2 py-0.5 text-[0.7rem] font-semibold uppercase tracking-wide text-teal-dark"
                      : "inline-flex items-center gap-1.5 rounded-full border border-border-strong bg-surface px-2 py-0.5 text-[0.7rem] font-semibold uppercase tracking-wide text-ink-muted"
                  }
                  data-testid="mode-pill"
                >
                  <span
                    className={
                      mode === "live"
                        ? "h-1.5 w-1.5 rounded-full bg-teal"
                        : "h-1.5 w-1.5 rounded-full bg-ink-subtle"
                    }
                  />
                  {mode === "live" ? "Live Gemini 4" : "Demo Mode"}
                </span>
              )}
            </div>
            <p className="text-muted-accessible text-[0.74rem] text-ink-subtle">
              Prescription safety and multilingual voice guide
            </p>
          </div>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleLargeText}
            aria-pressed={largeText}
            data-testid="toggle-large-text"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[0.8rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
              largeText
                ? "border-ink bg-ink text-canvas"
                : "border-border bg-canvas text-ink hover:bg-surface"
            }`}
          >
            <Type className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Large Text</span>
          </button>

          <button
            type="button"
            onClick={onToggleEphemeral}
            aria-pressed={ephemeral}
            data-testid="toggle-ephemeral"
            title="Auto-wipe uploaded files and session state when you close this tab"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[0.8rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
              ephemeral
                ? "border-teal bg-teal-tint text-teal-dark"
                : "border-border bg-canvas text-ink-muted hover:bg-surface hover:text-ink"
            }`}
          >
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Ephemeral Session</span>
            <span className="sm:hidden">Ephemeral</span>
            <span
              className={`ml-0.5 rounded px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase ${
                ephemeral
                  ? "bg-teal text-canvas"
                  : "bg-surface-muted text-ink-subtle"
              }`}
            >
              {ephemeral ? "On" : "Off"}
            </span>
          </button>

          {session !== null && (
            <button
              type="button"
              onClick={onWipeData}
              disabled={isWiping}
              data-testid="wipe-patient-data"
              className="inline-flex items-center gap-1.5 rounded-lg border border-crimson-border/50 bg-crimson-fill/60 px-3 py-1.5 text-[0.8rem] font-semibold text-crimson transition-colors hover:bg-crimson hover:text-canvas disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-crimson"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isWiping ? "Wiping..." : "Wipe Patient Data"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Persistent 4-step workflow stepper + Judge Demo bar */}
      <div className="border-t border-border bg-surface/80">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-2 sm:px-6 lg:px-8">
          {/* 4-step horizontal stepper */}
          <nav
            aria-label="Workflow steps"
            className="no-scrollbar flex items-center gap-1 overflow-x-auto sm:flex-wrap sm:overflow-visible"
          >
            {STEPS.map((step, idx) => {
              const isActive = activeStep === step.id;
              const enabled = isStepEnabled(step.id);
              const done = isStepComplete(step.id);

              return (
                <div key={step.id} className="flex items-center shrink-0">
                  <button
                    type="button"
                    disabled={!enabled}
                    onClick={() => onSelectStep(step.id)}
                    aria-current={isActive ? "step" : undefined}
                    data-testid={`step-${step.id}`}
                    className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[0.8rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal ${
                      isActive
                        ? "bg-canvas text-ink ring-1 ring-border-strong"
                        : done
                          ? "text-teal-dark hover:bg-canvas/70"
                          : enabled
                            ? "text-ink-muted hover:bg-canvas/70 hover:text-ink"
                            : "cursor-not-allowed text-ink-subtle/60"
                    }`}
                  >
                    <span
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[0.7rem] font-semibold tabular-nums ${
                        isActive
                          ? "bg-teal text-canvas"
                          : done
                            ? "bg-teal-tint text-teal-dark ring-1 ring-teal/30"
                            : "bg-surface-muted text-ink-subtle"
                      }`}
                    >
                      {done && !isActive ? (
                        <Check className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        step.num
                      )}
                    </span>
                    <span className="whitespace-nowrap">{step.label}</span>
                  </button>
                  {idx < STEPS.length - 1 && (
                    <span
                      className="mx-1 h-px w-4 bg-border-strong/70"
                      aria-hidden="true"
                    />
                  )}
                </div>
              );
            })}
          </nav>

          {/* 1-click Judge Demo scenario switcher */}
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible">
            <span className="shrink-0 pr-1 text-[0.7rem] font-semibold uppercase tracking-wider text-ink-subtle">
              Judge demo:
            </span>
            {SCENARIO_ORDER.map((id) => {
              const meta = DEMO_SCENARIO_LABELS[id];
              const isCurrent = session?.scenario_id === id;
              const isBusy = isLoadingScenario === id;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={isLoadingScenario !== null}
                  onClick={() => onLaunchDemo(id)}
                  data-testid={`header-demo-${id}`}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-[0.75rem] font-medium transition-colors disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal ${
                    isCurrent
                      ? "border-teal bg-teal-tint text-teal-dark"
                      : "border-border bg-canvas text-ink hover:border-border-strong hover:bg-surface-muted"
                  }`}
                >
                  {id === "scenario-b" ? (
                    <AlertCircle className="h-3 w-3 text-amber" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-3 w-3 text-teal" aria-hidden="true" />
                  )}
                  <span>
                    {isBusy ? "Loading..." : `${meta.shortTitle}: ${meta.chipTitle}`}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </header>
  );
}

import {
  Check,
  Trash2,
  Type,
  EyeOff,
} from "lucide-react";
import type {
  AppMode,
  SessionState,
  WorkflowStep,
} from "../types/rx";

export interface HeaderProps {
  mode: AppMode | null;
  activeStep: WorkflowStep;
  session: SessionState | null;
  largeText: boolean;
  ephemeral: boolean;
  isWiping: boolean;
  onSelectStep: (step: WorkflowStep) => void;
  onToggleLargeText: () => void;
  onToggleEphemeral: () => void;
  onWipeData: () => void;
  onGoHome: () => void;
}

const STEPS: ReadonlyArray<{
  id: WorkflowStep;
  num: string;
  label: string;
  shortLabel: string;
}> = [
  { id: "upload", num: "1", label: "Upload", shortLabel: "Upload" },
  { id: "audit", num: "2", label: "Audit Room", shortLabel: "Audit" },
  { id: "plan", num: "3", label: "Care Plan", shortLabel: "Plan" },
  { id: "voice", num: "4", label: "Voice Guide", shortLabel: "Voice" },
];

export function Header({
  mode,
  activeStep,
  session,
  largeText,
  ephemeral,
  isWiping,
  onSelectStep,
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
    <header className="no-print border-b border-border bg-canvas/95 backdrop-blur-sm lg:sticky lg:top-0 lg:z-40">
      {/* Row 1: Brand, status pill, accessibility & privacy controls */}
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 sm:gap-3 sm:px-6 sm:py-3 lg:px-8">
        <button
          type="button"
          onClick={onGoHome}
          className="group flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:min-h-0 sm:gap-3"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink text-canvas transition-colors group-hover:bg-teal sm:h-9 sm:w-9">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-4 w-4 sm:h-5 sm:w-5"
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
          <div className="flex items-center gap-1 sm:gap-2">
            <span className="whitespace-nowrap text-[0.85rem] font-semibold tracking-[-0.02em] text-ink sm:text-[1.05rem]">
              RxBridge<span className="hidden sm:inline"> AI</span>
            </span>
            {mode !== null && (
              <span
                className={
                  mode === "live"
                    ? "inline-flex items-center gap-1 rounded-full border border-teal/30 bg-teal-tint px-1.5 py-0.5 text-[0.6rem] font-semibold uppercase tracking-normal text-teal-dark sm:gap-1.5 sm:px-2 sm:text-[0.7rem] sm:tracking-wide"
                    : "inline-flex items-center gap-1 rounded-full border border-border-strong bg-surface px-1.5 py-0.5 text-[0.6rem] font-semibold uppercase tracking-normal text-ink-muted sm:gap-1.5 sm:px-2 sm:text-[0.7rem] sm:tracking-wide"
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
                {mode === "live" ? "Live" : "Offline"}
              </span>
            )}
          </div>
        </button>

        <div className="flex flex-wrap items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={onToggleLargeText}
            aria-pressed={largeText}
            aria-label="Toggle large text"
            data-testid="toggle-large-text"
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-lg border px-1.5 py-1.5 text-[0.68rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:min-h-0 sm:gap-1.5 sm:px-3 sm:text-[0.8rem] ${
              largeText
                ? "border-ink bg-ink text-canvas"
                : "border-border bg-canvas text-ink hover:bg-surface"
            }`}
          >
            <Type className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
            <span className="whitespace-nowrap sm:hidden">Large</span>
            <span className="hidden whitespace-nowrap sm:inline">Large Text</span>
          </button>

          <button
            type="button"
            onClick={onToggleEphemeral}
            aria-pressed={ephemeral}
            aria-label="Toggle ephemeral session"
            data-testid="toggle-ephemeral"
            title="Auto-wipe uploaded files and session state when you close this tab"
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-lg border px-1.5 py-1.5 text-[0.68rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal sm:min-h-0 sm:gap-1.5 sm:px-3 sm:text-[0.8rem] ${
              ephemeral
                ? "border-teal bg-teal-tint text-teal-dark"
                : "border-border bg-canvas text-ink-muted hover:bg-surface hover:text-ink"
            }`}
          >
            <EyeOff className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
            <span className="hidden whitespace-nowrap sm:inline">Ephemeral Session</span>
            <span
              className={`rounded px-1 py-0.5 text-[0.6rem] font-semibold uppercase sm:ml-0.5 sm:px-1.5 sm:text-[0.65rem] ${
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
              aria-label="Wipe Patient Data"
              data-testid="wipe-patient-data"
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-lg border border-crimson-border/50 bg-crimson-fill/60 px-1.5 py-1.5 text-[0.68rem] font-semibold text-crimson transition-colors hover:bg-crimson hover:text-canvas disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-crimson sm:min-h-0 sm:gap-1.5 sm:px-3 sm:text-[0.8rem]"
            >
              <Trash2 className="h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
              <span className="whitespace-nowrap sm:hidden">{isWiping ? "Wiping..." : "Wipe"}</span>
              <span className="hidden whitespace-nowrap sm:inline">{isWiping ? "Wiping..." : "Wipe Patient Data"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Persistent 4-step workflow stepper */}
      <div className="border-t border-border bg-surface/80">
        <div className="mx-auto flex max-w-7xl items-center px-3 py-1 sm:px-6 sm:py-2 lg:px-8">
          {/* 4-step horizontal stepper */}
          <nav
            aria-label="Workflow steps"
            className="no-scrollbar flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto py-0.5 sm:gap-x-1.5 sm:py-0"
          >
            {STEPS.map((step, idx) => {
              const isActive = activeStep === step.id;
              const enabled = isStepEnabled(step.id);
              const done = isStepComplete(step.id);

              return (
                <div key={step.id} className="flex shrink-0 items-center">
                  <button
                    type="button"
                    disabled={!enabled}
                    onClick={() => onSelectStep(step.id)}
                    aria-current={isActive ? "step" : undefined}
                    data-testid={`step-${step.id}`}
                    className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2 py-1.5 text-[0.75rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal sm:min-h-0 sm:gap-2 sm:px-2.5 sm:text-[0.8rem] ${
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
                      className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[0.7rem] font-semibold tabular-nums ${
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
                    <span className="whitespace-nowrap sm:hidden">{step.shortLabel}</span>
                    <span className="hidden whitespace-nowrap sm:inline">{step.label}</span>
                  </button>
                  {idx < STEPS.length - 1 && (
                    <span
                      className="mx-1 hidden h-px w-4 bg-border-strong/70 sm:inline-block"
                      aria-hidden="true"
                    />
                  )}
                </div>
              );
            })}
          </nav>
        </div>
      </div>
    </header>
  );
}

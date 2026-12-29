import { Check, EyeOff, Trash2, Type } from "lucide-react";
import { motion, useScroll, useSpring } from "framer-motion";
import type {
  AppMode,
  ScenarioId,
  SessionState,
  WorkflowStep,
} from "../types/rx";
import { DEMO_SCENARIO_LABELS } from "../lib/domain";
import { SPRING_SNAPPY } from "../lib/motion";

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
  { id: "upload", num: "01", label: "Upload" },
  { id: "audit", num: "02", label: "Audit Room" },
  { id: "plan", num: "03", label: "Care Plan" },
  { id: "voice", num: "04", label: "Voice Guide" },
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
  const { scrollYProgress } = useScroll();
  const progressScaleX = useSpring(scrollYProgress, {
    stiffness: 320,
    damping: 36,
    restDelta: 0.001,
  });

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
    <header className="relative md:sticky md:top-0 z-40 border-b border-border bg-white/85 backdrop-blur-md no-print">
      {/* Row 1: Brand, status pill, accessibility & privacy controls */}
      <div className="mx-auto flex max-w-[1360px] flex-wrap items-center justify-between gap-2 px-5 py-2.5 md:px-10 md:py-3">
        <button
          type="button"
          onClick={onGoHome}
          className="group flex min-h-[44px] items-center gap-3 text-left transition-transform duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm bg-ink text-canvas transition-colors duration-150 group-hover:bg-teal">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-4 w-4"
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
          <div className="flex items-center gap-2.5">
            <span className="font-display text-[1.05rem] font-semibold tracking-[-0.025em] text-ink">
              RxBridge AI
            </span>
            {mode !== null && (
              <span
                className={
                  mode === "live"
                    ? "inline-flex items-center gap-1.5 rounded-sm border border-teal/40 bg-teal-tint px-2 py-0.5 font-mono text-[0.68rem] font-medium uppercase tracking-[0.08em] text-teal-dark tabular-nums"
                    : "inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-surface px-2 py-0.5 font-mono text-[0.68rem] font-medium uppercase tracking-[0.08em] text-ink-muted tabular-nums"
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
                {mode === "live" ? "Live" : "Demo"}
              </span>
            )}
          </div>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleLargeText}
            aria-pressed={largeText}
            data-testid="toggle-large-text"
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-sm border px-3 py-1.5 text-[0.8rem] font-medium transition-colors duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
              largeText
                ? "border-ink bg-ink text-canvas"
                : "border-border bg-canvas text-ink hover:border-teal"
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
            className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-sm border px-3 py-1.5 text-[0.8rem] font-medium transition-colors duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
              ephemeral
                ? "border-teal bg-teal-tint text-teal-dark"
                : "border-border bg-canvas text-ink-muted hover:border-teal hover:text-ink"
            }`}
          >
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Ephemeral Session</span>
            <span className="sm:hidden">Ephemeral</span>
            <span
              className={`ml-0.5 rounded-sm px-1.5 py-0.5 font-mono text-[0.62rem] font-medium uppercase tabular-nums ${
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
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-sm border border-crimson-border/50 bg-crimson-fill/60 px-3 py-1.5 text-[0.8rem] font-semibold text-crimson transition-colors duration-150 hover:border-crimson hover:bg-crimson hover:text-canvas active:scale-[0.98] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-crimson"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isWiping ? "Wiping..." : "Wipe Patient Data"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Persistent 4-step workflow stepper + Judge Demo bar */}
      <div className="border-t border-border bg-surface/80">
        <div className="mx-auto flex max-w-[1360px] flex-col gap-2 px-5 py-2 md:px-10 xl:flex-row xl:items-center xl:justify-between">
          {/* 4-step horizontal stepper */}
          <nav
            aria-label="Workflow steps"
            className="flex flex-wrap items-center gap-x-1 gap-y-1"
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
                    className={`relative inline-flex min-h-[36px] items-center gap-2 border border-transparent px-2.5 py-1.5 text-[0.8rem] font-medium transition-colors duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal ${
                      isActive
                        ? "text-ink"
                        : done
                          ? "text-teal-dark hover:text-ink"
                          : enabled
                            ? "text-ink-muted hover:border-teal/40 hover:text-ink"
                            : "cursor-not-allowed text-ink-faint"
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="header-step-active"
                        transition={SPRING_SNAPPY}
                        aria-hidden="true"
                        className="absolute inset-x-0 bottom-0 h-[2px] bg-teal"
                      />
                    )}
                    <span
                      className={`inline-flex h-5 items-center justify-center font-mono text-[0.68rem] font-medium tabular-nums ${
                        isActive
                          ? "text-teal-dark"
                          : done
                            ? "text-teal"
                            : "text-ink-subtle"
                      }`}
                    >
                      {done && !isActive ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        step.num
                      )}
                    </span>
                    <span className="whitespace-nowrap">{step.label}</span>
                  </button>
                  {idx < STEPS.length - 1 && (
                    <span
                      className="mx-1 hidden h-px w-3 bg-border-strong/70 sm:inline-block"
                      aria-hidden="true"
                    />
                  )}
                </div>
              );
            })}
          </nav>

          {/* 1-click Judge Demo scenario switcher */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="shrink-0 pr-1 font-mono text-[0.66rem] font-medium uppercase tracking-[0.1em] text-ink-subtle">
              Judge demo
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
                  className={`relative inline-flex min-h-[34px] shrink-0 items-center whitespace-nowrap rounded-sm border px-2.5 py-1 text-[0.75rem] font-medium transition-colors duration-150 active:scale-[0.98] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal ${
                    isCurrent
                      ? "border-teal bg-teal-tint text-teal-dark"
                      : "border-border bg-canvas text-ink hover:border-teal"
                  }`}
                >
                  {isCurrent && (
                    <motion.span
                      layoutId="header-demo-active"
                      transition={SPRING_SNAPPY}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-sm border border-teal bg-teal-tint/60"
                    />
                  )}
                  <span className="relative z-10">
                    {isBusy
                      ? "Loading..."
                      : `${meta.shortTitle}: ${meta.chipTitle}`}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 2px scroll-linked progress hairline pinned to bottom edge */}
      <motion.div
        data-testid="scroll-progress-hairline"
        aria-hidden="true"
        style={{ scaleX: progressScaleX }}
        className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] origin-left bg-teal"
      />
    </header>
  );
}

import { render, screen, act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PipelineTrace } from "./PipelineTrace";

afterEach(() => {
  vi.useRealTimers();
});

describe("PipelineTrace", () => {
  it("renders exact 5 stage labels and a real elapsed timer when active", () => {
    vi.useFakeTimers();
    render(<PipelineTrace mode="active" activePhase="confirm" />);

    const el = screen.getByTestId("pipeline-trace-active");
    expect(el).toHaveTextContent("Vision Extract");
    expect(el).toHaveTextContent("HITL Audit");
    expect(el).toHaveTextContent("Molecule Graph");
    expect(el).toHaveTextContent("OpenFDA/NLEM Grounding");
    expect(el).toHaveTextContent("Care Plan");

    expect(screen.getByTestId("pipeline-elapsed")).toHaveTextContent("0.0 s");
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(screen.getByTestId("pipeline-elapsed")).toHaveTextContent("1.1 s");
  });

  it("renders real measured stage timings and total duration in summary mode", () => {
    render(
      <PipelineTrace
        mode="summary"
        timings={[
          {
            stage: "quality_preflight",
            label: "Quality Check",
            duration_ms: 42,
            status: "ok",
          },
          {
            stage: "gemini_vision",
            label: "Vision Extract",
            duration_ms: 2150,
            status: "ok",
          },
        ]}
      />,
    );
    const el = screen.getByTestId("pipeline-trace-summary");
    expect(el).toHaveTextContent("Quality Check");
    expect(el).toHaveTextContent("42 ms");
    expect(el).toHaveTextContent("2.1 s");
    expect(el).toHaveTextContent("Total 2.2 s");
  });
});

import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UploadPanel } from "./UploadPanel";
import * as imagePrep from "../lib/imagePrep";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("UploadPanel", () => {
  it("shows concise clinical heading and neutral demo badges without decorative clutter", () => {
    render(
      <UploadPanel
        scenarios={[]}
        ephemeral
        isExtracting={false}
        isLoadingScenario={null}
        qualityError={null}
        generalError={null}
        wipeNotice={null}
        onExtract={vi.fn()}
        onLaunchDemo={vi.fn()}
        onDismissErrors={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Scan Prescription & Strips" }),
    ).toBeInTheDocument();

    const demoA = screen.getByTestId("demo-card-scenario-a");
    const demoB = screen.getByTestId("demo-card-scenario-b");
    const demoC = screen.getByTestId("demo-card-scenario-c");
    expect(demoA.innerHTML).not.toContain("bg-amber-fill");
    expect(demoB.innerHTML).not.toContain("bg-amber-fill");
    expect(demoC.innerHTML).not.toContain("bg-crimson-fill");
  });

  it("displays an inline non-blocking client blur warning when a queued image is blurry", async () => {
    const blurryFile = new File(["blur"], "blurry_rx.jpg", {
      type: "image/jpeg",
    });
    vi.spyOn(imagePrep, "prepareUploadFile").mockResolvedValueOnce({
      file: blurryFile,
      originalName: "blurry_rx.jpg",
      originalBytes: 1200,
      preparedBytes: 1200,
      compressed: false,
      width: 1200,
      height: 900,
      laplacianVariance: 6.2,
      qualityLevel: "blurry",
      qualityLabel: "Blurry photo",
    });

    render(
      <UploadPanel
        scenarios={[]}
        ephemeral
        isExtracting={false}
        isLoadingScenario={null}
        qualityError={null}
        generalError={null}
        wipeNotice={null}
        onExtract={vi.fn()}
        onLaunchDemo={vi.fn()}
        onDismissErrors={vi.fn()}
      />,
    );

    const input = screen.getByTestId("rx-file-input");
    fireEvent.change(input, { target: { files: [blurryFile] } });

    await waitFor(() => {
      expect(screen.getByTestId("client-blur-warning")).toBeInTheDocument();
    });
    expect(screen.getByTestId("client-blur-warning")).toHaveTextContent(
      "Photo appears blurry. Retake in bright light for sharper extraction, or continue to upload.",
    );
    expect(screen.getByTestId("extract-submit-btn")).toBeEnabled();
  });

  it("displays document_type on HTTP 422 rejection and Retry button on HTTP 503 error", () => {
    const { rerender } = render(
      <UploadPanel
        scenarios={[]}
        ephemeral
        isExtracting={false}
        isLoadingScenario={null}
        qualityError={{
          detail: "Uploaded document is a lab report.",
          code: "IMAGE_QUALITY_REJECTED",
          retake_prompt: "Please upload a prescription instead.",
          quality_check: {
            passed: false,
            is_blurry: false,
            is_rotated: false,
            is_non_medical: true,
            resolution_ok: true,
            issues: ["Detected lab report"],
            document_type: "lab_report",
          },
        }}
        generalError={null}
        wipeNotice={null}
        onExtract={vi.fn()}
        onLaunchDemo={vi.fn()}
        onDismissErrors={vi.fn()}
      />,
    );
    expect(screen.getByTestId("quality-reject-doctype")).toHaveTextContent(
      "Lab report (not a prescription)",
    );

    rerender(
      <UploadPanel
        scenarios={[]}
        ephemeral
        isExtracting={false}
        isLoadingScenario={null}
        qualityError={null}
        generalError="Upstream AI unavailable."
        generalErrorRetryable
        wipeNotice={null}
        onExtract={vi.fn()}
        onLaunchDemo={vi.fn()}
        onDismissErrors={vi.fn()}
      />,
    );
    expect(screen.getByTestId("general-error-alert")).toHaveTextContent(
      "Upstream AI unavailable.",
    );
  });

  it("updates the interactive specimen CTA on row click and passes largeText to WebGLHeroCanvas", () => {
    const onLaunchDemo = vi.fn();
    render(
      <UploadPanel
        scenarios={[]}
        ephemeral
        largeText
        isExtracting={false}
        isLoadingScenario={null}
        qualityError={null}
        generalError={null}
        wipeNotice={null}
        onExtract={vi.fn()}
        onLaunchDemo={onLaunchDemo}
        onDismissErrors={vi.fn()}
      />,
    );

    const backdrop = screen.getByTestId("webgl-hero-backdrop");
    expect(backdrop).toHaveAttribute("data-render-mode", "svg-fallback");

    const specimen = screen.getByRole("complementary", {
      name: "Interactive verification specimen",
    });
    fireEvent.click(within(specimen).getByRole("button", { name: /Dolo 650/i }));
    const launchBtn = within(specimen).getByRole("button", {
      name: /Launch duplicate-molecule demo/i,
    });
    fireEvent.click(launchBtn);
    expect(onLaunchDemo).toHaveBeenCalledWith("scenario-a");
  });
});

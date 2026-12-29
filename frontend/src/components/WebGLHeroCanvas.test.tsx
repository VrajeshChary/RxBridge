import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebGLHeroCanvas } from "./WebGLHeroCanvas";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WebGLHeroCanvas", () => {
  it("renders static svg-fallback when disabled (Senior Large-Text Mode)", () => {
    render(<WebGLHeroCanvas disabled />);

    const backdrop = screen.getByTestId("webgl-hero-backdrop");
    expect(backdrop).toHaveAttribute("data-render-mode", "svg-fallback");
    expect(backdrop).toHaveAttribute("data-webgl-paused", "true");
    expect(backdrop.querySelector("svg")).toBeInTheDocument();
  });

  it("renders static svg-fallback when prefers-reduced-motion: reduce matches", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));

    render(<WebGLHeroCanvas />);

    const backdrop = screen.getByTestId("webgl-hero-backdrop");
    expect(backdrop).toHaveAttribute("data-render-mode", "svg-fallback");
    expect(backdrop).toHaveAttribute("data-webgl-paused", "true");
    expect(backdrop.querySelector("svg")).toBeInTheDocument();
  });

  it("falls back cleanly to svg-fallback when getContext('webgl2') returns null", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    render(<WebGLHeroCanvas />);

    const backdrop = screen.getByTestId("webgl-hero-backdrop");
    expect(backdrop).toHaveAttribute("data-render-mode", "svg-fallback");
    expect(backdrop).toHaveAttribute("data-webgl-paused", "true");
    expect(backdrop.querySelector("svg")).toBeInTheDocument();
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

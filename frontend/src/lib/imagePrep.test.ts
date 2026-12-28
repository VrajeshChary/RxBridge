import { describe, expect, it, vi, afterEach } from "vitest";
import {
  JPEG_QUALITY,
  MAX_IMAGE_EDGE_PX,
  classifyClientQuality,
  computeLaplacianVariance,
  computeScaledDimensions,
  prepareUploadFile,
} from "./imagePrep";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("imagePrep utilities", () => {
  it("uses 1600px max edge and 0.85 JPEG quality defaults", () => {
    expect(MAX_IMAGE_EDGE_PX).toBe(1600);
    expect(JPEG_QUALITY).toBe(0.85);
  });

  it("computes low Laplacian variance on flat blurry pixels and high variance on crisp edges", () => {
    const size = 20;
    const flat = new Float32Array(size * size).fill(128);
    expect(computeLaplacianVariance(flat, size, size)).toBe(0);

    const sharp = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        sharp[y * size + x] = (x + y) % 2 === 0 ? 255 : 0;
      }
    }
    expect(computeLaplacianVariance(sharp, size, size)).toBeGreaterThan(1000);
  });

  it("classifies resolution and blur variance accurately (INV-04)", () => {
    expect(classifyClientQuality(100, 100, 500).level).toBe("blurry");
    expect(classifyClientQuality(1200, 900, 5).level).toBe("blurry");
    expect(classifyClientQuality(1200, 900, 30).level).toBe("warn");
    expect(classifyClientQuality(1200, 900, 120).level).toBe("crisp");
  });

  it("scales oversized mobile photos to max 1600px edge while keeping aspect ratio", () => {
    expect(computeScaledDimensions(1200, 900)).toEqual({
      width: 1200,
      height: 900,
      scaled: false,
    });
    expect(computeScaledDimensions(3200, 1600)).toEqual({
      width: 1600,
      height: 800,
      scaled: true,
    });
  });

  it("degrades gracefully when JPEG EXIF re-encode canvas APIs are unavailable", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    const jpeg = new File(["fake-jpeg"], "rx.jpg", { type: "image/jpeg" });
    const prepared = await prepareUploadFile(jpeg);
    expect(prepared.file).toBe(jpeg);
    expect(prepared.originalName).toBe("rx.jpg");
    expect(prepared.qualityLevel).toBe("unknown");
  });

  it("leaves PDF uploads untouched without rasterization", async () => {
    const pdf = new File(["%PDF-1.4"], "discharge.pdf", {
      type: "application/pdf",
    });
    const prepared = await prepareUploadFile(pdf);
    expect(prepared.file).toBe(pdf);
    expect(prepared.qualityLevel).toBe("pdf");
    expect(prepared.compressed).toBe(false);
  });
});

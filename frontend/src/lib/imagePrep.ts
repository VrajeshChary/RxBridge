/**
 * Client-side camera & upload hardening:
 * - Auto-corrects EXIF orientation via createImageBitmap({ imageOrientation: "from-image" })
 * - Compresses oversized mobile photos (> 1600px edge or > 1.2 MB) to JPEG 0.85
 * - Leaves PDFs untouched
 * - Computes a lightweight client-side Laplacian variance blur pre-check (INV-04)
 */

export const MAX_IMAGE_EDGE_PX = 1600;
export const COMPRESS_BYTE_THRESHOLD = 1_200_000;
export const JPEG_QUALITY = 0.85;
export const CLIENT_MIN_RESOLUTION_PX = 200;
export const CLIENT_MIN_LAPLACIAN_VAR = 18;

export type ClientQualityLevel = "pdf" | "crisp" | "warn" | "blurry" | "unknown";

export interface PreparedUploadFile {
  file: File;
  originalName: string;
  originalBytes: number;
  preparedBytes: number;
  compressed: boolean;
  width: number | null;
  height: number | null;
  laplacianVariance: number | null;
  qualityLevel: ClientQualityLevel;
  qualityLabel: string;
}

/**
 * Pure Laplacian variance estimator over a single-channel grayscale array.
 * Excludes the 2px outer border so edge clamping never inflates sharpness.
 */
export function computeLaplacianVariance(
  gray: Uint8ClampedArray | Float32Array,
  width: number,
  height: number,
): number {
  if (width <= 4 || height <= 4) {
    return 0;
  }
  const responses: number[] = [];
  for (let y = 2; y < height - 2; y += 1) {
    const rowOffset = y * width;
    for (let x = 2; x < width - 2; x += 1) {
      const idx = rowOffset + x;
      const center = gray[idx] ?? 0;
      const up = gray[idx - width] ?? 0;
      const down = gray[idx + width] ?? 0;
      const left = gray[idx - 1] ?? 0;
      const right = gray[idx + 1] ?? 0;
      responses.push(up + down + left + right - 4 * center);
    }
  }
  if (responses.length === 0) return 0;
  let sum = 0;
  for (const val of responses) {
    sum += val;
  }
  const mean = sum / responses.length;
  let sqSum = 0;
  for (const val of responses) {
    const diff = val - mean;
    sqSum += diff * diff;
  }
  return Number((sqSum / responses.length).toFixed(2));
}

export function classifyClientQuality(
  width: number,
  height: number,
  laplacianVariance: number,
): { level: ClientQualityLevel; label: string } {
  if (width < CLIENT_MIN_RESOLUTION_PX || height < CLIENT_MIN_RESOLUTION_PX) {
    return { level: "blurry", label: "Low resolution" };
  }
  if (laplacianVariance < CLIENT_MIN_LAPLACIAN_VAR) {
    return { level: "blurry", label: "Blurry photo" };
  }
  if (laplacianVariance < 45) {
    return { level: "warn", label: "Check clarity" };
  }
  return { level: "crisp", label: "Crisp" };
}

function isPdfFile(file: File): boolean {
  return (
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")
  );
}

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/");
}

function renameToJpeg(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name}.jpg`;
  return `${name.slice(0, dot)}.jpg`;
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge: number = MAX_IMAGE_EDGE_PX,
): { width: number; height: number; scaled: boolean } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width, height, scaled: false };
  }
  const ratio = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    scaled: true,
  };
}

function analyzeCanvasSharpness(
  canvas: HTMLCanvasElement,
): number | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Sample at <= 320px max edge for fast, consistent sharpness evaluation.
  const sampleDims = computeScaledDimensions(canvas.width, canvas.height, 320);
  const sampleCanvas = document.createElement("canvas");
  sampleCanvas.width = sampleDims.width;
  sampleCanvas.height = sampleDims.height;
  const sCtx = sampleCanvas.getContext("2d");
  if (!sCtx) return null;

  sCtx.drawImage(canvas, 0, 0, sampleDims.width, sampleDims.height);
  const imgData = sCtx.getImageData(0, 0, sampleDims.width, sampleDims.height);
  const rgba = imgData.data;
  const gray = new Float32Array(sampleDims.width * sampleDims.height);
  for (let i = 0; i < gray.length; i += 1) {
    const base = i * 4;
    const r = rgba[base] ?? 0;
    const g = rgba[base + 1] ?? 0;
    const b = rgba[base + 2] ?? 0;
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  return computeLaplacianVariance(gray, sampleDims.width, sampleDims.height);
}

function canvasToJpegBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => resolve(blob), "image/jpeg", JPEG_QUALITY);
  });
}

export async function prepareUploadFile(file: File): Promise<PreparedUploadFile> {
  if (isPdfFile(file)) {
    return {
      file,
      originalName: file.name,
      originalBytes: file.size,
      preparedBytes: file.size,
      compressed: false,
      width: null,
      height: null,
      laplacianVariance: null,
      qualityLevel: "pdf",
      qualityLabel: "PDF document",
    };
  }

  if (
    !isImageFile(file) ||
    typeof document === "undefined" ||
    typeof createImageBitmap !== "function"
  ) {
    return {
      file,
      originalName: file.name,
      originalBytes: file.size,
      preparedBytes: file.size,
      compressed: false,
      width: null,
      height: null,
      laplacianVariance: null,
      qualityLevel: "unknown",
      qualityLabel: "Ready",
    };
  }

  try {
    const bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
    const origWidth = bitmap.width;
    const origHeight = bitmap.height;
    const targetDims = computeScaledDimensions(origWidth, origHeight);

    const canvas = document.createElement("canvas");
    canvas.width = targetDims.width;
    canvas.height = targetDims.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return {
        file,
        originalName: file.name,
        originalBytes: file.size,
        preparedBytes: file.size,
        compressed: false,
        width: origWidth,
        height: origHeight,
        laplacianVariance: null,
        qualityLevel: "unknown",
        qualityLabel: "Ready",
      };
    }

    ctx.drawImage(bitmap, 0, 0, targetDims.width, targetDims.height);
    bitmap.close();

    const variance = analyzeCanvasSharpness(canvas);
    const quality =
      variance !== null
        ? classifyClientQuality(origWidth, origHeight, variance)
        : { level: "unknown" as const, label: "Ready" };

    const isJpeg =
      file.type === "image/jpeg" ||
      /\.jpe?g$/i.test(file.name);
    const shouldReencode =
      isJpeg || targetDims.scaled || file.size > COMPRESS_BYTE_THRESHOLD;

    if (!shouldReencode) {
      return {
        file,
        originalName: file.name,
        originalBytes: file.size,
        preparedBytes: file.size,
        compressed: false,
        width: origWidth,
        height: origHeight,
        laplacianVariance: variance,
        qualityLevel: quality.level,
        qualityLabel: quality.label,
      };
    }

    const blob = await canvasToJpegBlob(canvas);
    if (!blob) {
      return {
        file,
        originalName: file.name,
        originalBytes: file.size,
        preparedBytes: file.size,
        compressed: false,
        width: origWidth,
        height: origHeight,
        laplacianVariance: variance,
        qualityLevel: quality.level,
        qualityLabel: quality.label,
      };
    }

    const compressedFile = new File([blob], renameToJpeg(file.name), {
      type: "image/jpeg",
    });

    return {
      file: compressedFile,
      originalName: file.name,
      originalBytes: file.size,
      preparedBytes: compressedFile.size,
      compressed: compressedFile.size < file.size || targetDims.scaled,
      width: targetDims.width,
      height: targetDims.height,
      laplacianVariance: variance,
      qualityLevel: quality.level,
      qualityLabel: quality.label,
    };
  } catch {
    return {
      file,
      originalName: file.name,
      originalBytes: file.size,
      preparedBytes: file.size,
      compressed: false,
      width: null,
      height: null,
      laplacianVariance: null,
      qualityLevel: "unknown",
      qualityLabel: "Ready",
    };
  }
}

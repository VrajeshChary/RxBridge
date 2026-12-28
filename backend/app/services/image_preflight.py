"""Image and PDF pre-flight validation (INV-04) and duplicate scan deduplication (INV-06)."""

from __future__ import annotations

import hashlib
import io
import math
import re
from dataclasses import dataclass

from PIL import Image, ImageFilter, ImageOps, ImageStat
from pypdf import PdfReader

from app.schemas import (
    DedupMergedPair,
    DedupSummary,
    ExtractedDrug,
    QualityCheck,
)
from app.services.fdc_catalog import normalize_token

ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
ALLOWED_PDF_TYPE = "application/pdf"
MIN_DIMENSION_PX = 200
MIN_LAPLACIAN_VARIANCE = 18.0
MIN_CONTRAST_STD = 8.0

RETAKE_PROMPT_BLUR = (
    "Hold the camera steady above the flat prescription in bright light and retake the photo."
)
RETAKE_PROMPT_RES = (
    "Move closer or upload a higher-resolution scan (at least 200x200 pixels) so drug names are readable."
)
RETAKE_PROMPT_FORMAT = (
    "Upload a valid JPEG, PNG, WEBP image or PDF prescription document under 10 MB."
)
RETAKE_PROMPT_NON_MEDICAL = (
    "This file does not look like a readable prescription or medicine strip. Upload a clear Rx photo or PDF."
)


class QualityRejectException(Exception):
    """Raised when an upload fails INV-04 pre-flight validation."""

    def __init__(self, detail: str, quality_check: QualityCheck) -> None:
        super().__init__(detail)
        self.detail = detail
        self.quality_check = quality_check
        self.retake_prompt = quality_check.retake_prompt or RETAKE_PROMPT_BLUR


class UnsupportedMediaException(Exception):
    """Raised with HTTP 415 for spoofed executable/markup uploads."""

    def __init__(self, detail: str, code: str = "UNSUPPORTED_MEDIA_TYPE") -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code


class PayloadTooLargeException(Exception):
    """Raised with HTTP 413 when single-file or cumulative upload exceeds limits."""

    def __init__(self, detail: str, code: str = "PAYLOAD_TOO_LARGE") -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code


_DISALLOWED_EXTENSIONS = {".exe", ".html", ".htm", ".svg", ".js", ".bat", ".ps1", ".sh"}
_SPOOFED_PREFIXES = (b"MZ", b"\x7fELF", b"#!/")
_MARKUP_PREFIX_RE = re.compile(rb"^\s*(?:<!doctype\s+html|<html\b|<svg\b)", re.IGNORECASE)


def _check_spoofed_media(filename: str, data: bytes) -> None:
    ext = ("." + filename.rsplit(".", 1)[-1].lower()) if filename and "." in filename else ""
    if ext in _DISALLOWED_EXTENSIONS:
        raise UnsupportedMediaException(
            "Unsupported file extension. Upload a JPEG, PNG, WEBP image or PDF document."
        )
    head = data[:256]
    if any(head.startswith(p) for p in _SPOOFED_PREFIXES) or _MARKUP_PREFIX_RE.search(head):
        raise UnsupportedMediaException(
            "Unsupported or executable file content detected. Upload a JPEG, PNG, WEBP image or PDF document."
        )


@dataclass(frozen=True)
class ValidatedUpload:
    filename: str
    content_type: str
    data: bytes
    sha256: str
    pages_count: int
    pdf_text: str | None = None


def detect_mime_from_magic(data: bytes) -> str | None:
    """Detect real file MIME type from leading magic bytes."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[0:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    return None


def _compute_laplacian_variance(gray_img: Image.Image) -> float:
    """Compute a fast, NumPy-free Laplacian variance sharpness metric using Pillow."""
    # Downscale very large images for consistent variance scaling & speed.
    max_side = 1024
    work = gray_img.copy()
    if max(work.size) > max_side:
        work.thumbnail((max_side, max_side), Image.Resampling.BILINEAR)

    kernel = ImageFilter.Kernel(
        size=(3, 3),
        kernel=(0, 1, 0, 1, -4, 1, 0, 1, 0),
        scale=1,
        offset=128,
    )
    lap = work.filter(kernel)
    # Pillow's ImageFilter.Kernel leaves the outer border unfiltered (raw pixel values
    # against an offset=128 interior), inflating variance on heavily blurred images.
    if lap.width > 4 and lap.height > 4:
        lap = lap.crop((2, 2, lap.width - 2, lap.height - 2))
    stat = ImageStat.Stat(lap)
    # Variance = stddev^2
    return round(float(stat.stddev[0] ** 2), 2)


def _validate_image_bytes_with_exif(data: bytes, max_bytes: int) -> tuple[QualityCheck, str, bytes]:
    """Validate magic bytes, size, dimensions, blur, contrast, and return EXIF-transposed bytes."""
    if not data:
        qc = QualityCheck(
            passed=False,
            is_blurry=True,
            is_rotated=False,
            is_non_medical=False,
            laplacian_variance=0.0,
            resolution_ok=False,
            issues=["Uploaded file is empty."],
            retake_prompt=RETAKE_PROMPT_FORMAT,
        )
        raise QualityRejectException("The uploaded file is empty.", qc)

    if len(data) > max_bytes:
        raise PayloadTooLargeException(
            f"Uploaded file exceeds the {max_bytes // (1024 * 1024)} MB per-file limit."
        )

    mime = detect_mime_from_magic(data)
    if mime not in ALLOWED_IMAGE_TYPES:
        qc = QualityCheck(
            passed=False,
            is_blurry=True,
            is_rotated=False,
            is_non_medical=True,
            laplacian_variance=0.0,
            resolution_ok=False,
            issues=["File header is not a supported JPEG, PNG, or WEBP image."],
            retake_prompt=RETAKE_PROMPT_FORMAT,
        )
        raise QualityRejectException(
            "The uploaded file is unreadable or not a valid prescription image.", qc
        )

    try:
        with Image.open(io.BytesIO(data)) as raw_img:
            raw_img.load()
            raw_exif = raw_img.getexif()
            exif_orientation = raw_exif.get(274, 1)
            has_png_meta = mime == "image/png" and (
                len(raw_exif) > 0
                or any(k.lower() in ("exif", "xmp", "xml:com.adobe.xmp", "raw profile type exif") for k in raw_img.info)
            )
            img = ImageOps.exif_transpose(raw_img)
            width, height = img.size
            gray = img.convert("L")
            # Always re-encode JPEG/WEBP (and any PNG with metadata/rotation) without exif=
            # so GPS/camera metadata is stripped; keep clean upright PNG bytes intact.
            if mime == "image/png" and exif_orientation in (None, 1) and not has_png_meta:
                normalized_bytes = data
            else:
                buf = io.BytesIO()
                if mime == "image/jpeg":
                    img.convert("RGB").save(buf, format="JPEG", quality=92)
                elif mime == "image/webp":
                    img.save(buf, format="WEBP", quality=90)
                else:
                    img.save(buf, format="PNG")
                normalized_bytes = buf.getvalue()
    except Exception:
        qc = QualityCheck(
            passed=False,
            is_blurry=True,
            is_rotated=False,
            is_non_medical=True,
            laplacian_variance=0.0,
            resolution_ok=False,
            issues=["Image data is corrupted and cannot be decoded."],
            retake_prompt=RETAKE_PROMPT_FORMAT,
        )
        raise QualityRejectException(
            "The uploaded image is corrupted or cannot be read.", qc
        )

    issues: list[str] = []
    resolution_ok = width >= MIN_DIMENSION_PX and height >= MIN_DIMENSION_PX
    if not resolution_ok:
        issues.append(
            f"Image resolution ({width}x{height}) is too low for reliable prescription reading."
        )

    stat = ImageStat.Stat(gray)
    contrast_std = float(stat.stddev[0])
    lap_var = _compute_laplacian_variance(gray)
    if math.isnan(lap_var):
        lap_var = 0.0

    is_blurry = False
    is_non_medical = False

    if contrast_std < MIN_CONTRAST_STD:
        is_blurry = True
        issues.append("Image appears blank or lacks visible text contrast.")
    elif lap_var < MIN_LAPLACIAN_VARIANCE:
        is_blurry = True
        issues.append(
            f"Image sharpness score ({lap_var:.1f}) is below minimum threshold ({MIN_LAPLACIAN_VARIANCE:.1f})."
        )

    # Check extreme aspect ratio that signals a cropped strip sliver or banner.
    if resolution_ok and (width / max(height, 1) > 6.0 or height / max(width, 1) > 6.0):
        is_non_medical = True
        issues.append("Image aspect ratio is too narrow to capture a full prescription line.")

    passed = resolution_ok and not is_blurry and not is_non_medical
    retake_prompt: str | None = None
    if not passed:
        if not resolution_ok:
            retake_prompt = RETAKE_PROMPT_RES
        elif is_blurry:
            retake_prompt = RETAKE_PROMPT_BLUR
        else:
            retake_prompt = RETAKE_PROMPT_NON_MEDICAL

    qc = QualityCheck(
        passed=passed,
        is_blurry=is_blurry,
        is_rotated=False,
        is_non_medical=is_non_medical,
        laplacian_variance=lap_var,
        resolution_ok=resolution_ok,
        issues=issues,
        retake_prompt=retake_prompt,
    )
    if not passed:
        raise QualityRejectException(
            "The uploaded image is too blurry or lacks readable medical content.", qc
        )
    return qc, mime, normalized_bytes


def validate_image_bytes(data: bytes, max_bytes: int) -> tuple[QualityCheck, str]:
    """Validate magic bytes, size, dimensions, blur, and contrast on an uploaded image."""
    qc, mime, _ = _validate_image_bytes_with_exif(data, max_bytes)
    return qc, mime


def validate_pdf_bytes(data: bytes, max_bytes: int) -> tuple[QualityCheck, int, str]:
    """Validate PDF magic bytes, readability, and extract text across pages."""
    if not data:
        qc = QualityCheck(
            passed=False,
            resolution_ok=False,
            issues=["PDF file is empty."],
            retake_prompt=RETAKE_PROMPT_FORMAT,
        )
        raise QualityRejectException("The uploaded PDF is empty.", qc)
    if len(data) > max_bytes:
        raise PayloadTooLargeException(
            f"Uploaded PDF exceeds the {max_bytes // (1024 * 1024)} MB per-file limit."
        )

    try:
        reader = PdfReader(io.BytesIO(data))
        pages_count = len(reader.pages)
        if pages_count == 0:
            raise ValueError("PDF has zero pages")
        page_texts = [(page.extract_text() or "").strip() for page in reader.pages]
    except Exception:
        qc = QualityCheck(
            passed=False,
            is_non_medical=True,
            resolution_ok=False,
            issues=["PDF file could not be parsed or contains no readable pages."],
            retake_prompt=RETAKE_PROMPT_FORMAT,
        )
        raise QualityRejectException("The uploaded PDF could not be read.", qc)

    combined_text = "\n\n---PAGE---\n\n".join(page_texts).strip()
    qc = QualityCheck(
        passed=True,
        is_blurry=False,
        is_rotated=False,
        is_non_medical=False,
        laplacian_variance=None,
        resolution_ok=True,
        issues=[],
        retake_prompt=None,
    )
    return qc, pages_count, combined_text


def validate_upload(
    filename: str, data: bytes, max_bytes: int
) -> tuple[ValidatedUpload, QualityCheck]:
    """Validate a single uploaded image or PDF file (INV-04, 415 spoofed media, 413 oversize)."""
    _check_spoofed_media(filename or "", data)
    if len(data) > max_bytes:
        raise PayloadTooLargeException(
            f"Uploaded file exceeds the {max_bytes // (1024 * 1024)} MB per-file limit."
        )
    mime = detect_mime_from_magic(data)
    sha = hashlib.sha256(data).hexdigest()

    if mime == ALLOWED_PDF_TYPE:
        qc, pages_count, pdf_text = validate_pdf_bytes(data, max_bytes)
        return (
            ValidatedUpload(
                filename=filename or "prescription.pdf",
                content_type=ALLOWED_PDF_TYPE,
                data=data,
                sha256=sha,
                pages_count=pages_count,
                pdf_text=pdf_text,
            ),
            qc,
        )

    qc, detected_mime, normalized_bytes = _validate_image_bytes_with_exif(data, max_bytes)
    return (
        ValidatedUpload(
            filename=filename or "prescription.png",
            content_type=detected_mime,
            data=normalized_bytes,
            sha256=hashlib.sha256(normalized_bytes).hexdigest(),
            pages_count=1,
            pdf_text=None,
        ),
        qc,
    )


def deduplicate_drugs(
    drugs: list[ExtractedDrug], pages_processed: int
) -> tuple[list[ExtractedDrug], DedupSummary]:
    """Deduplicate identical (brand_name, dosage_strength, frequency_normalized) items across pages (INV-06).

    Never merges distinct brand names sharing a molecule (e.g. Dolo 650 and Calpol 500)
    so INV-03 still detects hidden molecule duplication.
    """
    raw_count = len(drugs)
    kept_by_key: dict[tuple[str, str, str], ExtractedDrug] = {}
    merged_pairs: list[DedupMergedPair] = []
    order: list[tuple[str, str, str]] = []

    for item in drugs:
        brand_key = normalize_token(item.brand_name)
        strength_key = normalize_token(item.dosage_strength or "")
        freq_key = (item.frequency_normalized or "UNKNOWN").upper()
        key = (brand_key, strength_key, freq_key)

        if key not in kept_by_key:
            kept_by_key[key] = item
            order.append(key)
            continue

        existing = kept_by_key[key]
        if item.confidence > existing.confidence:
            dropped = existing
            kept_by_key[key] = item
            kept = item
        else:
            dropped = item
            kept = existing

        label_parts = [dropped.brand_name]
        if dropped.dosage_strength:
            label_parts.append(dropped.dosage_strength)
        if dropped.frequency_raw:
            label_parts.append(dropped.frequency_raw)
        elif dropped.frequency_normalized:
            label_parts.append(dropped.frequency_normalized)

        merged_pairs.append(
            DedupMergedPair(
                kept_drug_id=kept.id,
                dropped_label=" ".join(label_parts),
                page_index=dropped.page_index,
                reason="duplicate_brand_strength_frequency",
            )
        )

    deduped = [kept_by_key[k] for k in order]
    summary = DedupSummary(
        pages_processed=max(1, pages_processed),
        raw_items_found=raw_count,
        duplicates_merged=len(merged_pairs),
        merged_pairs=merged_pairs,
    )
    return deduped, summary


def extract_pdf_line_items_heuristic(pdf_text: str) -> list[dict[str, str]]:
    """Lightweight offline PDF line parser matching known drug lines without hallucinating."""
    items: list[dict[str, str]] = []
    if not pdf_text:
        return items
    pages = pdf_text.split("---PAGE---")
    drug_line_re = re.compile(
        r"\b(Dolo\s*650|Dolo\s*500|Calpol\s*500|Calpol\s*650|Combiflam|Augmentin\s*625|"
        r"Pan-?D|Pantocid\s*40|Pantocid-?D|Glycomet\s*500|Glycomet\s*1000|Metformin\s*\d+|"
        r"Amlong\s*5|Azithral\s*500|Crocin\s*500|Crocin\s*Advance|Ecosprin\s*75|"
        r"Montair\s*LC|Telma\s*H|Telma\s*40|Atorva\s*10|Brufen\s*400|Saridon|Clavam\s*625)\b",
        re.IGNORECASE,
    )
    freq_re = re.compile(
        r"\b(OD|BD|TDS|QID|HS|SOS|PRN|STAT|WEEKLY|1-0-1|1-1-1|1-0-0|0-0-1|0-1-0)\b",
        re.IGNORECASE,
    )
    strength_re = re.compile(r"(\d+(?:\.\d+)?\s*(?:mg|mcg|g))", re.IGNORECASE)

    for page_idx, page_text in enumerate(pages):
        for line in page_text.splitlines():
            brand_m = drug_line_re.search(line)
            if not brand_m:
                continue
            freq_m = freq_re.search(line)
            strength_m = strength_re.search(line)
            items.append(
                {
                    "brand_name": brand_m.group(1).strip(),
                    "dosage_strength": strength_m.group(1).strip() if strength_m else "",
                    "frequency_raw": freq_m.group(1).strip() if freq_m else "",
                    "page_index": str(page_idx),
                    "raw_line": line.strip(),
                }
            )
    return items

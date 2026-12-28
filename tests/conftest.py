"""Pytest fixtures providing isolated SQLite/local storage and a real FastAPI TestClient."""

from __future__ import annotations

import io
import os
import sys
from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFilter

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = WORKSPACE_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


@pytest.fixture()
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Force offline demo + SQLite storage inside a fresh tmp_path for every test."""
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("GOOGLE_API_KEY", "")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("GOOGLE_CLOUD_PROJECT", "")
    monkeypatch.setenv("GCS_BUCKET_NAME", "")
    monkeypatch.setenv("GCS_BUCKET", "")
    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("STATIC_DIR", str(WORKSPACE_ROOT / "frontend" / "dist"))

    import app.config as cfg
    import app.rate_limit as rl
    import app.storage as st

    cfg.get_settings.cache_clear()
    st._store_instance = None
    rl.rate_limiter.reset()
    yield data_dir
    cfg.get_settings.cache_clear()
    st._store_instance = None
    rl.rate_limiter.reset()


@pytest.fixture()
def client(isolated_env: Path) -> Iterator[TestClient]:
    """Return a real FastAPI TestClient backed by isolated SQLite storage."""
    from app.main import create_app

    app = create_app()
    with TestClient(app) as tc:
        yield tc


def make_crisp_rx_png(width: int = 800, height: int = 600) -> bytes:
    """Generate a high-contrast, crisp synthetic prescription PNG that passes INV-04."""
    img = Image.new("RGB", (width, height), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    # Draw dark header bar and multiple high-contrast lines resembling an Rx card.
    draw.rectangle([20, 20, width - 20, 90], fill=(15, 23, 42))
    draw.rectangle([20, 120, width - 20, height - 20], outline=(30, 41, 59), width=3)
    for y in range(160, height - 60, 60):
        draw.rectangle([60, y, width - 80, y + 18], fill=(15, 23, 42))
        draw.line([(60, y + 36), (width - 140, y + 36)], fill=(71, 85, 105), width=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def make_blurred_png(width: int = 400, height: int = 300) -> bytes:
    """Generate a heavily blurred PNG that must fail INV-04 Laplacian sharpness."""
    raw = Image.open(io.BytesIO(make_crisp_rx_png(width, height)))
    blurred = raw.filter(ImageFilter.GaussianBlur(radius=18))
    buf = io.BytesIO()
    blurred.save(buf, format="PNG")
    return buf.getvalue()


def make_blank_png(width: int = 400, height: int = 300) -> bytes:
    """Generate a solid white blank PNG that must fail INV-04 contrast check."""
    img = Image.new("RGB", (width, height), color=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def make_tiny_png(width: int = 64, height: int = 64) -> bytes:
    """Generate a low-resolution PNG (<200px) that must fail INV-04."""
    img = Image.new("RGB", (width, height), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    draw.rectangle([4, 4, width - 4, height - 4], fill=(0, 0, 0))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def make_multipage_pdf(pages_text: list[str]) -> bytes:
    """Build a genuine multi-page PDF with selectable text (no external binaries)."""

    def _pdf_escape(s: str) -> str:
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    objects: list[bytes] = []

    def _add(obj: bytes) -> int:
        objects.append(obj)
        return len(objects)

    catalog_id = _add(b"")  # placeholder
    pages_id = _add(b"")    # placeholder
    font_id = _add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

    page_ids: list[int] = []
    for text in pages_text:
        lines = text.splitlines()
        stream_cmds = ["BT", "/F1 12 Tf", "50 750 Td", "16 TL"]
        for i, line in enumerate(lines):
            escaped = _pdf_escape(line)
            if i == 0:
                stream_cmds.append(f"({escaped}) Tj")
            else:
                stream_cmds.append(f"T* ({escaped}) Tj")
        stream_cmds.append("ET")
        stream_bytes = "\n".join(stream_cmds).encode("latin-1")
        content_obj = (
            f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream"
        )
        content_id = _add(content_obj)
        page_obj = (
            f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> /Contents {content_id} 0 R >>"
        ).encode("ascii")
        page_ids.append(_add(page_obj))

    kids_str = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects[catalog_id - 1] = f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode("ascii")
    objects[pages_id - 1] = (
        f"<< /Type /Pages /Kids [{kids_str}] /Count {len(page_ids)} >>".encode("ascii")
    )

    out = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = [0]
    for idx, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out.extend(f"{idx} 0 obj\n".encode("ascii"))
        out.extend(obj)
        out.extend(b"\nendobj\n")

    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))

    out.extend(
        (
            f"trailer\n<< /Size {len(objects) + 1} /Root {catalog_id} 0 R >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n"
        ).encode("ascii")
    )
    return bytes(out)

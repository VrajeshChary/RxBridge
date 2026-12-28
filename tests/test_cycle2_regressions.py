"""Cycle 2 regression tests locking down all Cycle 1 audit findings and Cycle 2 upgrades."""

from __future__ import annotations

import asyncio
import io
import os
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config import Settings
from app.schemas import RiskCitation, StripItem
from app.services.live_voice import strip_markdown
from app.services.verifier import filter_authoritative_sources, verify_regimen_with_telemetry

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent


def test_p0_2_unlisted_strip_with_empty_components_does_not_crash() -> None:
    """Regression test for NameError: decompose_brand in verifier._strip_match_molecules."""
    settings = Settings(google_api_key="", gemini_api_key="", google_cloud_project="")
    strip = StripItem(
        id="strip_unknown",
        brand_name="MysteryBrand 500",
        box_2d=[10, 10, 200, 900],
        confidence=0.9,
        components=[],
    )
    report, strip_matches, _timeline, telemetry = asyncio.run(
        verify_regimen_with_telemetry([], [strip], settings)
    )
    assert any(sm.status == "UNPRESCRIBED_STRIP" for sm in strip_matches)
    assert any(rf.type == "BRAND_MISMATCH" for rf in report.risk_flags)
    stage_names = [t.stage for t in telemetry]
    assert "fdc_molecule_graph" in stage_names
    assert "clinical_grounding" in stage_names
    assert "strip_cross_match" in stage_names
    assert "care_plan_builder" in stage_names


def test_p1_1_authoritative_source_filter_drops_blogs_and_caps_at_6() -> None:
    """Filter drops commercial marketing sites and caps grounded_sources at 6."""
    raw = [
        RiskCitation(title="blog1", url="https://trumachealthcare.net/dolo", source="Google Search"),
        RiskCitation(title="blog2", url="https://vibcare.co.in/paracetamol", source="Google Search"),
        RiskCitation(title="fda1", url="https://www.fda.gov/drugs/acetaminophen", source="Google Search"),
        RiskCitation(title="fda2", url="https://www.fda.gov/drugs/nsaid", source="Google Search"),
        RiskCitation(title="nih", url="https://pubmed.ncbi.nlm.nih.gov/123", source="Google Search"),
        RiskCitation(title="nppa", url="https://nppa.gov.in/nlem", source="Google Search"),
        RiskCitation(title="who", url="https://www.who.int/medicines", source="Google Search"),
        RiskCitation(title="mayo", url="https://www.mayoclinic.org/drugs", source="Google Search"),
        RiskCitation(title="drugs", url="https://www.drugs.com/acetaminophen", source="Google Search"),
        RiskCitation(title="medline", url="https://medlineplus.gov/druginfo", source="Google Search"),
    ]
    filtered = filter_authoritative_sources(raw, max_count=6)
    assert len(filtered) == 6
    urls = [c.url for c in filtered]
    assert all("trumachealthcare.net" not in u and "vibcare.co.in" not in u for u in urls)


def test_p1_2_sync_api_key_env_mirrors_both_names(monkeypatch) -> None:
    """Settings.sync_api_key_env mirrors GEMINI_API_KEY -> GOOGLE_API_KEY cleanly."""
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "test-sentinel-not-real")
    s = Settings(gemini_api_key="test-sentinel-not-real", google_api_key=None)
    s.sync_api_key_env()
    assert os.environ.get("GOOGLE_API_KEY") == "test-sentinel-not-real"
    assert os.environ.get("GEMINI_API_KEY") == "test-sentinel-not-real"


def test_p1_3_strip_markdown_cleans_bold_and_bullets() -> None:
    """Plain-text voice/TTS sanitizer strips **bold** asterisks and bullet markers."""
    raw = "**Dolo (650 mg)**\n* Same active: **Paracetamol**\n- Confirm dose."
    cleaned = strip_markdown(raw)
    assert "**" not in cleaned
    assert "Dolo (650 mg)" in cleaned
    assert "Paracetamol" in cleaned


def test_p2_2_favicon_returns_204_not_spa_html(client: TestClient) -> None:
    """GET /favicon.ico returns 204 No Content instead of text/html SPA fallback."""
    resp = client.get("/favicon.ico")
    assert resp.status_code == 204
    assert "text/html" not in (resp.headers.get("content-type") or "")


def test_cycle2_exif_transpose_rotates_image_upright(client: TestClient, isolated_env: Path) -> None:
    """Images with EXIF Orientation=6 (Rotate 90 CW) are transposed upright before storage."""
    img = Image.new("RGB", (600, 300), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    draw.rectangle([20, 20, 580, 90], fill=(15, 23, 42))
    for y in range(120, 260, 40):
        draw.rectangle([30, y, 560, y + 14], fill=(15, 23, 42))
    exif = img.getexif()
    exif[0x0112] = 6  # Orientation: Rotate 90 CW -> upright is 300x600
    buf = io.BytesIO()
    img.save(buf, format="JPEG", exif=exif, quality=92)

    resp = client.post(
        "/api/prescriptions/extract",
        files=[("files", ("rotated.jpg", buf.getvalue(), "image/jpeg"))],
        data={"ephemeral": "true"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    img_url = body["image_urls"][0]
    fetched = client.get(img_url)
    assert fetched.status_code == 200
    with Image.open(io.BytesIO(fetched.content)) as saved:
        assert saved.size == (300, 600), f"Expected transposed 300x600, got {saved.size}"
    client.delete(f"/api/prescriptions/{body['session_id']}")


def test_cycle2_pipeline_telemetry_populated_on_demo_and_confirm(client: TestClient) -> None:
    """Demo session creation and confirm expose non-empty real pipeline_telemetry."""
    r_demo = client.post("/api/demo/scenario-a?ephemeral=true")
    assert r_demo.status_code == 200
    session = r_demo.json()
    assert len(session.get("pipeline_telemetry", [])) >= 2
    assert all(t["duration_ms"] >= 0 for t in session["pipeline_telemetry"])

    r_conf = client.post(
        f"/api/prescriptions/{session['session_id']}/confirm",
        json={"drugs": session["extracted_drugs"], "language": "en"},
    )
    assert r_conf.status_code == 200
    confirmed = r_conf.json()
    stages = {t["stage"] for t in confirmed.get("pipeline_telemetry", [])}
    assert {"fdc_molecule_graph", "clinical_grounding", "strip_cross_match", "care_plan_builder"} <= stages
    client.delete(f"/api/prescriptions/{session['session_id']}")


def test_cycle2_per_ip_rate_limit_returns_429(tmp_path: Path, monkeypatch) -> None:
    """Per-IP sliding window limiter enforces HTTP 429 + Retry-After on chat endpoint."""
    import app.config as cfg
    import app.rate_limit as rl
    import app.storage as st
    from app.main import create_app

    data_dir = tmp_path / "rl_data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GOOGLE_API_KEY", "")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("GOOGLE_CLOUD_PROJECT", "")
    monkeypatch.setenv("GCS_BUCKET_NAME", "")
    monkeypatch.setenv("GCS_BUCKET", "")
    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("RATE_LIMIT_PER_MINUTE", "2")
    cfg.get_settings.cache_clear()
    st._store_instance = None
    rl.rate_limiter.reset()

    with TestClient(create_app()) as tc:
        sid = tc.post("/api/demo/scenario-a?ephemeral=true").json()["session_id"]
        assert tc.post(f"/api/chat/{sid}", json={"message": "hi", "language": "en"}).status_code == 200
        assert tc.post(f"/api/chat/{sid}", json={"message": "hi again", "language": "en"}).status_code == 200
        r3 = tc.post(f"/api/chat/{sid}", json={"message": "third", "language": "en"})
        assert r3.status_code == 429
        assert "retry-after" in {k.lower() for k in r3.headers.keys()}
        tc.delete(f"/api/prescriptions/{sid}")

    cfg.get_settings.cache_clear()
    st._store_instance = None
    rl.rate_limiter.reset()


def test_cycle2_zero_pii_and_no_secret_in_logs(client: TestClient, caplog, monkeypatch) -> None:
    """Confirm routes and OpenFDA helper do not log drug terms or API keys (INV-10)."""
    import logging

    from app.services.verifier import lookup_openfda_label

    sentinel_key = "SUPER_SECRET_SENTINEL_KEY_XYZ"
    monkeypatch.setenv("GEMINI_API_KEY", sentinel_key)
    with caplog.at_level(logging.DEBUG, logger="rxbridge"):
        r_demo = client.post("/api/demo/scenario-a?ephemeral=true")
        sid = r_demo.json()["session_id"]
        r_conf = client.post(
            f"/api/prescriptions/{sid}/confirm",
            json={"drugs": r_demo.json()["extracted_drugs"], "language": "en"},
        )
        assert r_conf.status_code == 200
        asyncio.run(lookup_openfda_label("NonExistentDrugToken999", api_key=sentinel_key, timeout_s=0.1))
        client.delete(f"/api/prescriptions/{sid}")

    joined = "\n".join(rec.getMessage() for rec in caplog.records)
    assert sentinel_key not in joined
    assert "NonExistentDrugToken999" not in joined


def test_cycle2_frontend_uses_health_and_ships_favicon() -> None:
    """Frontend health check targets /health (never reserved /healthz) and favicon.svg is shipped."""
    api_src = (WORKSPACE_ROOT / "frontend" / "src" / "lib" / "api.ts").read_text(encoding="utf-8")
    assert '"/healthz"' not in api_src
    assert '"/health"' in api_src
    assert (WORKSPACE_ROOT / "frontend" / "public" / "favicon.svg").is_file()
    dist_dir = WORKSPACE_ROOT / "frontend" / "dist"
    if dist_dir.is_dir():
        assert (dist_dir / "favicon.svg").is_file()

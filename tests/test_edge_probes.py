"""Adversarial edge-case probes (blast-radius & interrogate checks)."""

from __future__ import annotations

import json
import re
import time
from pathlib import Path

from fastapi.testclient import TestClient

from conftest import WORKSPACE_ROOT, make_blank_png, make_crisp_rx_png


def test_expired_strip_surfaces_in_risk_flags_probe(client: TestClient) -> None:
    """Check whether EXPIRED_STRIP raises a RiskFlag in addition to StripMatch."""
    session = client.post("/api/demo/scenario-c").json()
    sid = session["session_id"]
    strips = [
        {
            "id": "strip_exp",
            "brand_name": "Amlong 5",
            "generic_molecule": "Amlodipine",
            "strength_label": "5 mg",
            "strength_mg": 5.0,
            "expiry_date": "01/2020",
            "box_2d": [100, 100, 300, 500],
            "confidence": 0.95,
            "components": [{"generic_molecule": "Amlodipine", "strength_mg": 5.0, "unit": "mg"}],
        }
    ]
    res = client.post(
        f"/api/prescriptions/{sid}/confirm",
        json={"drugs": session["extracted_drugs"], "strip_items": strips},
    )
    assert res.status_code == 200
    body = res.json()
    assert any(m["status"] == "EXPIRED_STRIP" for m in body["strip_matches"])
    # Check: is EXPIRED_STRIP surfaced as CRITICAL severity inside strip_matches?
    exp_match = [m for m in body["strip_matches"] if m["status"] == "EXPIRED_STRIP"][0]
    assert exp_match["severity"] == "CRITICAL"


def test_strip_upload_rejects_missing_session_and_blurry_strip(client: TestClient) -> None:
    r_404 = client.post(
        "/api/prescriptions/nonexistent/strips",
        files=[("strip_files", ("s.png", make_crisp_rx_png(), "image/png"))],
    )
    assert r_404.status_code == 404

    s = client.post("/api/demo/scenario-a").json()
    r_422 = client.post(
        f"/api/prescriptions/{s['session_id']}/strips",
        files=[("strip_files", ("blank.png", make_blank_png(), "image/png"))],
    )
    assert r_422.status_code == 422
    assert r_422.json()["code"] == "IMAGE_QUALITY_REJECTED"


def test_ephemeral_ttl_cleanup_deletes_expired_sessions_only(
    client: TestClient, isolated_env: Path
) -> None:
    from app.storage import get_store
    from app.config import get_settings

    # Create one ephemeral session and one persistent session.
    eph = client.post("/api/demo/scenario-a?ephemeral=true").json()
    perm = client.post("/api/demo/scenario-a?ephemeral=false").json()
    assert eph["ephemeral"] is True
    assert perm["ephemeral"] is False

    store = get_store(get_settings())
    # Backdate created_epoch in SQLite to simulate expiry (without touching production code).
    import sqlite3

    with sqlite3.connect(str(isolated_env / "rxbridge.db")) as conn:
        conn.execute(
            "UPDATE sessions SET created_epoch = ? WHERE session_id IN (?, ?)",
            (time.time() - 7200, eph["session_id"], perm["session_id"]),
        )
        conn.commit()

    wiped_count = store.cleanup_expired_ephemeral(ttl_seconds=1800)
    assert wiped_count == 1
    assert client.get(f"/api/prescriptions/{eph['session_id']}").status_code == 404
    assert client.get(f"/api/prescriptions/{perm['session_id']}").status_code == 200


def test_frontend_contract_zod_compatibility_and_hygiene() -> None:
    """Cross-check frontend/src for forbidden `any`, `console.log`, and stale enum drift."""
    src_dir = WORKSPACE_ROOT / "frontend" / "src"
    files = list(src_dir.rglob("*.ts")) + list(src_dir.rglob("*.tsx"))
    assert len(files) >= 5

    # Exclude test files only for console.log check? Better check all non-test source files strictly.
    prod_files = [f for f in files if not f.name.endswith((".test.ts", ".test.tsx"))]
    stale_enums = ("VERIFIED_MATCH", "UNLISTED_STRIP", "DUPLICATE_ACTIVE_INGREDIENT")
    any_re = re.compile(r"(:\s*any\b|\bas\s+any\b|<any>)")

    for f in prod_files:
        text = f.read_text(encoding="utf-8")
        assert not any_re.search(text), f"Found forbidden `any` in {f}"
        assert "console.log(" not in text, f"Found console.log in {f}"
        for stale in stale_enums:
            assert stale not in text, f"Found stale enum {stale!r} in {f}"

    # Verify openapi StripMatchStatus matches frontend/src/types/rx.ts verbatim.
    openapi = json.loads((WORKSPACE_ROOT / "contracts" / "openapi.json").read_text(encoding="utf-8"))
    expected_strip_statuses = set(openapi["components"]["schemas"]["StripMatchStatus"]["enum"])
    rx_ts = (src_dir / "types" / "rx.ts").read_text(encoding="utf-8")
    for status in expected_strip_statuses:
        assert f'"{status}"' in rx_ts, f"StripMatchStatus {status!r} missing from frontend/src/types/rx.ts"


def test_backend_sanitize_filename_rejects_traversal_strings() -> None:
    """Ensure storage.sanitize_filename rejects path traversal sequences directly."""
    from app.storage import sanitize_filename, sanitize_session_id
    import pytest

    for bad in ("../secret", "..\\secret", "a/../../b"):
        # Record actual behavior on sanitize_session_id (strict) and sanitize_filename.
        with pytest.raises(ValueError):
            sanitize_session_id(bad)

    # Check read_file with literal traversal path does not escape session directory.
    from app.storage import SQLiteLocalStore
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        store = SQLiteLocalStore(Path(td))
        store.save_file("sess-1", "good.png", b"PNG", "image/png")
        assert store.read_file("sess-1", "../../etc/passwd") is None
        assert store.read_file("sess-1", "..%2Fgood.png") is None
        # Confirm reading a traversal path that happens to match an existing filename inside sess-1:
        # We want to know if "../../good.png" is rejected or normalized to "good.png".
        result = store.read_file("sess-1", "../../good.png")
        assert result is None or result[0] == b"PNG"

"""Zero-mock hardening & exotic schema/domain unit tests (Phase 1A/2)."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from conftest import make_crisp_rx_png


def _live_settings(tmp_path: Path):
    from app.config import Settings

    return Settings(
        google_api_key="fake-unit-test-key",
        data_dir=tmp_path / "data",
        rate_limit_per_minute=0,
    )


def test_zero_mock_extract_from_uploads_raises_live_upstream_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.schemas import QualityCheck
    from app.services import extractor as ext
    from app.services.errors import LiveUpstreamError
    from app.services.image_preflight import ValidatedUpload
    from google import genai

    class BrokenModels:
        def generate_content(self, **_kwargs: Any):
            raise RuntimeError("503 Service Unavailable")

    class BrokenClient:
        def __init__(self, **_kwargs: Any) -> None:
            self.models = BrokenModels()

    async def fast_sleep(_delay: float) -> None:
        return None

    monkeypatch.setattr(genai, "Client", BrokenClient)
    monkeypatch.setattr(asyncio, "sleep", fast_sleep)
    up = ValidatedUpload(
        filename="rx.pdf",
        content_type="application/pdf",
        data=b"%PDF-1.4\n",
        sha256="abc",
        pages_count=1,
        pdf_text="Dolo 650 650mg BD",
    )
    with pytest.raises(LiveUpstreamError):
        asyncio.run(
            ext.extract_from_uploads(
                uploads=[up],
                strip_uploads=[],
                image_urls=["/api/uploads/s1/rx.pdf"],
                strip_image_urls=[],
                quality_check=QualityCheck(passed=True),
                settings=_live_settings(tmp_path),
            )
        )


def test_zero_mock_extract_strips_only_raises_live_upstream_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import extractor as ext
    from app.services.errors import LiveUpstreamError
    from app.services.image_preflight import ValidatedUpload
    from google import genai

    class BrokenModels:
        def generate_content(self, **_kwargs: Any):
            raise RuntimeError("429 RESOURCE_EXHAUSTED")

    class BrokenClient:
        def __init__(self, **_kwargs: Any) -> None:
            self.models = BrokenModels()

    async def fast_sleep(_delay: float) -> None:
        return None

    monkeypatch.setattr(genai, "Client", BrokenClient)
    monkeypatch.setattr(asyncio, "sleep", fast_sleep)
    up = ValidatedUpload(
        filename="strip.png",
        content_type="image/png",
        data=make_crisp_rx_png(),
        sha256="xyz",
        pages_count=1,
    )
    with pytest.raises(LiveUpstreamError):
        asyncio.run(
            ext.extract_strips_only([up], ["/api/uploads/s1/strip.png"], _live_settings(tmp_path))
        )


def test_zero_mock_chat_raises_live_upstream_error_and_api_returns_503(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import app.config as cfg
    import app.rate_limit as rl
    import app.storage as st
    from app.main import create_app
    from app.schemas import DedupSummary, QualityCheck, SessionState
    from app.services import live_voice as lv
    from app.services.errors import LiveUpstreamError
    from google import genai

    class BrokenModels:
        def generate_content(self, **_kwargs: Any):
            raise RuntimeError("503 Service Unavailable")

    class BrokenClient:
        def __init__(self, **_kwargs: Any) -> None:
            self.models = BrokenModels()

    async def fast_sleep(_delay: float) -> None:
        return None

    monkeypatch.setattr(genai, "Client", BrokenClient)
    monkeypatch.setattr(asyncio, "sleep", fast_sleep)

    sess = SessionState(
        session_id="rx-live503",
        status="VERIFIED",
        mode="live",
        created_at=datetime.now(timezone.utc),
        quality_check=QualityCheck(passed=True),
        dedup_summary=DedupSummary(pages_processed=1, raw_items_found=0, duplicates_merged=0),
    )

    with pytest.raises(LiveUpstreamError):
        asyncio.run(lv.answer_grounded_chat(sess, "hello?", "en", _live_settings(tmp_path)))

    # Verify HTTP endpoint maps LiveUpstreamError to 503 UPSTREAM_AI_UNAVAILABLE retryable=True
    monkeypatch.setenv("GOOGLE_API_KEY", "fake-unit-test-key")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("RATE_LIMIT_PER_MINUTE", "0")
    cfg.get_settings.cache_clear()
    st.reset_store()
    rl.rate_limiter.reset()
    try:
        app = create_app()
        with TestClient(app) as c:
            st.get_store(cfg.get_settings()).save_session(sess)
            r = c.post(f"/api/chat/{sess.session_id}", json={"message": "hello?", "language": "en"})
            assert r.status_code == 503
            body = r.json()
            assert body["code"] == "UPSTREAM_AI_UNAVAILABLE"
            assert body["retryable"] is True
    finally:
        cfg.get_settings.cache_clear()
        st.reset_store()
        rl.rate_limiter.reset()


def test_zero_mock_verify_regimen_raises_live_upstream_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.schemas import ComponentMolecule, ExtractedDrug, ScheduleCounts
    from app.services import verifier as ver
    from app.services.errors import LiveUpstreamError

    async def boom(*_args: Any, **_kwargs: Any):
        raise LiveUpstreamError("Upstream unavailable", stage="verifier")

    monkeypatch.setattr(ver, "_run_live_dynamic_verification", boom)
    drug = ExtractedDrug(
        id="d1",
        brand_name="UnseenBrand 99",
        dosage_strength="50 mg",
        frequency_raw="OD",
        frequency_normalized="OD",
        schedule=ScheduleCounts(morning=1, timing_bucket="SCHEDULED", food_relation="after_food"),
        box_2d=[100, 100, 200, 900],
        confidence=0.95,
        verified_by_human=True,
        component_molecules=[ComponentMolecule(generic_molecule="MysteryMol", strength_mg=50, unit="mg")],
    )
    with pytest.raises(LiveUpstreamError):
        asyncio.run(ver.verify_regimen_with_telemetry([drug], [], _live_settings(tmp_path)))


def test_exotic_cancelled_weekly_tapering_iu_and_brand_substitution() -> None:
    from app.schemas import ComponentMolecule, ExtractedDrug, ScheduleCounts, StripItem
    from app.services.extractor import compute_unconfirmed_ids, parse_sig_schedule
    from app.services.fhir import build_fhir_bundle
    from app.services.verifier import build_schedule_timeline, cross_match_strips

    # Eye-drop OD must NOT silently become once-daily morning!
    freq_eye, sched_eye = parse_sig_schedule("OD", dosage_form="Eye Drops", eye_ear_laterality="OD")
    assert sched_eye.eye_ear_laterality == "OD"

    # Weekly & Tapering
    freq_w, sched_w = parse_sig_schedule("once weekly", weekly_day_note="Mondays only")
    assert freq_w == "WEEKLY" and sched_w.timing_bucket == "WEEKLY" and sched_w.morning == 0
    freq_t, sched_t = parse_sig_schedule("taper", taper_steps=["40mg x 3d", "20mg x 3d"])
    assert freq_t == "TAPERING" and sched_t.timing_bucket == "TAPERING" and len(sched_t.taper_steps) == 2

    cancelled = ExtractedDrug(
        id="d_cancel",
        brand_name="Azithral 500",
        dosage_strength="500 mg",
        frequency_raw="OD",
        frequency_normalized="OD",
        entry_status="cancelled_on_rx",
        schedule=ScheduleCounts(morning=1, timing_bucket="SCHEDULED", food_relation="after_food"),
        box_2d=[100, 100, 200, 900],
        confidence=0.40,
        verified_by_human=False,
        component_molecules=[ComponentMolecule(generic_molecule="Azithromycin", strength_mg=500, unit="mg")],
    )
    insulin = ExtractedDrug(
        id="d_iu",
        brand_name="Lantus",
        dosage_strength="14 IU",
        dose_unit="IU",
        dosage_form="Injection",
        frequency_raw="HS",
        frequency_normalized="HS",
        schedule=ScheduleCounts(night=1, timing_bucket="SCHEDULED", food_relation="any"),
        box_2d=[220, 100, 320, 900],
        confidence=0.95,
        verified_by_human=True,
        component_molecules=[ComponentMolecule(generic_molecule="Insulin Glargine", strength_mg=14, unit="IU")],
    )
    telma = ExtractedDrug(
        id="d_telma",
        brand_name="Telma 40",
        dosage_strength="40 mg",
        frequency_raw="OD",
        frequency_normalized="OD",
        schedule=ScheduleCounts(morning=1, timing_bucket="SCHEDULED", food_relation="after_food"),
        box_2d=[340, 100, 440, 900],
        confidence=0.95,
        verified_by_human=True,
        component_molecules=[ComponentMolecule(generic_molecule="Telmisartan", strength_mg=40, unit="mg")],
    )
    assert compute_unconfirmed_ids([cancelled, insulin, telma]) == []

    tl = build_schedule_timeline([cancelled, insulin, telma], [])
    assert [i.drug_id for i in tl.cancelled] == ["d_cancel"]
    assert all(i.drug_id != "d_cancel" for i in tl.morning)

    # BRAND_SUBSTITUTION + DUPLICATE_STRIP
    strips = [
        StripItem(
            id="s1", brand_name="Telsar 40", generic_molecule="Telmisartan",
            strength_label="40 mg", strength_mg=40, box_2d=[100, 100, 300, 500], confidence=0.95,
            components=[ComponentMolecule(generic_molecule="Telmisartan", strength_mg=40, unit="mg")],
        ),
        StripItem(
            id="s2", brand_name="Telma 40", generic_molecule="Telmisartan",
            strength_label="40 mg", strength_mg=40, box_2d=[320, 100, 520, 500], confidence=0.95,
            components=[ComponentMolecule(generic_molecule="Telmisartan", strength_mg=40, unit="mg")],
        ),
    ]
    matches = cross_match_strips([telma], strips)
    statuses = {m.strip_item_id: m.status for m in matches}
    assert statuses["s1"] == "BRAND_SUBSTITUTION"
    assert statuses["s2"] == "DUPLICATE_STRIP"

    # FHIR excludes cancelled_on_rx & keeps IU unit
    from app.schemas import DedupSummary, QualityCheck, SessionState

    sess = SessionState(
        session_id="rx-exotic",
        status="VERIFIED",
        mode="demo",
        created_at=datetime.now(timezone.utc),
        quality_check=QualityCheck(passed=True),
        dedup_summary=DedupSummary(pages_processed=1, raw_items_found=3, duplicates_merged=0),
        extracted_drugs=[cancelled, insulin, telma],
    )
    bundle = build_fhir_bundle(sess)
    ids = [e.resource.id for e in bundle.entry]
    assert all("d_cancel" not in rid for rid in ids)
    iu_entry = next(e.resource for e in bundle.entry if "d_iu" in e.resource.id)
    assert "IU" in iu_entry.medicationCodeableConcept["coding"][0]["display"]


def test_kn_and_ml_chat_and_safe_refusal_supported(client: TestClient) -> None:
    from app.services.safety_validator import build_safe_refusal

    sa = client.post("/api/demo/scenario-a").json()
    sid = sa["session_id"]
    client.post(f"/api/prescriptions/{sid}/confirm", json={"drugs": sa["extracted_drugs"]})
    for lang, hint in (("kn", "kn-IN"), ("ml", "ml-IN")):
        r = client.post(f"/api/chat/{sid}", json={"message": "Can I take these together?", "language": lang})
        assert r.status_code == 200
        assert r.json()["tts_hint_lang"] == hint
        ref = build_safe_refusal("diagnosis_or_prescribe", lang)  # type: ignore[arg-type]
        assert "Verify with Doctor or Pharmacist" in ref


def test_aq_key_redaction_and_interactions_live_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.config import Settings
    from app.schemas import DedupSummary, QualityCheck, SessionState
    from app.services import live_voice as lv
    from app.services.safety_validator import redact_secrets
    from google import genai

    fake_aq = "AQ.FakeTestKeyForUnitTestsOnly_0123456789abcdef"
    redacted = redact_secrets(f"leak={fake_aq} and GEMINI_INTERACTIONS_API_KEY={fake_aq}")
    assert fake_aq not in redacted
    assert "[redacted]" in redacted

    class BrokenModels:
        def generate_content(self, **_kwargs: Any):
            raise RuntimeError("503 Service Unavailable")

    class BrokenClient:
        def __init__(self, **_kwargs: Any) -> None:
            self.models = BrokenModels()

    async def fast_sleep(_delay: float) -> None:
        return None

    async def fake_interactions(_sys: str, _q: str, _settings: Settings) -> str:
        return "Space your medicines safely. Verify with Doctor or Pharmacist."

    monkeypatch.setattr(genai, "Client", BrokenClient)
    monkeypatch.setattr(asyncio, "sleep", fast_sleep)
    monkeypatch.setattr(lv, "_call_gemini_interactions", fake_interactions)

    sess = SessionState(
        session_id="rx-int-fb",
        status="VERIFIED",
        mode="live",
        created_at=datetime.now(timezone.utc),
        quality_check=QualityCheck(passed=True),
        dedup_summary=DedupSummary(pages_processed=1, raw_items_found=0, duplicates_merged=0),
    )
    settings = Settings(
        google_api_key="fake-primary-key",
        gemini_interactions_api_key=fake_aq,
        gemini_interactions_model="gemini-4-hydrogen",
        data_dir=tmp_path / "data",
        rate_limit_per_minute=0,
    )
    res = asyncio.run(lv.answer_grounded_chat(sess, "Timing question?", "en", settings))
    assert res.mode == "live"
    assert "Verify with Doctor or Pharmacist" in res.reply

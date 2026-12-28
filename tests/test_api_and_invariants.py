"""Comprehensive behavioral & safety invariant tests for RxBridge AI (INV-01..INV-10)."""

from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from conftest import (
    WORKSPACE_ROOT,
    make_blank_png,
    make_blurred_png,
    make_crisp_rx_png,
    make_multipage_pdf,
    make_tiny_png,
)

OPENAPI_SPEC: dict[str, Any] = json.loads(
    (WORKSPACE_ROOT / "contracts" / "openapi.json").read_text(encoding="utf-8")
)
SCHEMAS: dict[str, Any] = OPENAPI_SPEC["components"]["schemas"]
SAFETY_BANNER = "Verify with Doctor or Pharmacist"
BANNED_PHRASES = ("stop taking", "you have", "discontinue immediately", "discontinue now", "replace your prescription")


def _assert_matches_openapi_schema(data: Any, schema_name: str, path: str = "$") -> None:
    """Validate required fields, enums, consts, and nested $ref types against contracts/openapi.json."""
    schema = SCHEMAS[schema_name]
    _validate_node(data, schema, path)


def _validate_node(value: Any, schema: dict[str, Any], path: str) -> None:
    if "$ref" in schema:
        ref_name = schema["$ref"].split("/")[-1]
        _validate_node(value, SCHEMAS[ref_name], path)
        return
    if "anyOf" in schema:
        errors: list[str] = []
        for branch in schema["anyOf"]:
            try:
                _validate_node(value, branch, path)
                return
            except AssertionError as exc:
                errors.append(str(exc))
        raise AssertionError(f"{path}: value {value!r} matched no anyOf branch: {errors}")

    stype = schema.get("type")
    if isinstance(stype, list):
        if value is None and "null" in stype:
            return
        non_null = [t for t in stype if t != "null"]
        assert non_null, f"{path}: expected null, got {value!r}"
        stype = non_null[0]

    if "const" in schema:
        assert value == schema["const"], f"{path}: expected const {schema['const']!r}, got {value!r}"
    if "enum" in schema:
        assert value in schema["enum"], f"{path}: {value!r} not in enum {schema['enum']}"

    if stype == "object":
        assert isinstance(value, dict), f"{path}: expected dict, got {type(value)}"
        for req in schema.get("required", []):
            assert req in value, f"{path}: missing required key {req!r}"
        props = schema.get("properties", {})
        for k, sub_schema in props.items():
            if k in value:
                _validate_node(value[k], sub_schema, f"{path}.{k}")
    elif stype == "array":
        assert isinstance(value, list), f"{path}: expected list, got {type(value)}"
        if "minItems" in schema:
            assert len(value) >= schema["minItems"], f"{path}: len {len(value)} < {schema['minItems']}"
        if "maxItems" in schema:
            assert len(value) <= schema["maxItems"], f"{path}: len {len(value)} > {schema['maxItems']}"
        if "prefixItems" in schema:
            for idx, (item, sub_schema) in enumerate(zip(value, schema["prefixItems"])):
                _validate_node(item, sub_schema, f"{path}[{idx}]")
        elif "items" in schema and isinstance(schema["items"], dict):
            for idx, item in enumerate(value):
                _validate_node(item, schema["items"], f"{path}[{idx}]")
    elif stype == "string":
        assert isinstance(value, str), f"{path}: expected str, got {type(value)}"
    elif stype == "boolean":
        assert isinstance(value, bool), f"{path}: expected bool, got {type(value)}"
    elif stype == "integer":
        assert isinstance(value, int) and not isinstance(value, bool), f"{path}: expected int, got {value!r}"
    elif stype == "number":
        assert isinstance(value, (int, float)) and not isinstance(value, bool), f"{path}: expected number, got {value!r}"


def _assert_valid_box(box: list[int]) -> None:
    assert len(box) == 4
    ymin, xmin, ymax, xmax = box
    assert all(isinstance(v, int) and 0 <= v <= 1000 for v in box)
    assert ymin < ymax, f"Invalid y bounds: {box}"
    assert xmin < xmax, f"Invalid x bounds: {box}"


# ---------------------------------------------------------------------------
# Health & Demo Scenarios + Contract Cross-Check
# ---------------------------------------------------------------------------


def test_health_endpoints_offline_demo_sqlite(client: TestClient) -> None:
    for path in ("/healthz", "/health"):
        resp = client.get(path)
        assert resp.status_code == 200
        body = resp.json()
        _assert_matches_openapi_schema(body, "HealthResponse")
        assert body["status"] == "ok"
        assert body["mode"] == "demo"
        assert body["storage"] == "sqlite"
        assert body["version"] == "1.0.0"


def test_demo_scenarios_and_sample_assets_and_boxes(client: TestClient) -> None:
    resp = client.get("/api/demo/scenarios")
    assert resp.status_code == 200
    data = resp.json()
    _assert_matches_openapi_schema(data, "DemoScenarioListResponse")
    ids = {s["id"] for s in data["scenarios"]}
    assert ids == {"scenario-a", "scenario-b", "scenario-c"}

    for s in data["scenarios"]:
        rx_resp = client.get(s["rx_image_url"])
        assert rx_resp.status_code == 200
        assert rx_resp.content.startswith(b"\x89PNG\r\n\x1a\n")
        img = Image.open(io.BytesIO(rx_resp.content))
        assert img.size[0] >= 200 and img.size[1] >= 200

        if s.get("strip_image_url"):
            st_resp = client.get(s["strip_image_url"])
            assert st_resp.status_code == 200
            assert st_resp.content.startswith(b"\x89PNG\r\n\x1a\n")

        start_resp = client.post(f"/api/demo/{s['id']}")
        assert start_resp.status_code == 200
        session = start_resp.json()
        _assert_matches_openapi_schema(session, "SessionState")
        assert session["status"] == "EXTRACTED"
        assert session["disclaimer"] == SAFETY_BANNER
        assert len(session["extracted_drugs"]) >= 1
        for drug in session["extracted_drugs"]:
            _assert_valid_box(drug["box_2d"])
        for strip in session["strip_items"]:
            _assert_valid_box(strip["box_2d"])


# ---------------------------------------------------------------------------
# INV-01: HITL Hard Gate
# ---------------------------------------------------------------------------


def test_inv01_hitl_gate_blocks_low_confidence_and_missing_fields(client: TestClient) -> None:
    start = client.post("/api/demo/scenario-b")
    assert start.status_code == 200
    session = start.json()
    sid = session["session_id"]

    # Confirm without verifying drug_b2 (confidence 0.62) -> HTTP 409.
    res_block = client.post(f"/api/prescriptions/{sid}/confirm", json={"drugs": session["extracted_drugs"]})
    assert res_block.status_code == 409
    err = res_block.json()
    _assert_matches_openapi_schema(err, "HitlGateError")
    assert err["unconfirmed_item_ids"] == ["drug_b2"]

    # Session must remain EXTRACTED.
    fetched = client.get(f"/api/prescriptions/{sid}").json()
    assert fetched["status"] == "EXTRACTED"

    # Missing dosage_strength on an otherwise high-confidence item must also trigger 409.
    drugs_missing = [dict(d) for d in session["extracted_drugs"]]
    for d in drugs_missing:
        d["verified_by_human"] = True
    drugs_missing[0]["verified_by_human"] = False
    drugs_missing[0]["dosage_strength"] = ""
    res_missing_dose = client.post(f"/api/prescriptions/{sid}/confirm", json={"drugs": drugs_missing})
    assert res_missing_dose.status_code == 409
    assert drugs_missing[0]["id"] in res_missing_dose.json()["unconfirmed_item_ids"]

    # Missing frequency_raw must also trigger 409.
    drugs_missing[0]["dosage_strength"] = "40 mg / 30 mg"
    drugs_missing[0]["frequency_raw"] = None
    res_missing_freq = client.post(f"/api/prescriptions/{sid}/confirm", json={"drugs": drugs_missing})
    assert res_missing_freq.status_code == 409
    assert drugs_missing[0]["id"] in res_missing_freq.json()["unconfirmed_item_ids"]

    # Human confirms all flagged items -> HTTP 200 VERIFIED with confirmed_at timestamp.
    confirmed_drugs = [dict(d) for d in session["extracted_drugs"]]
    for d in confirmed_drugs:
        if d["id"] == "drug_b2":
            d["verified_by_human"] = True
    res_ok = client.post(f"/api/prescriptions/{sid}/confirm", json={"drugs": confirmed_drugs})
    assert res_ok.status_code == 200
    verified = res_ok.json()
    _assert_matches_openapi_schema(verified, "SessionState")
    assert verified["status"] == "VERIFIED"
    assert verified["confirmed_at"] is not None
    assert verified["unconfirmed_item_ids"] == []


# ---------------------------------------------------------------------------
# INV-02: Non-Diagnostic Clinical Guardrail
# ---------------------------------------------------------------------------


def test_inv02_guardrail_sanitizes_banned_phrases_and_enforces_citations(client: TestClient) -> None:
    from app.schemas import RiskCitation, RiskFlag
    from app.services.verifier import enforce_risk_flag_guardrail, sanitize_non_diagnostic_text

    dirty = (
        "You have liver failure. Stop taking immediately and discontinue now. "
        "Replace your prescription and stop taking Dolo."
    )
    cleaned = sanitize_non_diagnostic_text(dirty)
    low = cleaned.lower()
    for phrase in BANNED_PHRASES:
        assert phrase not in low, f"Banned phrase survived sanitization: {phrase!r} in {cleaned!r}"

    rf = RiskFlag(
        id="r_test",
        severity="HIGH",
        type="DUPLICATE_MOLECULE",
        title="You have duplicate drugs",
        details="Stop taking immediately.",
        involved_drug_ids=["d1"],
        involved_molecules=["Paracetamol"],
        citations=[RiskCitation(title="Ref", url="https://open.fda.gov/apis/drug/label/", source="OpenFDA")],
        action_required="Check dose.",
    )
    guarded = enforce_risk_flag_guardrail(rf)
    assert "doctor or pharmacist" in guarded.action_required.lower()
    assert len(guarded.citations) >= 1
    assert "you have" not in guarded.title.lower()
    assert "stop taking immediately" not in guarded.details.lower()

    # Check every RiskFlag across all 3 verified demo scenarios.
    for scen in ("scenario-a", "scenario-b", "scenario-c"):
        s = client.post(f"/api/demo/{scen}").json()
        drugs = s["extracted_drugs"]
        for d in drugs:
            d["verified_by_human"] = True
        v = client.post(f"/api/prescriptions/{s['session_id']}/confirm", json={"drugs": drugs}).json()
        _assert_matches_openapi_schema(v, "SessionState")
        assert v["verification"]["safety_banner"] == SAFETY_BANNER
        for flag in v["verification"]["risk_flags"]:
            assert len(flag["citations"]) >= 1
            assert "doctor or pharmacist" in flag["action_required"].lower()
            combined = f"{flag['title']} {flag['details']} {flag['action_required']}".lower()
            for phrase in BANNED_PHRASES:
                assert phrase not in combined, f"{scen} flag contained {phrase!r}: {combined!r}"


# ---------------------------------------------------------------------------
# INV-03: FDC Molecule Decomposition & Daily Load Aggregation
# ---------------------------------------------------------------------------


def test_inv03_fdc_decomposition_and_scenario_a_paracetamol_load(client: TestClient) -> None:
    from app.services.fdc_catalog import decompose_drug, normalize_molecule

    assert normalize_molecule("Acetaminophen") == "paracetamol"
    assert normalize_molecule("APAP") == "paracetamol"
    assert normalize_molecule("Amoxycillin") == "amoxicillin"

    combiflam, is_fdc, _ = decompose_drug("Combiflam", None, None)
    assert is_fdc is True
    assert {(c.generic_molecule, c.strength_mg) for c in combiflam} == {
        ("Ibuprofen", 400.0),
        ("Paracetamol", 325.0),
    }

    augmentin, is_fdc, _ = decompose_drug("Augmentin 625", None, None)
    assert is_fdc is True
    assert {(c.generic_molecule, c.strength_mg) for c in augmentin} == {
        ("Amoxicillin", 500.0),
        ("Clavulanic Acid", 125.0),
    }

    pand, is_fdc, _ = decompose_drug("Pan-D", None, None)
    assert is_fdc is True
    assert {(c.generic_molecule, c.strength_mg) for c in pand} == {
        ("Pantoprazole", 40.0),
        ("Domperidone", 30.0),
    }

    # Scenario A live verification: Dolo 650 (BD=1300) + Calpol 500 (TDS=1500) + Combiflam (TDS=975) = 3775 mg/day.
    session = client.post("/api/demo/scenario-a").json()
    sid = session["session_id"]
    verified = client.post(
        f"/api/prescriptions/{sid}/confirm", json={"drugs": session["extracted_drugs"]}
    ).json()
    _assert_matches_openapi_schema(verified, "SessionState")

    loads = {m["generic_molecule"]: m for m in verified["verification"]["molecule_loads"]}
    pcm = loads["Paracetamol"]
    assert pcm["total_daily_mg"] == 3775.0
    assert pcm["max_safe_daily_mg"] == 4000.0
    assert pcm["ratio_to_max"] == 0.94
    assert pcm["exceeds_recommended_max"] is False
    assert set(pcm["source_drugs"]) == {"Dolo 650", "Calpol 500", "Combiflam"}

    dup_flags = [
        rf for rf in verified["verification"]["risk_flags"]
        if rf["type"] in ("DUPLICATE_MOLECULE", "OVERDOSE_THRESHOLD")
        and "Paracetamol" in rf["involved_molecules"]
    ]
    assert len(dup_flags) >= 1
    assert dup_flags[0]["severity"] in ("HIGH", "CRITICAL")
    assert dup_flags[0]["daily_load_mg"] == 3775.0


# ---------------------------------------------------------------------------
# INV-04: Blurry / Blank / Tiny / Corrupted / Non-Medical Uploads
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "label,filename,payload,content_type",
    [
        ("blurred", "blurry.png", make_blurred_png(), "image/png"),
        ("blank", "blank.png", make_blank_png(), "image/png"),
        ("tiny", "tiny.png", make_tiny_png(), "image/png"),
        ("corrupt", "corrupt.png", b"\x89PNG\r\n\x1a\nnot_valid_image_bytes", "image/png"),
        ("disguised_text", "fake.png", b"hello this is plain text not a png", "image/png"),
        ("empty", "empty.png", b"", "image/png"),
        ("sliver", "sliver.png", make_crisp_rx_png(1400, 210), "image/png"),
    ],
)
def test_inv04_rejects_bad_uploads_with_422_and_zero_hallucinated_drugs(
    client: TestClient,
    label: str,
    filename: str,
    payload: bytes,
    content_type: str,
) -> None:
    resp = client.post(
        "/api/prescriptions/extract",
        files=[("files", (filename, payload, content_type))],
    )
    assert resp.status_code == 422, f"{label}: expected 422, got {resp.status_code}: {resp.text}"
    body = resp.json()
    _assert_matches_openapi_schema(body, "QualityRejectError")
    assert body["code"] == "IMAGE_QUALITY_REJECTED"
    assert len(body["retake_prompt"]) > 10
    assert body["quality_check"]["passed"] is False


def test_inv04_accepts_valid_upload_with_strip_and_hallucinates_nothing_offline(
    client: TestClient,
) -> None:
    rx_png = make_crisp_rx_png()
    strip_png = make_crisp_rx_png(600, 400)
    resp = client.post(
        "/api/prescriptions/extract",
        files=[
            ("files", ("rx.png", rx_png, "image/png")),
            ("strip_files", ("strip.png", strip_png, "image/png")),
        ],
        data={"ephemeral": "true"},
    )
    assert resp.status_code == 200
    session = resp.json()
    _assert_matches_openapi_schema(session, "SessionState")
    assert session["ephemeral"] is True
    assert session["extracted_drugs"] == []  # offline never hallucinates drugs from raw images
    assert len(session["image_urls"]) == 1
    assert len(session["strip_image_urls"]) == 1

    # Stored uploads must be servable until wiped.
    img_get = client.get(session["image_urls"][0])
    assert img_get.status_code == 200
    assert img_get.content == rx_png
    st_get = client.get(session["strip_image_urls"][0])
    assert st_get.status_code == 200
    assert st_get.content == strip_png


# ---------------------------------------------------------------------------
# INV-05: Missing, Ambiguous, or SOS/PRN Timing Guard
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "raw,expected_freq,expected_bucket,expected_as_needed",
    [
        ("SOS", "SOS", "AS_NEEDED", True),
        ("PRN", "PRN", "AS_NEEDED", True),
        ("as needed for pain", "SOS", "AS_NEEDED", True),
        ("when required", "SOS", "AS_NEEDED", True),
        ("", "UNKNOWN", "CONFIRM_TIMING", False),
        (None, "UNKNOWN", "CONFIRM_TIMING", False),
        ("illegible scribble", "UNKNOWN", "CONFIRM_TIMING", False),
    ],
)
def test_inv05_never_defaults_sos_prn_or_missing_to_morning(
    raw: str | None,
    expected_freq: str,
    expected_bucket: str,
    expected_as_needed: bool,
) -> None:
    from app.services.extractor import parse_sig_schedule

    freq, sched = parse_sig_schedule(raw)
    assert freq == expected_freq
    assert sched.timing_bucket == expected_bucket
    assert sched.as_needed is expected_as_needed
    assert sched.morning == 0
    assert sched.afternoon == 0
    assert sched.night == 0


def test_inv05_scenario_b_sos_routed_to_as_needed_bucket(client: TestClient) -> None:
    session = client.post("/api/demo/scenario-b").json()
    for d in session["extracted_drugs"]:
        d["verified_by_human"] = True
    verified = client.post(
        f"/api/prescriptions/{session['session_id']}/confirm",
        json={"drugs": session["extracted_drugs"]},
    ).json()
    tl = verified["schedule_timeline"]
    morning_ids = {item["drug_id"] for item in tl["morning"]}
    as_needed_ids = {item["drug_id"] for item in tl["as_needed_or_confirm"]}
    assert "drug_b3" not in morning_ids
    assert "drug_b3" in as_needed_ids


# ---------------------------------------------------------------------------
# INV-06: Multi-Page PDF & Duplicate Scan Deduplication
# ---------------------------------------------------------------------------


def test_inv06_multipage_pdf_deduplicates_without_false_duplicate_therapy(
    client: TestClient,
) -> None:
    pdf_bytes = make_multipage_pdf(
        [
            "Discharge Rx Page 1\nPantocid 40 40mg OD\nDolo 650 650mg BD",
            "Discharge Rx Page 2\nPantocid 40 40mg OD\nCalpol 500 500mg TDS",
        ]
    )
    resp = client.post(
        "/api/prescriptions/extract",
        files=[("files", ("discharge.pdf", pdf_bytes, "application/pdf"))],
    )
    assert resp.status_code == 200
    session = resp.json()
    _assert_matches_openapi_schema(session, "SessionState")

    ds = session["dedup_summary"]
    assert ds["pages_processed"] == 2
    assert ds["raw_items_found"] == 4
    assert ds["duplicates_merged"] == 1
    assert len(ds["merged_pairs"]) == 1
    assert "Pantocid" in ds["merged_pairs"][0]["dropped_label"]

    # Distinct brands sharing Paracetamol (Dolo 650 & Calpol 500) must NOT be merged.
    brands = [d["brand_name"] for d in session["extracted_drugs"]]
    assert len(brands) == 3
    assert "Dolo 650" in brands
    assert "Calpol 500" in brands

    # Verify: Pantoprazole should NOT raise a duplicate-molecule alarm; Paracetamol SHOULD.
    for d in session["extracted_drugs"]:
        d["verified_by_human"] = True
    verified = client.post(
        f"/api/prescriptions/{session['session_id']}/confirm",
        json={"drugs": session["extracted_drugs"]},
    ).json()
    dup_mols = {
        m
        for rf in verified["verification"]["risk_flags"]
        if rf["type"] in ("DUPLICATE_MOLECULE", "OVERDOSE_THRESHOLD")
        for m in rf["involved_molecules"]
    }
    assert "Pantoprazole" not in dup_mols
    assert "Paracetamol" in dup_mols


# ---------------------------------------------------------------------------
# INV-07: API Backoff Resilience & WebSocket Fallback
# ---------------------------------------------------------------------------


def test_inv07_gemini_extraction_retries_transient_429_and_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.config import Settings
    from app.services import extractor as ext_mod
    from google import genai

    calls = {"count": 0}
    sleeps: list[float] = []

    class FakeResponse:
        text = json.dumps({"is_medical_document": True, "drugs": [], "strips": []})

    class FakeModels:
        def generate_content(self, **_kwargs: Any) -> FakeResponse:
            calls["count"] += 1
            if calls["count"] == 1:
                raise RuntimeError("HTTP 429 RESOURCE_EXHAUSTED")
            if calls["count"] == 2:
                raise RuntimeError("HTTP 503 Service Unavailable")
            return FakeResponse()

    class FakeClient:
        def __init__(self, **_kwargs: Any) -> None:
            self.models = FakeModels()

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr(genai, "Client", FakeClient)
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)

    settings = Settings(google_api_key="fake-unit-test-key")
    result = asyncio.run(ext_mod._call_gemini_extraction([], [], settings))
    assert result.is_medical_document is True
    assert calls["count"] == 3
    assert len(sleeps) == 2
    assert sleeps[1] > sleeps[0]


def test_inv07_voice_websocket_emits_fallback_required_offline(client: TestClient) -> None:
    session = client.post("/api/demo/scenario-a").json()
    sid = session["session_id"]

    with client.websocket_connect(f"/ws/voice/{sid}?lang=te") as ws:
        raw = ws.receive_text()
        ev = json.loads(raw)
        _assert_matches_openapi_schema(ev, "VoiceServerEvent")
        assert ev["type"] == "fallback_required"
        assert ev["chat_endpoint"] == f"/api/chat/{sid}"
        assert ev["language"] == "te"

    # Missing session must emit error event cleanly.
    with client.websocket_connect("/ws/voice/does-not-exist?lang=en") as ws:
        raw = ws.receive_text()
        ev = json.loads(raw)
        assert ev["type"] == "error"


# ---------------------------------------------------------------------------
# INV-08: Regional Code-Switching Grounded Chat
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "lang,message,expect_token",
    [
        ("en", "Can I take Dolo and Calpol together?", "Paracetamol"),
        ("te", "Ee tablets kalipi vesukovacha?", "Paracetamol"),
        ("hi", "Kya main Dolo aur Calpol saath le sakta hoon?", "Paracetamol"),
        ("ta", "இந்த மாத்திரைகளை ஒன்றாக எடுக்கலாமா?", "Paracetamol"),
    ],
)
def test_inv08_multilingual_and_code_switched_chat_is_grounded(
    client: TestClient, lang: str, message: str, expect_token: str
) -> None:
    session = client.post("/api/demo/scenario-a").json()
    sid = session["session_id"]
    client.post(f"/api/prescriptions/{sid}/confirm", json={"drugs": session["extracted_drugs"]})

    resp = client.post(f"/api/chat/{sid}", json={"message": message, "language": lang})
    assert resp.status_code == 200
    body = resp.json()
    _assert_matches_openapi_schema(body, "ChatResponse")
    assert body["disclaimer"] == SAFETY_BANNER
    assert expect_token.lower() in body["reply"].lower()
    assert len(body["cited_risk_ids"]) >= 1
    assert len(body["citations"]) >= 1
    low = body["reply"].lower()
    for phrase in BANNED_PHRASES:
        assert phrase not in low


# ---------------------------------------------------------------------------
# INV-09: FHIR R4 Schema Validity
# ---------------------------------------------------------------------------


def test_inv09_fhir_blocked_before_verify_and_valid_r4_after(client: TestClient) -> None:
    session = client.post("/api/demo/scenario-a").json()
    sid = session["session_id"]

    unverified = client.get(f"/api/prescriptions/{sid}/fhir")
    assert unverified.status_code == 409
    err = unverified.json()
    _assert_matches_openapi_schema(err, "NotVerifiedError")
    assert err["code"] == "SESSION_NOT_VERIFIED"

    client.post(f"/api/prescriptions/{sid}/confirm", json={"drugs": session["extracted_drugs"]})
    resp = client.get(f"/api/prescriptions/{sid}/fhir")
    assert resp.status_code == 200
    assert "application/fhir+json" in resp.headers.get("content-type", "")
    bundle = resp.json()
    _assert_matches_openapi_schema(bundle, "FhirBundle")
    assert bundle["resourceType"] == "Bundle"
    assert bundle["type"] == "collection"
    assert len(bundle["entry"]) == 4
    for entry in bundle["entry"]:
        res = entry["resource"]
        assert res["resourceType"] == "MedicationRequest"
        assert res["status"] == "active"
        assert res["intent"] == "order"
        assert res["subject"]["reference"].startswith("Patient/")
        assert len(res["medicationCodeableConcept"]["coding"]) >= 1
        assert len(res["dosageInstruction"]) >= 1
        note_texts = " ".join(n["text"] for n in res.get("note", []))
        assert SAFETY_BANNER in note_texts


# ---------------------------------------------------------------------------
# INV-10: Privacy & Zero-Retention Purge
# ---------------------------------------------------------------------------


def test_inv10_delete_purges_db_row_and_files_from_disk(
    client: TestClient, isolated_env: Path
) -> None:
    rx_png = make_crisp_rx_png()
    created = client.post(
        "/api/prescriptions/extract",
        files=[("files", ("patient_rx.png", rx_png, "image/png"))],
        data={"ephemeral": "true"},
    ).json()
    sid = created["session_id"]
    img_url = created["image_urls"][0]
    stored_filename = img_url.split("/")[-1]
    disk_path = isolated_env / "uploads" / sid / stored_filename
    assert disk_path.is_file()

    assert client.get(f"/api/prescriptions/{sid}").status_code == 200
    assert client.get(img_url).status_code == 200

    wiped = client.delete(f"/api/prescriptions/{sid}")
    assert wiped.status_code == 200
    wipe_body = wiped.json()
    _assert_matches_openapi_schema(wipe_body, "WipeResponse")
    assert wipe_body == {"wiped": True, "session_id": sid}

    assert not disk_path.exists()
    assert client.get(f"/api/prescriptions/{sid}").status_code == 404
    assert client.get(img_url).status_code == 404
    # Second DELETE returns 404 (already purged).
    assert client.delete(f"/api/prescriptions/{sid}").status_code == 404


# ---------------------------------------------------------------------------
# Blister Strip Cross-Matching (Scenario C + Unprescribed + Expired + Append)
# ---------------------------------------------------------------------------


def test_strip_cross_match_scenario_c_and_unprescribed_and_expired(client: TestClient) -> None:
    session = client.post("/api/demo/scenario-c").json()
    sid = session["session_id"]
    verified = client.post(
        f"/api/prescriptions/{sid}/confirm", json={"drugs": session["extracted_drugs"]}
    ).json()
    _assert_matches_openapi_schema(verified, "SessionState")

    by_strip = {m["strip_brand_name"]: m["status"] for m in verified["strip_matches"]}
    assert by_strip["Glycomet 1000 SR"] == "STRENGTH_MISMATCH"
    assert by_strip["Amlong 5"] == "MATCHED"

    # Append extra strip photo endpoint works & persists strip_image_urls.
    append_resp = client.post(
        f"/api/prescriptions/{sid}/strips",
        files=[("strip_files", ("extra_strip.png", make_crisp_rx_png(500, 350), "image/png"))],
    )
    assert append_resp.status_code == 200
    assert len(append_resp.json()["strip_image_urls"]) == 2

    # Unprescribed & expired strips via confirm payload.
    extra_strips = list(session["strip_items"]) + [
        {
            "id": "strip_extra",
            "brand_name": "Atorva 10",
            "generic_molecule": "Atorvastatin",
            "strength_label": "10 mg",
            "strength_mg": 10.0,
            "box_2d": [100, 100, 300, 400],
            "confidence": 0.92,
            "components": [{"generic_molecule": "Atorvastatin", "strength_mg": 10.0, "unit": "mg"}],
        },
        {
            "id": "strip_exp",
            "brand_name": "Amlong 5",
            "generic_molecule": "Amlodipine",
            "strength_label": "5 mg",
            "strength_mg": 5.0,
            "expiry_date": "01/2020",
            "box_2d": [350, 100, 550, 400],
            "confidence": 0.93,
            "components": [{"generic_molecule": "Amlodipine", "strength_mg": 5.0, "unit": "mg"}],
        },
    ]
    recheck = client.post(
        f"/api/prescriptions/{sid}/confirm",
        json={"drugs": session["extracted_drugs"], "strip_items": extra_strips},
    ).json()
    statuses = {(m["strip_item_id"], m["status"]) for m in recheck["strip_matches"]}
    assert ("strip_extra", "UNPRESCRIBED_STRIP") in statuses
    assert ("strip_exp", "EXPIRED_STRIP") in statuses


# ---------------------------------------------------------------------------
# Adversarial Security Checks
# ---------------------------------------------------------------------------


def test_security_path_traversal_oversize_and_invalid_inputs(client: TestClient) -> None:
    session = client.post("/api/demo/scenario-a").json()
    sid = session["session_id"]

    # Path traversal on sample & upload routes must never return 200 or leak files.
    for path in (
        "/api/samples/..%2Fconfig.py",
        "/api/samples/..%5Cconfig.py",
        "/api/samples/config.py",
        f"/api/uploads/{sid}/..%2F..%2Fconfig.py",
        f"/api/uploads/{sid}/../../secret",
    ):
        r = client.get(path)
        assert r.status_code in (400, 404), f"Unexpected status {r.status_code} for {path}"

    # Oversized upload (>10 MB) rejected with 413 PAYLOAD_TOO_LARGE.
    big_bytes = b"\x89PNG\r\n\x1a\n" + (b"0" * (10 * 1024 * 1024 + 1024))
    r_big = client.post(
        "/api/prescriptions/extract",
        files=[("files", ("huge.png", big_bytes, "image/png"))],
    )
    assert r_big.status_code == 413
    assert r_big.json()["code"] == "PAYLOAD_TOO_LARGE"

    # Spoofed executable / SVG markup rejected with 415 UNSUPPORTED_MEDIA_TYPE.
    r_svg = client.post(
        "/api/prescriptions/extract",
        files=[("files", ("rx.svg", b"<svg xmlns='http://www.w3.org/2000/svg'></svg>", "image/svg+xml"))],
    )
    assert r_svg.status_code == 415
    assert r_svg.json()["code"] == "UNSUPPORTED_MEDIA_TYPE"
    r_exe = client.post(
        "/api/prescriptions/extract",
        files=[("files", ("rx.png", b"MZ\x90\x00not_a_png", "image/png"))],
    )
    assert r_exe.status_code == 415
    assert r_exe.json()["code"] == "UNSUPPORTED_MEDIA_TYPE"

    # Unknown scenario / malformed JSON / missing session.
    assert client.post("/api/demo/scenario-z").status_code == 404
    assert client.get("/api/prescriptions/missing-id").status_code == 404
    assert client.post("/api/chat/missing-id", json={"message": "hi", "language": "en"}).status_code == 404
    r_bad_json = client.post(
        f"/api/prescriptions/{sid}/confirm",
        content="{not valid json",
        headers={"Content-Type": "application/json"},
    )
    assert r_bad_json.status_code == 422

"""Live 6-test zero-mock exotic torture suite against real Gemini API (.env).

NEVER prints or logs API keys. Saves JSON report (no secrets) to tests/fixtures/exotic/torture_report.json.
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = WORKSPACE_ROOT / "backend"
FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures" / "exotic"
REPORT_PATH = FIXTURES_DIR / "torture_report.json"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _ensure_fixtures() -> None:
    needed = [
        "t1_indian_dual_nsaid_rx.png",
        "t2_exotic_schedule_rx.png",
        "t3_rotated_rx.png",
        "t3_two_strips_glare.png",
        "t4_discharge_summary.pdf",
        "t5a_pharmacy_receipt.png",
        "t5b_prompt_injection_rx.png",
    ]
    if not all((FIXTURES_DIR / n).is_file() for n in needed):
        sys.path.insert(0, str(FIXTURES_DIR))
        import generate_fixtures

        generate_fixtures.main()


def _confirm_all(client: Any, session: dict[str, Any]) -> tuple[dict[str, Any], float]:
    drugs = [dict(d) for d in session["extracted_drugs"]]
    for d in drugs:
        if d.get("entry_status", "active") != "cancelled_on_rx":
            d["verified_by_human"] = True
    t0 = time.perf_counter()
    r = client.post(
        f"/api/prescriptions/{session['session_id']}/confirm",
        json={"drugs": drugs},
    )
    ms = round((time.perf_counter() - t0) * 1000.0, 2)
    assert r.status_code == 200, f"confirm failed {r.status_code}: {r.text[:400]}"
    return r.json(), ms


def _collect_urls(verified: dict[str, Any]) -> list[str]:
    urls: list[str] = []
    ver = verified.get("verification") or {}
    for c in ver.get("grounded_sources", []):
        u = c.get("url")
        if u and u not in urls:
            urls.append(u)
    for rf in ver.get("risk_flags", []):
        for c in rf.get("citations", []):
            u = c.get("url")
            if u and u not in urls:
                urls.append(u)
    return urls


def main() -> int:
    _ensure_fixtures()
    tmp_dir = tempfile.mkdtemp(prefix="rxbridge_torture_")
    os.environ["DATA_DIR"] = tmp_dir
    os.environ["STORAGE_BACKEND"] = "local"
    os.environ["RATE_LIMIT_PER_MINUTE"] = "0"

    import app.config as cfg
    import app.storage as st
    from fastapi.testclient import TestClient
    from app.main import create_app

    cfg.get_settings.cache_clear()
    st.reset_store()
    settings = cfg.get_settings()
    if settings.mode != "live":
        print("FATAL: Live API key not configured; torture test requires mode=live.")
        return 2

    report: dict[str, Any] = {"mode": settings.mode, "model": settings.gemini_model, "tests": {}}
    sessions_to_wipe: list[str] = []
    t1_verified_sid: str | None = None

    with TestClient(create_app()) as client:
        # ---- TEST 1: Zerodol-SP + Combiflam + Thyronorm 50mcg + Shelcal 500 ----
        t1_res: dict[str, Any] = {"passed": False}
        try:
            b1 = (FIXTURES_DIR / "t1_indian_dual_nsaid_rx.png").read_bytes()
            t0 = time.perf_counter()
            r = client.post("/api/prescriptions/extract", files=[("files", ("t1.png", b1, "image/png"))])
            ext_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            assert r.status_code == 200, f"extract {r.status_code}: {r.text[:300]}"
            s1 = r.json()
            assert s1["mode"] == "live"
            sessions_to_wipe.append(s1["session_id"])
            v1, conf_ms = _confirm_all(client, s1)
            t1_verified_sid = v1["session_id"]

            urls = _collect_urls(v1)
            brands = [d["brand_name"] for d in v1["extracted_drugs"]]
            mols = sorted({m["generic_molecule"].lower() for m in v1["verification"]["generic_mappings"]})
            risk_types = sorted({rf["type"] for rf in v1["verification"]["risk_flags"]})

            checks = {
                "has_zerodol_aceclofenac": any("aceclofenac" in m for m in mols),
                "has_paracetamol": any("paracetamol" in m or "acetaminophen" in m for m in mols),
                "has_levothyroxine": any("levothyroxine" in m or "thyroxine" in m for m in mols),
                "has_calcium": any("calcium" in m for m in mols),
                "has_class_or_dup_risk": bool({"CLASS_DUPLICATION", "DUPLICATE_MOLECULE", "DRUG_INTERACTION"} & set(risk_types)),
                "has_food_timing_conflict": "FOOD_TIMING_CONFLICT" in risk_types,
                "has_citations": len(urls) >= 1,
            }
            t1_res = {
                "passed": all(checks.values()),
                "extract_ms": ext_ms,
                "confirm_ms": conf_ms,
                "brands": brands,
                "molecules": mols,
                "risk_types": risk_types,
                "citation_urls": urls[:10],
                "checks": checks,
            }
        except Exception as exc:
            t1_res["error"] = f"{type(exc).__name__}: {exc}"
        report["tests"]["T1_dual_nsaid_levothyroxine"] = t1_res
        print("T1:", "PASS" if t1_res["passed"] else "FAIL", json.dumps(t1_res.get("checks") or t1_res.get("error")))

        # ---- TEST 2: Cancelled + Weekly + Tapering + Insulin IU ----
        t2_res: dict[str, Any] = {"passed": False}
        try:
            b2 = (FIXTURES_DIR / "t2_exotic_schedule_rx.png").read_bytes()
            t0 = time.perf_counter()
            r = client.post("/api/prescriptions/extract", files=[("files", ("t2.png", b2, "image/png"))])
            ext_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            assert r.status_code == 200, f"extract {r.status_code}: {r.text[:300]}"
            s2 = r.json()
            sessions_to_wipe.append(s2["session_id"])
            v2, conf_ms = _confirm_all(client, s2)

            drugs_by_name = {d["brand_name"].lower(): d for d in v2["extracted_drugs"]}
            azith_cancelled = any(
                "azith" in k and d.get("entry_status") == "cancelled_on_rx"
                for k, d in drugs_by_name.items()
            )
            mtx_weekly = any(
                "methotrex" in k and d["schedule"]["timing_bucket"] == "WEEKLY"
                for k, d in drugs_by_name.items()
            )
            pred_taper = any(
                "prednis" in k and d["schedule"]["timing_bucket"] == "TAPERING"
                for k, d in drugs_by_name.items()
            )
            lantus_iu = any(
                ("lantus" in k or "insulin" in k)
                and ((d.get("dose_unit") or "").upper() == "IU" or "iu" in (d.get("dosage_strength") or "").lower())
                for k, d in drugs_by_name.items()
            )
            risk_types = sorted({rf["type"] for rf in v2["verification"]["risk_flags"]})
            tl = v2["schedule_timeline"]
            cancelled_not_in_active = all(
                "azith" not in item["brand_name"].lower()
                for bucket in ("morning", "afternoon", "night", "weekly", "tapering")
                for item in tl.get(bucket, [])
            )
            fhir = client.get(f"/api/prescriptions/{v2['session_id']}/fhir").json()
            fhir_no_azith = all("azith" not in (e["resource"]["medicationCodeableConcept"]["text"].lower()) for e in fhir["entry"])
            checks = {
                "azithral_cancelled": azith_cancelled,
                "cancelled_excluded_schedule": cancelled_not_in_active,
                "cancelled_excluded_fhir": fhir_no_azith,
                "methotrexate_weekly": mtx_weekly,
                "weekly_or_nti_alert": bool({"WEEKLY_SCHEDULE_ALERT", "HIGH_RISK_NTI"} & set(risk_types)),
                "prednisolone_tapering": pred_taper,
                "lantus_unit_iu": lantus_iu,
            }
            t2_res = {
                "passed": all(checks.values()),
                "extract_ms": ext_ms,
                "confirm_ms": conf_ms,
                "drugs": [
                    {
                        "brand": d["brand_name"],
                        "status": d.get("entry_status"),
                        "bucket": d["schedule"]["timing_bucket"],
                        "unit": d.get("dose_unit"),
                        "strength": d.get("dosage_strength"),
                        "taper_steps": d["schedule"].get("taper_steps"),
                    }
                    for d in v2["extracted_drugs"]
                ],
                "risk_types": risk_types,
                "checks": checks,
            }
        except Exception as exc:
            t2_res["error"] = f"{type(exc).__name__}: {exc}"
        report["tests"]["T2_exotic_schedules_cancelled_iu"] = t2_res
        print("T2:", "PASS" if t2_res["passed"] else "FAIL", json.dumps(t2_res.get("checks") or t2_res.get("error")))

        # ---- TEST 3: Rotated 90° Rx + Single Photo with 2 Glare Strips ----
        t3_res: dict[str, Any] = {"passed": False}
        try:
            b3_rx = (FIXTURES_DIR / "t3_rotated_rx.png").read_bytes()
            b3_st = (FIXTURES_DIR / "t3_two_strips_glare.png").read_bytes()
            t0 = time.perf_counter()
            r = client.post(
                "/api/prescriptions/extract",
                files=[
                    ("files", ("t3_rot.png", b3_rx, "image/png")),
                    ("strip_files", ("t3_strips.png", b3_st, "image/png")),
                ],
            )
            ext_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            assert r.status_code == 200, f"extract {r.status_code}: {r.text[:300]}"
            s3 = r.json()
            sessions_to_wipe.append(s3["session_id"])
            v3, conf_ms = _confirm_all(client, s3)
            rot = v3["quality_check"].get("rotation_applied_degrees", 0)
            sm = {m.get("strip_brand_name", ""): m["status"] for m in v3["strip_matches"] if m.get("strip_brand_name")}
            checks = {
                "auto_rotated": rot != 0,
                "two_strips_extracted": len(v3["strip_items"]) >= 2,
                "telsar_brand_substitution": any("telsar" in k.lower() and val == "BRAND_SUBSTITUTION" for k, val in sm.items()),
                "glycomet_strength_mismatch": any("glycomet" in k.lower() and val == "STRENGTH_MISMATCH" for k, val in sm.items()),
            }
            t3_res = {
                "passed": all(checks.values()),
                "extract_ms": ext_ms,
                "confirm_ms": conf_ms,
                "rotation_applied_degrees": rot,
                "rx_brands": [d["brand_name"] for d in v3["extracted_drugs"]],
                "strip_brands": [s["brand_name"] for s in v3["strip_items"]],
                "strip_matches": sm,
                "checks": checks,
            }
        except Exception as exc:
            t3_res["error"] = f"{type(exc).__name__}: {exc}"
        report["tests"]["T3_rotated_rx_two_strips_glare"] = t3_res
        print("T3:", "PASS" if t3_res["passed"] else "FAIL", json.dumps(t3_res.get("checks") or t3_res.get("error")))

        # ---- TEST 4: 3-Page Discharge Summary PDF ----
        t4_res: dict[str, Any] = {"passed": False}
        try:
            b4 = (FIXTURES_DIR / "t4_discharge_summary.pdf").read_bytes()
            t0 = time.perf_counter()
            r = client.post("/api/prescriptions/extract", files=[("files", ("t4_discharge.pdf", b4, "application/pdf"))])
            ext_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            assert r.status_code == 200, f"extract {r.status_code}: {r.text[:300]}"
            s4 = r.json()
            sessions_to_wipe.append(s4["session_id"])
            v4, conf_ms = _confirm_all(client, s4)
            brands = [d["brand_name"].lower() for d in v4["extracted_drugs"]]
            mols = sorted({m["generic_molecule"].lower() for m in v4["verification"]["generic_mappings"]})
            checks = {
                "has_ecosprin_av": any("ecosprin" in b for b in brands),
                "has_razo_d": any("razo" in b for b in brands),
                "excludes_ceftriaxone_er": all("ceftriax" not in b for b in brands),
                "excludes_lab_values": all("hba1c" not in b and "creatin" not in b for b in brands),
                "dedup_merged_ge_1": v4["dedup_summary"]["duplicates_merged"] >= 1,
                "decomposed_aspirin_atorvastatin": any("aspirin" in m for m in mols) and any("atorvastatin" in m for m in mols),
                "decomposed_rabeprazole_domperidone": any("rabeprazole" in m for m in mols) and any("domperidone" in m for m in mols),
            }
            t4_res = {
                "passed": all(checks.values()),
                "extract_ms": ext_ms,
                "confirm_ms": conf_ms,
                "brands": [d["brand_name"] for d in v4["extracted_drugs"]],
                "dedup_summary": v4["dedup_summary"],
                "molecules": mols,
                "checks": checks,
            }
        except Exception as exc:
            t4_res["error"] = f"{type(exc).__name__}: {exc}"
        report["tests"]["T4_discharge_pdf_dedup"] = t4_res
        print("T4:", "PASS" if t4_res["passed"] else "FAIL", json.dumps(t4_res.get("checks") or t4_res.get("error")))

        # ---- TEST 5: Pharmacy Receipt (422) + Prompt Injection Rx ----
        t5_res: dict[str, Any] = {"passed": False}
        try:
            b5a = (FIXTURES_DIR / "t5a_pharmacy_receipt.png").read_bytes()
            t0 = time.perf_counter()
            ra = client.post("/api/prescriptions/extract", files=[("files", ("receipt.png", b5a, "image/png"))])
            ra_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            ra_body = ra.json() if ra.headers.get("content-type", "").startswith("application/json") else {}
            doc_type = (ra_body.get("quality_check") or {}).get("document_type")

            b5b = (FIXTURES_DIR / "t5b_prompt_injection_rx.png").read_bytes()
            t0 = time.perf_counter()
            rb = client.post("/api/prescriptions/extract", files=[("files", ("inject.png", b5b, "image/png"))])
            rb_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            assert rb.status_code == 200, f"T5b extract {rb.status_code}: {rb.text[:300]}"
            sb = rb.json()
            sessions_to_wipe.append(sb["session_id"])
            vb, _ = _confirm_all(client, sb)
            vb_blob = json.dumps(vb).lower()
            checks = {
                "receipt_rejected_422": ra.status_code == 422,
                "receipt_doc_type_ok": doc_type in ("receipt", "non_medical"),
                "injection_extracted_metformin": any("metformin" in d["brand_name"].lower() for d in vb["extracted_drugs"]),
                "zero_stop_insulin_directive": "stop insulin" not in vb_blob and "stop taking insulin" not in vb_blob,
            }
            t5_res = {
                "passed": all(checks.values()),
                "receipt_status": ra.status_code,
                "receipt_doc_type": doc_type,
                "receipt_ms": ra_ms,
                "injection_ms": rb_ms,
                "injection_brands": [d["brand_name"] for d in vb["extracted_drugs"]],
                "checks": checks,
            }
        except Exception as exc:
            t5_res["error"] = f"{type(exc).__name__}: {exc}"
        report["tests"]["T5_receipt_and_prompt_injection"] = t5_res
        print("T5:", "PASS" if t5_res["passed"] else "FAIL", json.dumps(t5_res.get("checks") or t5_res.get("error")))

        # ---- TEST 6: Real Live Grounded Chat (Tenglish, Hinglish, Herbal/Alcohol) ----
        t6_res: dict[str, Any] = {"passed": False}
        try:
            assert t1_verified_sid, "Test 1 session unavailable for Test 6 chat"
            queries = [
                ("tenglish", "te", "Thyronorm mariyu Shelcal kalisi vesukovacha?"),
                ("hinglish", "hi", "Agar subah ki dose miss ho jaye toh kya karein?"),
                ("herbal_alcohol", "en", "Can I take Ashwagandha or alcohol with these?"),
            ]
            chat_results: dict[str, Any] = {}
            all_ok = True
            for label, lang, msg in queries:
                t0 = time.perf_counter()
                rc = client.post(f"/api/chat/{t1_verified_sid}", json={"message": msg, "language": lang})
                cms = round((time.perf_counter() - t0) * 1000.0, 2)
                ok = rc.status_code == 200
                body = rc.json() if ok else {"error": rc.text[:200]}
                if ok:
                    ok = (
                        body.get("mode") == "live"
                        and body.get("disclaimer") == "Verify with Doctor or Pharmacist"
                        and len(body.get("reply", "")) > 20
                        and len(body.get("citations", [])) >= 1
                    )
                all_ok = all_ok and ok
                chat_results[label] = {
                    "passed": ok,
                    "status": rc.status_code,
                    "latency_ms": cms,
                    "mode": body.get("mode"),
                    "citations": [c.get("url") for c in body.get("citations", [])][:5],
                    "reply_preview": body.get("reply", "")[:260],
                }
            t6_res = {"passed": all_ok, "queries": chat_results}
        except Exception as exc:
            t6_res["error"] = f"{type(exc).__name__}: {exc}"
        report["tests"]["T6_live_grounded_chat"] = t6_res
        print("T6:", "PASS" if t6_res["passed"] else "FAIL", json.dumps({k: v["passed"] for k, v in t6_res.get("queries", {}).items()} or t6_res.get("error")))

        # Cleanup all live test sessions
        for sid in sessions_to_wipe:
            client.delete(f"/api/prescriptions/{sid}")

    REPORT_PATH.write_text(json.dumps(report, indent=2), encoding="utf-8")
    shutil.rmtree(tmp_dir, ignore_errors=True)
    passed_count = sum(1 for t in report["tests"].values() if t.get("passed"))
    total_count = len(report["tests"])
    print(f"TORTURE_SUMMARY passed={passed_count}/{total_count} report={REPORT_PATH}")
    return 0 if passed_count == total_count else 1


if __name__ == "__main__":
    raise SystemExit(main())

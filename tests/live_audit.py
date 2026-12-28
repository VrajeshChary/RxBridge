"""Live production audit runner for RxBridge AI on Cloud Run.

Runs end-to-end checks against the live service without printing any secrets,
records exact HTTP codes, latencies, invariant checks, grounding citations,
WebSocket voice events, and always wipes created test sessions via DELETE.
"""

from __future__ import annotations

import asyncio
import io
import json
import time
from pathlib import Path
from typing import Any

import httpx
import websockets
from PIL import Image

BASE_URL = "https://rxbridge-ai-897211380135.asia-south1.run.app"
WS_BASE = "wss://rxbridge-ai-897211380135.asia-south1.run.app"
FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
TIMEOUT = httpx.Timeout(90.0, connect=20.0)


def _ms(start: float) -> int:
    return round((time.perf_counter() - start) * 1000)


def _validate_box2d(box: Any) -> tuple[bool, str]:
    if not isinstance(box, list) or len(box) != 4:
        return False, f"not length-4 list: {box!r}"
    if not all(isinstance(v, (int, float)) for v in box):
        return False, f"non-numeric entries: {box!r}"
    ymin, xmin, ymax, xmax = box
    if not (0 <= ymin < ymax <= 1000 and 0 <= xmin < xmax <= 1000):
        return False, f"out of 0..1000 or inverted: {box!r}"
    return True, "ok"


async def _probe_ws(session_id: str, lang: str, send_text: bool = False) -> dict[str, Any]:
    url = f"{WS_BASE}/ws/voice/{session_id}?lang={lang}"
    result: dict[str, Any] = {
        "lang": lang,
        "connected": False,
        "connect_ms": None,
        "events": [],
        "audio_bytes_received": 0,
        "error": None,
        "close_code": None,
    }
    t0 = time.perf_counter()
    try:
        async with websockets.connect(url, open_timeout=20, close_timeout=10) as ws:
            result["connected"] = True
            result["connect_ms"] = _ms(t0)

            # Read initial event(s)
            for _ in range(3):
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=8.0)
                except asyncio.TimeoutError:
                    break
                if isinstance(msg, bytes):
                    result["audio_bytes_received"] += len(msg)
                    continue
                try:
                    parsed = json.loads(msg)
                except json.JSONDecodeError:
                    parsed = {"raw": msg[:200]}
                result["events"].append({"t_ms": _ms(t0), "payload": parsed})
                if parsed.get("type") in ("fallback_required", "error", "ready"):
                    break

            # If ready and requested, send a short text_turn and capture initial response
            if send_text and any(e["payload"].get("type") == "ready" for e in result["events"]):
                await ws.send(json.dumps({
                    "type": "text_turn",
                    "text": "Can I take Dolo 650 and Calpol 500 together?",
                    "language": lang,
                }))
                t_turn = time.perf_counter()
                deadline = t_turn + 15.0
                while time.perf_counter() < deadline:
                    try:
                        msg = await asyncio.wait_for(ws.recv(), timeout=4.0)
                    except asyncio.TimeoutError:
                        break
                    except websockets.ConnectionClosed:
                        break
                    if isinstance(msg, bytes):
                        result["audio_bytes_received"] += len(msg)
                        continue
                    try:
                        parsed = json.loads(msg)
                    except json.JSONDecodeError:
                        parsed = {"raw": msg[:200]}
                    result["events"].append({"t_ms": _ms(t0), "payload": parsed})
                    if parsed.get("type") in ("turn_complete", "fallback_required", "error"):
                        break

            await ws.close(code=1000)
            result["close_code"] = ws.close_code
    except websockets.ConnectionClosed as exc:
        result["close_code"] = exc.code
        result["error"] = f"ConnectionClosed(code={exc.code}, reason={exc.reason!r})"
    except Exception as exc:  # noqa: BLE001
        result["error"] = f"{type(exc).__name__}: {exc}"
    return result


def main() -> None:
    report: dict[str, Any] = {"base_url": BASE_URL}
    created_sessions: list[str] = []

    with httpx.Client(base_url=BASE_URL, timeout=TIMEOUT) as client:
        try:
            # 1. Health & favicon endpoints
            health = {}
            for path in ("/healthz", "/health", "/favicon.ico"):
                t0 = time.perf_counter()
                r = client.get(path)
                health[path] = {
                    "status": r.status_code,
                    "latency_ms": _ms(t0),
                    "content_type": r.headers.get("content-type"),
                    "body": r.json() if "json" in (r.headers.get("content-type") or "") else r.text[:160],
                }
            report["health"] = health

            # 2. Demo scenarios list
            t0 = time.perf_counter()
            r_sc = client.get("/api/demo/scenarios")
            report["demo_scenarios"] = {
                "status": r_sc.status_code,
                "latency_ms": _ms(t0),
                "ids": [s["id"] for s in r_sc.json().get("scenarios", [])] if r_sc.status_code == 200 else r_sc.text[:200],
            }

            # 3. Extract handwritten portrait Rx (900x1200) + blister strip
            rx_bytes = (FIXTURES_DIR / "sample_handwritten_rx.png").read_bytes()
            strip_bytes = (FIXTURES_DIR / "sample_blister_strip.png").read_bytes()
            t0 = time.perf_counter()
            r_ext = client.post(
                "/api/prescriptions/extract",
                files=[
                    ("files", ("sample_handwritten_rx.png", rx_bytes, "image/png")),
                    ("strip_files", ("sample_blister_strip.png", strip_bytes, "image/png")),
                ],
                data={"ephemeral": "true"},
            )
            ext_ms = _ms(t0)
            ext_info: dict[str, Any] = {"status": r_ext.status_code, "latency_ms": ext_ms}
            sid_main: str | None = None
            ext_body: dict[str, Any] = {}
            if r_ext.status_code == 200:
                ext_body = r_ext.json()
                sid_main = ext_body.get("session_id")
                if sid_main:
                    created_sessions.append(sid_main)
                drugs_summary = []
                for d in ext_body.get("extracted_drugs", []):
                    ok, reason = _validate_box2d(d.get("box_2d"))
                    drugs_summary.append({
                        "id": d.get("id"),
                        "brand_name": d.get("brand_name"),
                        "dosage_strength": d.get("dosage_strength"),
                        "frequency_raw": d.get("frequency_raw"),
                        "frequency_normalized": d.get("frequency_normalized"),
                        "schedule": d.get("schedule"),
                        "box_2d": d.get("box_2d"),
                        "box_valid": ok,
                        "box_note": reason,
                        "confidence": d.get("confidence"),
                        "needs_review": d.get("needs_review"),
                        "verified_by_human": d.get("verified_by_human"),
                        "component_molecules": d.get("component_molecules"),
                    })
                strips_summary = []
                for s in ext_body.get("strip_items", []):
                    ok, reason = _validate_box2d(s.get("box_2d"))
                    strips_summary.append({
                        "id": s.get("id"),
                        "brand_name": s.get("brand_name"),
                        "generic_molecule": s.get("generic_molecule"),
                        "strength_label": s.get("strength_label"),
                        "strength_mg": s.get("strength_mg"),
                        "expiry_date": s.get("expiry_date"),
                        "batch_number": s.get("batch_number"),
                        "box_2d": s.get("box_2d"),
                        "box_valid": ok,
                        "box_note": reason,
                        "confidence": s.get("confidence"),
                    })
                ext_info.update({
                    "session_id": sid_main,
                    "mode": ext_body.get("mode"),
                    "status_state": ext_body.get("status"),
                    "quality_check": ext_body.get("quality_check"),
                    "dedup_summary": ext_body.get("dedup_summary"),
                    "unconfirmed_item_ids": ext_body.get("unconfirmed_item_ids"),
                    "extracted_drugs": drugs_summary,
                    "strip_items": strips_summary,
                    "image_urls": ext_body.get("image_urls"),
                    "strip_image_urls": ext_body.get("strip_image_urls"),
                    "pipeline_telemetry": ext_body.get("pipeline_telemetry"),
                })
            else:
                ext_info["body"] = r_ext.text[:500]
            report["extract_handwritten_plus_strip"] = ext_info

            # 4. Extract wide landscape non-square Rx (1200x700)
            land_bytes = (FIXTURES_DIR / "sample_non_square_rx.png").read_bytes()
            t0 = time.perf_counter()
            r_land = client.post(
                "/api/prescriptions/extract",
                files=[("files", ("sample_non_square_rx.png", land_bytes, "image/png"))],
                data={"ephemeral": "true"},
            )
            land_info: dict[str, Any] = {"status": r_land.status_code, "latency_ms": _ms(t0)}
            if r_land.status_code == 200:
                lb = r_land.json()
                if lb.get("session_id"):
                    created_sessions.append(lb["session_id"])
                land_info.update({
                    "session_id": lb.get("session_id"),
                    "mode": lb.get("mode"),
                    "quality_check": lb.get("quality_check"),
                    "extracted_drugs": [
                        {
                            "brand_name": d.get("brand_name"),
                            "dosage_strength": d.get("dosage_strength"),
                            "frequency_normalized": d.get("frequency_normalized"),
                            "box_2d": d.get("box_2d"),
                            "box_valid": _validate_box2d(d.get("box_2d"))[0],
                            "confidence": d.get("confidence"),
                        }
                        for d in lb.get("extracted_drugs", [])
                    ],
                })
            else:
                land_info["body"] = r_land.text[:500]
            report["extract_non_square_landscape"] = land_info

            # 5. Live INV-04 negative test (tiny blank PNG)
            buf = io.BytesIO()
            Image.new("RGB", (80, 80), color=(255, 255, 255)).save(buf, format="PNG")
            t0 = time.perf_counter()
            r_bad = client.post(
                "/api/prescriptions/extract",
                files=[("files", ("blank_tiny.png", buf.getvalue(), "image/png"))],
                data={"ephemeral": "true"},
            )
            report["inv04_blank_reject"] = {
                "status": r_bad.status_code,
                "latency_ms": _ms(t0),
                "body": r_bad.json() if "json" in (r_bad.headers.get("content-type") or "") else r_bad.text[:300],
            }

            # 6. Confirm flow + INV-01 409 gate + FHIR + Chat + WS
            if sid_main:
                # 6a. First test raw unconfirmed confirm if any items need review
                raw_drugs = ext_body.get("extracted_drugs", [])
                t0 = time.perf_counter()
                r_conf_raw = client.post(
                    f"/api/prescriptions/{sid_main}/confirm",
                    json={"drugs": raw_drugs, "language": "en"},
                )
                report["confirm_raw_attempt"] = {
                    "status": r_conf_raw.status_code,
                    "latency_ms": _ms(t0),
                    "body_summary": (
                        r_conf_raw.json()
                        if r_conf_raw.status_code != 200
                        else {
                            "status": r_conf_raw.json().get("status"),
                            "verification_engine_mode": (r_conf_raw.json().get("verification") or {}).get("engine_mode"),
                        }
                    ),
                }

                confirmed_body = r_conf_raw.json() if r_conf_raw.status_code == 200 else None
                if r_conf_raw.status_code == 409:
                    # Mark all items verified_by_human=True and retry confirm
                    acked_drugs = [{**d, "verified_by_human": True} for d in raw_drugs]
                    t0 = time.perf_counter()
                    r_conf = client.post(
                        f"/api/prescriptions/{sid_main}/confirm",
                        json={"drugs": acked_drugs, "language": "en"},
                    )
                    report["confirm_after_hitl_ack"] = {
                        "status": r_conf.status_code,
                        "latency_ms": _ms(t0),
                    }
                    if r_conf.status_code == 200:
                        confirmed_body = r_conf.json()
                    else:
                        report["confirm_after_hitl_ack"]["body"] = r_conf.text[:500]

                if confirmed_body:
                    ver = confirmed_body.get("verification") or {}
                    report["verification_summary"] = {
                        "engine_mode": ver.get("engine_mode"),
                        "safety_banner": ver.get("safety_banner"),
                        "has_search_rendered_content": bool(ver.get("search_rendered_content")),
                        "molecule_loads": ver.get("molecule_loads"),
                        "generic_mapping_sources": list({m.get("source") for m in ver.get("generic_mappings", [])}),
                        "risk_flags": [
                            {
                                "id": rf.get("id"),
                                "severity": rf.get("severity"),
                                "type": rf.get("type"),
                                "title": rf.get("title"),
                                "daily_load_mg": rf.get("daily_load_mg"),
                                "max_safe_daily_mg": rf.get("max_safe_daily_mg"),
                                "citation_sources": [c.get("source") for c in rf.get("citations", [])],
                                "citation_titles": [c.get("title") for c in rf.get("citations", [])],
                                "citation_urls": [c.get("url") for c in rf.get("citations", [])],
                                "has_search_rendered_content": bool(rf.get("search_rendered_content")),
                            }
                            for rf in ver.get("risk_flags", [])
                        ],
                        "grounded_sources": ver.get("grounded_sources"),
                        "strip_matches": confirmed_body.get("strip_matches"),
                        "schedule_timeline_counts": {
                            k: len(v) for k, v in (confirmed_body.get("schedule_timeline") or {}).items()
                        },
                        "pipeline_telemetry": confirmed_body.get("pipeline_telemetry"),
                        "grounded_sources_count": len(ver.get("grounded_sources") or []),
                    }

                # 6b. FHIR R4 Bundle
                t0 = time.perf_counter()
                r_fhir = client.get(f"/api/prescriptions/{sid_main}/fhir")
                fhir_info: dict[str, Any] = {
                    "status": r_fhir.status_code,
                    "latency_ms": _ms(t0),
                    "content_type": r_fhir.headers.get("content-type"),
                }
                if r_fhir.status_code == 200:
                    fb = r_fhir.json()
                    entries = fb.get("entry", [])
                    fhir_info.update({
                        "resourceType": fb.get("resourceType"),
                        "type": fb.get("type"),
                        "entry_count": len(entries),
                        "all_medication_requests": all(
                            e.get("resource", {}).get("resourceType") == "MedicationRequest"
                            for e in entries
                        ),
                        "sample_coding_counts": [
                            len(e.get("resource", {}).get("medicationCodeableConcept", {}).get("coding", []))
                            for e in entries
                        ],
                    })
                else:
                    fhir_info["body"] = r_fhir.text[:300]
                report["fhir"] = fhir_info

                # 6c. Multilingual chat checks (en, te, hi, ta, Tenglish, Hinglish)
                chat_cases = [
                    ("en", "Can I take Dolo 650 and Calpol 500 together?"),
                    ("te", "Dolo 650 mariyu Calpol 500 rendu kalisi vesukovacha?"),
                    ("te_tenglish", "Dolo and Calpol kalisi vesukovacha? Pan-D eppudu vesukovali?"),
                    ("hi", "Kya main Dolo 650 aur Calpol 500 saath mein le sakta hoon?"),
                    ("hi_hinglish", "Dolo aur Combiflam ek saath lene se koi risk hai kya?"),
                    ("ta", "Dolo 650 matrum Calpol 500 serthu edukkalama?"),
                ]
                chat_results = []
                for label, msg in chat_cases:
                    lang = label.split("_")[0]
                    t0 = time.perf_counter()
                    r_ch = client.post(
                        f"/api/chat/{sid_main}",
                        json={"message": msg, "language": lang},
                    )
                    entry: dict[str, Any] = {
                        "case": label,
                        "lang": lang,
                        "status": r_ch.status_code,
                        "latency_ms": _ms(t0),
                    }
                    if r_ch.status_code == 200:
                        cb = r_ch.json()
                        entry.update({
                            "mode": cb.get("mode"),
                            "tts_hint_lang": cb.get("tts_hint_lang"),
                            "disclaimer": cb.get("disclaimer"),
                            "cited_risk_ids": cb.get("cited_risk_ids"),
                            "cited_drug_ids": cb.get("cited_drug_ids"),
                            "citations_count": len(cb.get("citations", [])),
                            "has_markdown_asterisks": "**" in (cb.get("reply") or ""),
                            "reply_preview": (cb.get("reply") or "")[:240],
                            "mentions_paracetamol": "paracetamol" in (cb.get("reply") or "").lower()
                            or "పారాసెటమాల్" in (cb.get("reply") or "")
                            or "पैरासिटामोल" in (cb.get("reply") or "")
                            or "பாராசிட்டமால்" in (cb.get("reply") or ""),
                        })
                    else:
                        entry["body"] = r_ch.text[:300]
                    chat_results.append(entry)
                report["chat"] = chat_results

                # 6d. WebSocket voice checks (te + ta with text turns; en/hi handshakes)
                ws_results = []
                for lang, send_turn in [("te", True), ("ta", True), ("en", False), ("hi", False)]:
                    ws_results.append(asyncio.run(_probe_ws(sid_main, lang, send_text=send_turn)))
                report["websocket_voice"] = ws_results

            # 7. Also test Scenario B INV-01 409 gate live
            t0 = time.perf_counter()
            r_sb = client.post("/api/demo/scenario-b?ephemeral=true")
            if r_sb.status_code == 200:
                sb = r_sb.json()
                sb_id = sb["session_id"]
                created_sessions.append(sb_id)
                r_sb_409 = client.post(
                    f"/api/prescriptions/{sb_id}/confirm",
                    json={"drugs": sb["extracted_drugs"], "language": "en"},
                )
                report["scenario_b_inv01_gate"] = {
                    "create_status": r_sb.status_code,
                    "confirm_unconfirmed_status": r_sb_409.status_code,
                    "latency_ms": _ms(t0),
                    "body": r_sb_409.json() if "json" in (r_sb_409.headers.get("content-type") or "") else r_sb_409.text[:300],
                }

        finally:
            # 8. Cleanup ALL created sessions via DELETE + verify GET -> 404
            cleanup = []
            for sid in created_sessions:
                t0 = time.perf_counter()
                r_del = client.delete(f"/api/prescriptions/{sid}")
                r_get = client.get(f"/api/prescriptions/{sid}")
                cleanup.append({
                    "session_id": sid,
                    "delete_status": r_del.status_code,
                    "delete_body": r_del.json() if "json" in (r_del.headers.get("content-type") or "") else r_del.text[:200],
                    "post_delete_get_status": r_get.status_code,
                    "latency_ms": _ms(t0),
                })
            report["cleanup"] = cleanup

    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

"""Phase 4 Step 4 final live production verification runner for rxbridge-ai-00003-krw.

Verifies:
1. /health (live + gcp/firestore) + /healthz (GFE note) + security headers.
2. Real multimodal upload -> Firestore session read -> GCS uploaded bytes read -> confirm -> FHIR R4.
3. Abuse/guardrail probes: spoofed .exe (415), >10MB payload (413), HITL forgery bypass (409).
4. Concurrency mini-test: 3 parallel /health + 3 parallel /api/demo/scenario-a.
5. Hard wipe verification (INV-10): DELETE -> GET session 404 AND GET upload asset 404.
6. Live wss:// voice handshake probe (?lang=en) -> ready + clean 1000 close.
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import json
import time
from pathlib import Path
from typing import Any

import httpx
import websockets

BASE_URL = "https://rxbridge-ai-897211380135.asia-south1.run.app"
WS_BASE = "wss://rxbridge-ai-897211380135.asia-south1.run.app"
FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
TIMEOUT = httpx.Timeout(90.0, connect=20.0)

SECURITY_HEADERS = [
    "x-content-type-options",
    "x-frame-options",
    "referrer-policy",
    "permissions-policy",
    "content-security-policy",
]


def _ms(start: float) -> int:
    return round((time.perf_counter() - start) * 1000)


async def _ws_probe_en(session_id: str) -> dict[str, Any]:
    url = f"{WS_BASE}/ws/voice/{session_id}?lang=en"
    t0 = time.perf_counter()
    res: dict[str, Any] = {
        "url": url,
        "connected": False,
        "connect_ms": None,
        "first_event": None,
        "close_code": None,
        "error": None,
    }
    try:
        async with websockets.connect(url, open_timeout=20, close_timeout=10) as ws:
            res["connected"] = True
            res["connect_ms"] = _ms(t0)
            msg = await asyncio.wait_for(ws.recv(), timeout=10.0)
            if isinstance(msg, str):
                res["first_event"] = {"t_ms": _ms(t0), "payload": json.loads(msg)}
            else:
                res["first_event"] = {"t_ms": _ms(t0), "binary_len": len(msg)}
            await ws.close(code=1000)
            res["close_code"] = ws.close_code
    except websockets.ConnectionClosed as exc:
        res["close_code"] = exc.code
        res["error"] = f"ConnectionClosed(code={exc.code}, reason={exc.reason!r})"
    except Exception as exc:  # noqa: BLE001
        res["error"] = f"{type(exc).__name__}: {exc}"
    return res


def main() -> None:
    report: dict[str, Any] = {"base_url": BASE_URL}
    created_sessions: list[str] = []

    with httpx.Client(base_url=BASE_URL, timeout=TIMEOUT) as client:
        try:
            # 1. Health, /healthz GFE note, and security headers
            t0 = time.perf_counter()
            r_h = client.get("/health")
            h_headers = {h: r_h.headers.get(h) for h in SECURITY_HEADERS}
            t1 = time.perf_counter()
            r_hz = client.get("/healthz")
            report["check_1_health_and_headers"] = {
                "/health": {
                    "status": r_h.status_code,
                    "latency_ms": _ms(t0),
                    "body": r_h.json() if "json" in (r_h.headers.get("content-type") or "") else r_h.text[:200],
                    "security_headers": h_headers,
                },
                "/healthz_external_gfe": {
                    "status": r_hz.status_code,
                    "latency_ms": _ms(t1),
                    "content_type": r_hz.headers.get("content-type"),
                },
            }

            # 2. Real multimodal upload + Firestore + GCS persistence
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
            c2: dict[str, Any] = {"extract_status": r_ext.status_code, "extract_latency_ms": ext_ms}
            sid_main: str | None = None
            upload_urls: list[str] = []

            if r_ext.status_code == 200:
                eb = r_ext.json()
                sid_main = eb["session_id"]
                created_sessions.append(sid_main)
                upload_urls = list(eb.get("image_urls") or []) + list(eb.get("strip_image_urls") or [])
                drugs = eb.get("extracted_drugs") or []
                strips = eb.get("strip_items") or []
                boxes_ok = all(
                    isinstance(it.get("box_2d"), list)
                    and len(it["box_2d"]) == 4
                    and 0 <= it["box_2d"][0] < it["box_2d"][2] <= 1000
                    and 0 <= it["box_2d"][1] < it["box_2d"][3] <= 1000
                    for it in [*drugs, *strips]
                )
                c2.update({
                    "session_id": sid_main,
                    "mode": eb.get("mode"),
                    "extracted_drugs_count": len(drugs),
                    "strip_items_count": len(strips),
                    "boxes_valid": boxes_ok,
                    "pipeline_timings_ms": eb.get("pipeline_timings_ms"),
                    "pipeline_telemetry": eb.get("pipeline_telemetry"),
                    "image_urls": eb.get("image_urls"),
                    "strip_image_urls": eb.get("strip_image_urls"),
                })

                # 2b. Firestore persistence read-back
                t0 = time.perf_counter()
                r_get = client.get(f"/api/prescriptions/{sid_main}")
                c2["firestore_get"] = {
                    "status": r_get.status_code,
                    "latency_ms": _ms(t0),
                    "session_id_matches": r_get.json().get("session_id") == sid_main if r_get.status_code == 200 else False,
                }

                # 2c. GCS uploaded asset read-back
                gcs_checks = []
                for u in upload_urls:
                    t0 = time.perf_counter()
                    r_u = client.get(u)
                    gcs_checks.append({
                        "url": u,
                        "status": r_u.status_code,
                        "latency_ms": _ms(t0),
                        "content_type": r_u.headers.get("content-type"),
                        "byte_len": len(r_u.content),
                    })
                c2["gcs_asset_reads"] = gcs_checks

                # 2d. Confirm (human-ack all drugs)
                acked = [{**d, "verified_by_human": True} for d in drugs]
                t0 = time.perf_counter()
                r_conf = client.post(
                    f"/api/prescriptions/{sid_main}/confirm",
                    json={"drugs": acked, "language": "en"},
                )
                conf_info: dict[str, Any] = {"status": r_conf.status_code, "latency_ms": _ms(t0)}
                if r_conf.status_code == 200:
                    cb = r_conf.json()
                    ver = cb.get("verification") or {}
                    conf_info.update({
                        "engine_mode": ver.get("engine_mode"),
                        "grounded_sources_count": len(ver.get("grounded_sources") or []),
                        "grounded_source_types": sorted({s.get("source") for s in (ver.get("grounded_sources") or [])}),
                        "risk_flags_count": len(ver.get("risk_flags") or []),
                        "risk_flag_citation_sources": [
                            [c.get("source") for c in (rf.get("citations") or [])]
                            for rf in (ver.get("risk_flags") or [])
                        ],
                        "pipeline_timings_ms": cb.get("pipeline_timings_ms"),
                        "pipeline_telemetry": cb.get("pipeline_telemetry"),
                    })
                else:
                    conf_info["body"] = r_conf.text[:400]
                c2["confirm"] = conf_info

                # 2e. FHIR R4 Bundle export
                t0 = time.perf_counter()
                r_fhir = client.get(f"/api/prescriptions/{sid_main}/fhir")
                c2["fhir"] = {
                    "status": r_fhir.status_code,
                    "latency_ms": _ms(t0),
                    "content_type": r_fhir.headers.get("content-type"),
                    "resourceType": r_fhir.json().get("resourceType") if r_fhir.status_code == 200 else None,
                    "entry_count": len(r_fhir.json().get("entry") or []) if r_fhir.status_code == 200 else 0,
                }
            else:
                c2["error_body"] = r_ext.text[:500]
            report["check_2_multimodal_firestore_gcs"] = c2

            # 3. Abuse & guardrail probes
            # 3a. Spoofed .exe renamed .jpg -> 415
            spoof_exe = b"MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff\x00\x00" + b"\x00" * 512
            t0 = time.perf_counter()
            r_415 = client.post(
                "/api/prescriptions/extract",
                files=[("files", ("fake.jpg", spoof_exe, "image/jpeg"))],
            )
            # 3b. Oversized >10MB PNG payload -> 413
            big_payload = b"\x89PNG\r\n\x1a\n" + (b"\x00" * (10 * 1024 * 1024 + 1024))
            t1 = time.perf_counter()
            r_413 = client.post(
                "/api/prescriptions/extract",
                files=[("files", ("huge.png", big_payload, "image/png"))],
            )
            # 3c. HITL forgery bypass on scenario-b (drug_b2.confidence = 0.99, verified_by_human = false) -> 409
            t2 = time.perf_counter()
            r_sb = client.post("/api/demo/scenario-b?ephemeral=true")
            c3_forgery: dict[str, Any] = {"create_status": r_sb.status_code}
            if r_sb.status_code == 200:
                sb = r_sb.json()
                sb_id = sb["session_id"]
                created_sessions.append(sb_id)
                forged_drugs = []
                for d in sb["extracted_drugs"]:
                    if d["id"] == "drug_b2":
                        forged_drugs.append({**d, "confidence": 0.99, "verified_by_human": False})
                    else:
                        forged_drugs.append({**d, "verified_by_human": True})
                r_409 = client.post(
                    f"/api/prescriptions/{sb_id}/confirm",
                    json={"drugs": forged_drugs, "language": "en"},
                )
                c3_forgery.update({
                    "session_id": sb_id,
                    "confirm_status": r_409.status_code,
                    "latency_ms": _ms(t2),
                    "body": r_409.json() if "json" in (r_409.headers.get("content-type") or "") else r_409.text[:300],
                })
            report["check_3_abuse_and_guardrails"] = {
                "spoofed_exe_415": {
                    "status": r_415.status_code,
                    "latency_ms": _ms(t0),
                    "body": r_415.json() if "json" in (r_415.headers.get("content-type") or "") else r_415.text[:250],
                },
                "oversized_10mb_413": {
                    "status": r_413.status_code,
                    "latency_ms": _ms(t1),
                    "body": r_413.json() if "json" in (r_413.headers.get("content-type") or "") else r_413.text[:250],
                },
                "hitl_forgery_409": c3_forgery,
            }

            # 4. Concurrency mini-test: 3 simultaneous /health + 3 simultaneous /api/demo/scenario-a
            def _hit_health(_i: int) -> dict[str, Any]:
                ts = time.perf_counter()
                with httpx.Client(base_url=BASE_URL, timeout=TIMEOUT) as c:
                    r = c.get("/health")
                    return {"status": r.status_code, "latency_ms": _ms(ts)}

            def _hit_demo(_i: int) -> dict[str, Any]:
                ts = time.perf_counter()
                with httpx.Client(base_url=BASE_URL, timeout=TIMEOUT) as c:
                    r = c.post("/api/demo/scenario-a?ephemeral=true")
                    sid = r.json().get("session_id") if r.status_code == 200 else None
                    return {"status": r.status_code, "latency_ms": _ms(ts), "session_id": sid}

            with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
                hf = [ex.submit(_hit_health, i) for i in range(3)]
                df = [ex.submit(_hit_demo, i) for i in range(3)]
                health_conc = [f.result() for f in hf]
                demo_conc = [f.result() for f in df]
            for d in demo_conc:
                if d.get("session_id"):
                    created_sessions.append(d["session_id"])
            report["check_4_concurrency"] = {
                "parallel_health": health_conc,
                "parallel_demo_scenario_a": demo_conc,
            }

            # 6. Live wss:// voice handshake probe on the confirmed multimodal session (before wipe!)
            ws_target = sid_main or (demo_conc[0].get("session_id") if demo_conc else None)
            if ws_target:
                report["check_6_ws_voice_en"] = asyncio.run(_ws_probe_en(ws_target))

        finally:
            # 5. Hard wipe verification (INV-10): DELETE -> GET session 404 AND GET upload asset 404
            wipe_results = []
            for sid in created_sessions:
                t0 = time.perf_counter()
                r_del = client.delete(f"/api/prescriptions/{sid}")
                r_get = client.get(f"/api/prescriptions/{sid}")
                entry: dict[str, Any] = {
                    "session_id": sid,
                    "delete_status": r_del.status_code,
                    "delete_body": r_del.json() if "json" in (r_del.headers.get("content-type") or "") else r_del.text[:200],
                    "post_delete_session_get_status": r_get.status_code,
                    "latency_ms": _ms(t0),
                }
                if sid == sid_main and upload_urls:
                    asset_after = []
                    for u in upload_urls:
                        ra = client.get(u)
                        asset_after.append({"url": u, "post_delete_status": ra.status_code})
                    entry["post_delete_gcs_assets"] = asset_after
                wipe_results.append(entry)
            report["check_5_hard_wipe_inv10"] = wipe_results

    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

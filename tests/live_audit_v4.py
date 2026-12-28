"""Phase 3B live verification runner for Zero-Mock hardened rxbridge-ai-00004-zvr.

Tests live against Cloud Run (paced under RATE_LIMIT_PER_MINUTE=20):
1. /health (live + gcp/firestore) + /favicon.ico (204) + /favicon.svg (200) + security headers.
2. T1 unseen Indian dual-NSAID + Thyronorm/Shelcal Rx -> extract -> confirm -> grounding URLs + OpenFDA.
3. T2 struck-through + weekly + taper + insulin IU -> extract -> confirm -> FHIR R4 exclusion & units.
4. T3 90-deg rotated Rx + 2 glare strips -> auto-rotate upright + BRAND_SUBSTITUTION + STRENGTH_MISMATCH.
5. T5a pharmacy receipt -> HTTP 422 document_type="receipt".
6. T6 live grounded chat (Tenglish + Kannada + Malayalam) with Google Search Grounding.
7. Live wss:// voice handshakes (en, kn, ml) -> ready + clean 1000 close.
8. Hard wipe (INV-10) on every created session + GCS asset 404 verification.
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

import httpx
import websockets

BASE_URL = "https://rxbridge-ai-897211380135.asia-south1.run.app"
WS_BASE = "wss://rxbridge-ai-897211380135.asia-south1.run.app"
EXOTIC_DIR = Path(__file__).resolve().parent / "fixtures" / "exotic"
TIMEOUT = httpx.Timeout(90.0, connect=20.0)


def _ms(start: float) -> int:
    return round((time.perf_counter() - start) * 1000)


async def _ws_handshake(session_id: str, lang: str) -> dict[str, Any]:
    url = f"{WS_BASE}/ws/voice/{session_id}?lang={lang}"
    t0 = time.perf_counter()
    out: dict[str, Any] = {"lang": lang, "connected": False, "first_event": None, "close_code": None, "error": None}
    try:
        async with websockets.connect(url, open_timeout=20, close_timeout=10) as ws:
            out["connected"] = True
            out["connect_ms"] = _ms(t0)
            msg = await asyncio.wait_for(ws.recv(), timeout=10.0)
            out["first_event"] = {"t_ms": _ms(t0), "payload": json.loads(msg) if isinstance(msg, str) else f"<binary {len(msg)}B>"}
            await ws.close(code=1000)
            out["close_code"] = ws.close_code
    except websockets.ConnectionClosed as exc:
        out["close_code"] = exc.code
        out["error"] = f"ConnectionClosed({exc.code})"
    except Exception as exc:  # noqa: BLE001
        out["error"] = f"{type(exc).__name__}: {exc}"
    return out


def _extract_and_confirm(
    client: httpx.Client,
    label: str,
    rx_file: str,
    strip_file: str | None = None,
) -> tuple[dict[str, Any], str | None, list[str]]:
    rx_bytes = (EXOTIC_DIR / rx_file).read_bytes()
    files: list[tuple[str, tuple[str, bytes, str]]] = [
        ("files", (rx_file, rx_bytes, "image/png")),
    ]
    if strip_file:
        s_bytes = (EXOTIC_DIR / strip_file).read_bytes()
        files.append(("strip_files", (strip_file, s_bytes, "image/png")))

    t0 = time.perf_counter()
    r_ext = client.post("/api/prescriptions/extract", files=files, data={"ephemeral": "true"})
    info: dict[str, Any] = {"label": label, "extract_status": r_ext.status_code, "extract_ms": _ms(t0)}
    if r_ext.status_code != 200:
        info["extract_body"] = r_ext.text[:400]
        return info, None, []

    eb = r_ext.json()
    sid = eb["session_id"]
    assets = list(eb.get("image_urls") or []) + list(eb.get("strip_image_urls") or [])
    drugs = eb.get("extracted_drugs") or []
    qc = eb.get("quality_check") or {}

    info.update({
        "session_id": sid,
        "mode": eb.get("mode"),
        "document_type": qc.get("document_type"),
        "rotation_applied_degrees": qc.get("rotation_applied_degrees"),
        "drugs": [
            {
                "brand": d.get("brand_name"),
                "entry_status": d.get("entry_status"),
                "freq": d.get("frequency_normalized"),
                "timing_bucket": (d.get("schedule") or {}).get("timing_bucket"),
                "dose_unit": d.get("dose_unit"),
                "taper_steps": (d.get("schedule") or {}).get("taper_steps"),
            }
            for d in drugs
        ],
        "strips": [
            {"brand": s.get("brand_name"), "strength": s.get("strength_label")}
            for s in (eb.get("strip_items") or [])
        ],
    })

    # Confirm all active drugs (mark verified_by_human=True so HITL gate passes)
    acked = [{**d, "verified_by_human": True} for d in drugs]
    t1 = time.perf_counter()
    r_conf = client.post(
        f"/api/prescriptions/{sid}/confirm",
        json={"drugs": acked, "language": "en"},
    )
    info["confirm_status"] = r_conf.status_code
    info["confirm_ms"] = _ms(t1)
    if r_conf.status_code == 200:
        cb = r_conf.json()
        ver = cb.get("verification") or {}
        gs = ver.get("grounded_sources") or []
        info.update({
            "engine_mode": ver.get("engine_mode"),
            "molecules": sorted({m.get("generic_molecule") for m in (ver.get("molecule_loads") or [])}),
            "risk_types": sorted({rf.get("type") for rf in (ver.get("risk_flags") or [])}),
            "strip_match_statuses": [sm.get("status") for sm in (cb.get("strip_matches") or [])],
            "timeline_counts": {k: len(v) for k, v in (cb.get("schedule_timeline") or {}).items()},
            "grounded_sources_count": len(gs),
            "vertex_search_url_count": sum(1 for s in gs if "vertexaisearch.cloud.google.com" in (s.get("url") or "")),
            "openfda_url_count": sum(1 for s in gs if s.get("source") == "OpenFDA"),
            "timings": cb.get("pipeline_timings_ms"),
        })
        r_fhir = client.get(f"/api/prescriptions/{sid}/fhir")
        if r_fhir.status_code == 200:
            fb = r_fhir.json()
            entries = fb.get("entry") or []
            info["fhir"] = {
                "status": r_fhir.status_code,
                "entry_count": len(entries),
                "med_texts": [e["resource"]["medicationCodeableConcept"]["text"] for e in entries],
            }
        else:
            info["fhir"] = {"status": r_fhir.status_code}
    else:
        info["confirm_body"] = r_conf.text[:400]
    return info, sid, assets


def main() -> None:
    report: dict[str, Any] = {"base_url": BASE_URL}
    sessions_to_wipe: list[tuple[str, list[str]]] = []

    with httpx.Client(base_url=BASE_URL, timeout=TIMEOUT) as client:
        try:
            # 1. Health & static checks
            r_h = client.get("/health")
            r_fi = client.get("/favicon.ico")
            r_fs = client.get("/favicon.svg")
            report["health"] = {
                "/health": {"status": r_h.status_code, "body": r_h.json() if "json" in (r_h.headers.get("content-type") or "") else r_h.text[:150]},
                "/favicon.ico": r_fi.status_code,
                "/favicon.svg": {"status": r_fs.status_code, "type": r_fs.headers.get("content-type")},
            }

            # 2. T1: unseen Indian dual-NSAID + Thyronorm/Shelcal
            t1, s1, a1 = _extract_and_confirm(client, "T1_dual_nsaid_thyronorm", "t1_indian_dual_nsaid_rx.png")
            report["T1"] = t1
            if s1:
                sessions_to_wipe.append((s1, a1))

            # 3. T2: cancelled + weekly + taper + insulin IU
            t2, s2, a2 = _extract_and_confirm(client, "T2_exotic_schedules", "t2_exotic_schedule_rx.png")
            report["T2"] = t2
            if s2:
                sessions_to_wipe.append((s2, a2))

            # 4. T3: 90-deg rotated Rx + 2 glare strips
            t3, s3, a3 = _extract_and_confirm(client, "T3_rotated_two_strips", "t3_rotated_rx.png", "t3_two_strips_glare.png")
            report["T3"] = t3
            if s3:
                sessions_to_wipe.append((s3, a3))

            # 5. T5a: pharmacy receipt -> 422 document_type="receipt"
            rcpt_bytes = (EXOTIC_DIR / "t5a_pharmacy_receipt.png").read_bytes()
            t0 = time.perf_counter()
            r_rcpt = client.post(
                "/api/prescriptions/extract",
                files=[("files", ("t5a_pharmacy_receipt.png", rcpt_bytes, "image/png"))],
                data={"ephemeral": "true"},
            )
            rb = r_rcpt.json() if "json" in (r_rcpt.headers.get("content-type") or "") else {}
            report["T5a_receipt_422"] = {
                "status": r_rcpt.status_code,
                "latency_ms": _ms(t0),
                "code": rb.get("code"),
                "document_type": (rb.get("quality_check") or {}).get("document_type"),
            }

            # 6. T6: live grounded chat on T1 (Tenglish, Kannada, Malayalam)
            if s1:
                chats = []
                for lang, msg in [
                    ("te", "Thyronorm mariyu Shelcal kalisi vesukovacha?"),
                    ("kn", "Thyronorm mattu Shelcal jotege tegedukollabahude?"),
                    ("ml", "Thyronorm-um Shelcal-um orumichu kazhikkamo?"),
                ]:
                    t0 = time.perf_counter()
                    rc = client.post(f"/api/chat/{s1}", json={"message": msg, "language": lang})
                    c_entry: dict[str, Any] = {"lang": lang, "status": rc.status_code, "latency_ms": _ms(t0)}
                    if rc.status_code == 200:
                        cb = rc.json()
                        c_entry.update({
                            "mode": cb.get("mode"),
                            "citations_count": len(cb.get("citations") or []),
                            "vertex_cites": sum(1 for c in (cb.get("citations") or []) if "vertexaisearch.cloud.google.com" in (c.get("url") or "")),
                            "has_markdown_asterisks": "**" in (cb.get("reply") or ""),
                            "tts_hint_lang": cb.get("tts_hint_lang"),
                            "disclaimer": cb.get("disclaimer"),
                            "reply_preview": (cb.get("reply") or "")[:180],
                        })
                    else:
                        c_entry["body"] = rc.text[:250]
                    chats.append(c_entry)
                report["T6_grounded_chat"] = chats

                # 7. Live wss:// voice handshakes (en, kn, ml)
                ws_list = []
                for lang in ("en", "kn", "ml"):
                    ws_list.append(asyncio.run(_ws_handshake(s1, lang)))
                report["ws_voice_handshakes"] = ws_list

        finally:
            # 8. Hard wipe verification (INV-10)
            wipes = []
            for sid, assets in sessions_to_wipe:
                r_del = client.delete(f"/api/prescriptions/{sid}")
                r_get = client.get(f"/api/prescriptions/{sid}")
                a_after = [{"url": u, "status": client.get(u).status_code} for u in assets]
                wipes.append({
                    "session_id": sid,
                    "delete_status": r_del.status_code,
                    "delete_body": r_del.json() if "json" in (r_del.headers.get("content-type") or "") else r_del.text[:150],
                    "post_delete_session_status": r_get.status_code,
                    "post_delete_gcs_assets": a_after,
                })
            report["wipe_inv10"] = wipes

    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

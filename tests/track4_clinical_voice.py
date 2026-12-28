"""TRACK 4 — Exotic Clinical Edge Cases & Live wss:// Voice verification.

Runs against live Cloud Run service:
  https://rxbridge-ai-897211380135.asia-south1.run.app

Strictly read-only on app code. Paces requests gently to stay well below
RATE_LIMIT_PER_MINUTE=20 while @qa-desktop runs concurrently. Always wipes
every created session in finally.
"""

from __future__ import annotations

import asyncio
import io
import json
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import websockets
from PIL import Image, ImageFilter

BASE_URL = "https://rxbridge-ai-897211380135.asia-south1.run.app"
WS_BASE = "wss://rxbridge-ai-897211380135.asia-south1.run.app"
EXOTIC_DIR = Path(__file__).resolve().parent / "fixtures" / "exotic"
OUT_JSON = Path(__file__).resolve().parent / "fixtures" / "track4_raw.json"
TIMEOUT = httpx.Timeout(120.0, connect=20.0)
PACE_SECONDS = 2.5


def _ms(start: float) -> int:
    return round((time.perf_counter() - start) * 1000)


def _pace(seconds: float = PACE_SECONDS) -> None:
    time.sleep(seconds)


def _extract_file(
    client: httpx.Client,
    filename: str,
    content: bytes,
    mime_type: str,
) -> tuple[int, int, dict[str, Any]]:
    t0 = time.perf_counter()
    resp = client.post(
        "/api/prescriptions/extract",
        files=[("files", (filename, content, mime_type))],
        data={"ephemeral": "true"},
    )
    elapsed = _ms(t0)
    try:
        body = resp.json()
    except Exception:  # noqa: BLE001
        body = {"raw_text": resp.text[:500]}
    return resp.status_code, elapsed, body


def _confirm_all(
    client: httpx.Client,
    session_id: str,
    drugs: list[dict[str, Any]],
) -> tuple[int, int, dict[str, Any]]:
    # Mark all extracted items verified_by_human=True so HITL gate passes.
    acked = [{**d, "verified_by_human": True} for d in drugs]
    t0 = time.perf_counter()
    resp = client.post(
        f"/api/prescriptions/{session_id}/confirm",
        json={"drugs": acked, "language": "en"},
    )
    elapsed = _ms(t0)
    try:
        body = resp.json()
    except Exception:  # noqa: BLE001
        body = {"raw_text": resp.text[:500]}
    return resp.status_code, elapsed, body


def _wipe_session(client: httpx.Client, session_id: str, assets: list[str]) -> dict[str, Any]:
    _pace(1.5)
    t0 = time.perf_counter()
    r_del = client.delete(f"/api/prescriptions/{session_id}")
    del_ms = _ms(t0)
    try:
        del_body = r_del.json()
    except Exception:  # noqa: BLE001
        del_body = {"raw": r_del.text[:200]}

    _pace(1.0)
    r_get = client.get(f"/api/prescriptions/{session_id}")
    asset_statuses = []
    for u in assets:
        _pace(0.5)
        ra = client.get(u)
        asset_statuses.append({"url": u, "status": ra.status_code})

    return {
        "session_id": session_id,
        "delete_status": r_del.status_code,
        "delete_ms": del_ms,
        "delete_body": del_body,
        "post_delete_get_status": r_get.status_code,
        "post_delete_assets": asset_statuses,
    }


def _summarize_citations(sources: list[dict[str, Any]]) -> dict[str, Any]:
    urls = [s.get("url") for s in sources if s.get("url")]
    return {
        "count": len(sources),
        "vertex_search_count": sum(1 for u in urls if "vertexaisearch.cloud.google.com" in u),
        "openfda_count": sum(
            1 for s in sources
            if (s.get("source") or "").lower() == "openfda"
            or "openfda" in (s.get("url") or "").lower()
            or "fda.gov" in (s.get("url") or "").lower()
        ),
        "sample_sources": [
            {
                "title": s.get("title"),
                "source": s.get("source"),
                "url": s.get("url"),
            }
            for s in sources
        ],
    }


async def _ws_probe_lang(session_id: str, lang: str, send_text_turn: bool = False) -> dict[str, Any]:
    url = f"{WS_BASE}/ws/voice/{session_id}?lang={lang}"
    t0 = time.perf_counter()
    res: dict[str, Any] = {
        "lang": lang,
        "url": url,
        "connected": False,
        "connect_ms": None,
        "ready_event": None,
        "ready_ms": None,
        "sent_text_turn": None,
        "model_transcripts": [],
        "binary_pcm_frames": 0,
        "binary_pcm_bytes": 0,
        "other_events": [],
        "turn_complete": False,
        "turn_complete_ms": None,
        "close_code": None,
        "close_reason": None,
        "error": None,
    }
    try:
        async with websockets.connect(url, open_timeout=20, close_timeout=10) as ws:
            res["connected"] = True
            res["connect_ms"] = _ms(t0)

            # Wait for ready event
            raw_ready = await asyncio.wait_for(ws.recv(), timeout=15.0)
            res["ready_ms"] = _ms(t0)
            if isinstance(raw_ready, str):
                evt = json.loads(raw_ready)
                res["ready_event"] = evt
            else:
                res["ready_event"] = f"<binary {len(raw_ready)}B>"

            if send_text_turn:
                prompt = "Can I take Thyronorm and Shelcal together?"
                msg = {"type": "text_turn", "text": prompt}
                await ws.send(json.dumps(msg))
                res["sent_text_turn"] = {"t_ms": _ms(t0), "payload": msg}

                turn_deadline = time.monotonic() + 20.0
                first_wait_deadline = time.monotonic() + 15.0
                got_any_content = False
                while time.monotonic() < (turn_deadline if got_any_content else first_wait_deadline):
                    remaining = max(
                        0.2,
                        (turn_deadline if got_any_content else first_wait_deadline) - time.monotonic(),
                    )
                    try:
                        frame = await asyncio.wait_for(ws.recv(), timeout=min(remaining, 15.0))
                    except asyncio.TimeoutError:
                        break
                    if isinstance(frame, (bytes, bytearray)):
                        got_any_content = True
                        res["binary_pcm_frames"] += 1
                        res["binary_pcm_bytes"] += len(frame)
                    else:
                        evt = json.loads(frame)
                        etype = evt.get("type")
                        if etype == "model_transcript":
                            got_any_content = True
                            res["model_transcripts"].append({
                                "t_ms": _ms(t0),
                                "text": evt.get("text"),
                            })
                        elif etype == "turn_complete":
                            res["turn_complete"] = True
                            res["turn_complete_ms"] = _ms(t0)
                            break
                        else:
                            res["other_events"].append({"t_ms": _ms(t0), "event": evt})

            # Brief settle before clean close to check if server responds cleanly
            await asyncio.sleep(0.2)
            await ws.close(code=1000)
            res["close_code"] = ws.close_code
            res["close_reason"] = ws.close_reason
    except websockets.ConnectionClosed as exc:
        res["close_code"] = exc.code
        res["close_reason"] = exc.reason
        res["error"] = f"ConnectionClosed({exc.code}, {exc.reason!r})"
    except Exception as exc:  # noqa: BLE001
        res["error"] = f"{type(exc).__name__}: {exc}"
    return res


def main() -> None:
    report: dict[str, Any] = {
        "base_url": BASE_URL,
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "checks": {},
        "wipes": [],
    }
    sessions_pending_wipe: dict[str, list[str]] = {}

    with httpx.Client(base_url=BASE_URL, timeout=TIMEOUT) as client:
        try:
            # --- 0. Quick health check ---
            r_h = client.get("/health")
            report["health"] = {
                "status": r_h.status_code,
                "body": r_h.json() if "json" in (r_h.headers.get("content-type") or "") else r_h.text[:200],
            }
            print(f"[HEALTH] {r_h.status_code} {report['health']['body']}", flush=True)
            _pace(1.5)

            # --- 1A. T2: Exotic Schedule Torture Test ---
            print("[T2] Extracting t2_exotic_schedule_rx.png ...", flush=True)
            t2_bytes = (EXOTIC_DIR / "t2_exotic_schedule_rx.png").read_bytes()
            t2_status, t2_ext_ms, t2_eb = _extract_file(
                client, "t2_exotic_schedule_rx.png", t2_bytes, "image/png"
            )
            t2_rec: dict[str, Any] = {
                "extract_status": t2_status,
                "extract_ms": t2_ext_ms,
            }
            if t2_status == 200:
                t2_sid = t2_eb["session_id"]
                t2_assets = list(t2_eb.get("image_urls") or []) + list(t2_eb.get("strip_image_urls") or [])
                sessions_pending_wipe[t2_sid] = t2_assets
                t2_drugs = t2_eb.get("extracted_drugs") or []
                t2_rec.update({
                    "session_id": t2_sid,
                    "mode": t2_eb.get("mode"),
                    "quality_check": t2_eb.get("quality_check"),
                    "extracted_drugs": [
                        {
                            "id": d.get("id"),
                            "brand_name": d.get("brand_name"),
                            "entry_status": d.get("entry_status"),
                            "dosage_strength": d.get("dosage_strength"),
                            "dose_unit": d.get("dose_unit"),
                            "frequency_raw": d.get("frequency_raw"),
                            "frequency_normalized": d.get("frequency_normalized"),
                            "schedule": d.get("schedule"),
                            "component_molecules": d.get("component_molecules"),
                        }
                        for d in t2_drugs
                    ],
                })
                _pace(PACE_SECONDS)
                print(f"[T2] Confirming {t2_sid} ({len(t2_drugs)} drugs) ...", flush=True)
                t2_c_status, t2_c_ms, t2_cb = _confirm_all(client, t2_sid, t2_drugs)
                t2_rec["confirm_status"] = t2_c_status
                t2_rec["confirm_ms"] = t2_c_ms
                if t2_c_status == 200:
                    ver = t2_cb.get("verification") or {}
                    t2_rec["engine_mode"] = ver.get("engine_mode")
                    t2_rec["confirmed_drugs"] = [
                        {
                            "brand_name": d.get("brand_name"),
                            "entry_status": d.get("entry_status"),
                            "dosage_strength": d.get("dosage_strength"),
                            "dose_unit": d.get("dose_unit"),
                            "frequency_normalized": d.get("frequency_normalized"),
                            "timing_bucket": (d.get("schedule") or {}).get("timing_bucket"),
                            "slots": (d.get("schedule") or {}).get("slots"),
                            "taper_steps": (d.get("schedule") or {}).get("taper_steps"),
                        }
                        for d in (t2_cb.get("extracted_drugs") or [])
                    ]
                    t2_rec["schedule_timeline"] = {
                        k: [item.get("brand_name") if isinstance(item, dict) else item for item in v]
                        for k, v in (t2_cb.get("schedule_timeline") or {}).items()
                    }
                    t2_rec["risk_flags"] = [
                        {
                            "type": rf.get("type"),
                            "severity": rf.get("severity"),
                            "title": rf.get("title"),
                            "details": rf.get("details"),
                            "citations": rf.get("citations"),
                        }
                        for rf in (ver.get("risk_flags") or [])
                    ]
                    t2_rec["grounded_sources"] = _summarize_citations(ver.get("grounded_sources") or [])
                    t2_rec["pipeline_timings_ms"] = t2_cb.get("pipeline_timings_ms")

                    _pace(1.5)
                    t0 = time.perf_counter()
                    r_fhir = client.get(f"/api/prescriptions/{t2_sid}/fhir")
                    fhir_ms = _ms(t0)
                    fhir_info: dict[str, Any] = {"status": r_fhir.status_code, "ms": fhir_ms}
                    if r_fhir.status_code == 200:
                        fb = r_fhir.json()
                        entries = fb.get("entry") or []
                        fhir_info["resourceType"] = fb.get("resourceType")
                        fhir_info["bundle_type"] = fb.get("type")
                        fhir_info["entry_count"] = len(entries)
                        fhir_info["entries"] = [
                            {
                                "status": e.get("resource", {}).get("status"),
                                "text": e.get("resource", {}).get("medicationCodeableConcept", {}).get("text"),
                                "dosageInstruction": e.get("resource", {}).get("dosageInstruction"),
                            }
                            for e in entries
                        ]
                    else:
                        fhir_info["body"] = r_fhir.text[:400]
                    t2_rec["fhir"] = fhir_info
                else:
                    t2_rec["confirm_body"] = t2_cb

                # Wipe T2 right away per brief
                w = _wipe_session(client, t2_sid, t2_assets)
                report["wipes"].append({"label": "T2", **w})
                sessions_pending_wipe.pop(t2_sid, None)
                print(f"[T2] Wiped {t2_sid}: del={w['delete_status']}, get={w['post_delete_get_status']}", flush=True)
            else:
                t2_rec["extract_body"] = t2_eb
            report["checks"]["T2_exotic_schedules"] = t2_rec
            _pace(PACE_SECONDS)

            # --- 1B. T1: Indian Dual-NSAID + Thyronorm/Shelcal (KEEP for step 3!) ---
            print("[T1] Extracting t1_indian_dual_nsaid_rx.png ...", flush=True)
            t1_bytes = (EXOTIC_DIR / "t1_indian_dual_nsaid_rx.png").read_bytes()
            t1_status, t1_ext_ms, t1_eb = _extract_file(
                client, "t1_indian_dual_nsaid_rx.png", t1_bytes, "image/png"
            )
            t1_sid: str | None = None
            t1_assets: list[str] = []
            t1_rec: dict[str, Any] = {
                "extract_status": t1_status,
                "extract_ms": t1_ext_ms,
            }
            if t1_status == 200:
                t1_sid = t1_eb["session_id"]
                t1_assets = list(t1_eb.get("image_urls") or []) + list(t1_eb.get("strip_image_urls") or [])
                sessions_pending_wipe[t1_sid] = t1_assets
                t1_drugs = t1_eb.get("extracted_drugs") or []
                t1_rec.update({
                    "session_id": t1_sid,
                    "mode": t1_eb.get("mode"),
                    "quality_check": t1_eb.get("quality_check"),
                    "extracted_drugs": [
                        {
                            "brand_name": d.get("brand_name"),
                            "dosage_strength": d.get("dosage_strength"),
                            "dose_unit": d.get("dose_unit"),
                            "frequency_normalized": d.get("frequency_normalized"),
                            "entry_status": d.get("entry_status"),
                            "component_molecules": d.get("component_molecules"),
                        }
                        for d in t1_drugs
                    ],
                })
                _pace(PACE_SECONDS)
                print(f"[T1] Confirming {t1_sid} ({len(t1_drugs)} drugs) ...", flush=True)
                t1_c_status, t1_c_ms, t1_cb = _confirm_all(client, t1_sid, t1_drugs)
                t1_rec["confirm_status"] = t1_c_status
                t1_rec["confirm_ms"] = t1_c_ms
                if t1_c_status == 200:
                    ver = t1_cb.get("verification") or {}
                    t1_rec["engine_mode"] = ver.get("engine_mode")
                    t1_rec["molecule_loads"] = ver.get("molecule_loads")
                    t1_rec["confirmed_drugs"] = [
                        {
                            "brand_name": d.get("brand_name"),
                            "component_molecules": d.get("component_molecules"),
                        }
                        for d in (t1_cb.get("extracted_drugs") or [])
                    ]
                    t1_rec["risk_flags"] = [
                        {
                            "type": rf.get("type"),
                            "severity": rf.get("severity"),
                            "title": rf.get("title"),
                            "details": rf.get("details"),
                            "citations": rf.get("citations"),
                        }
                        for rf in (ver.get("risk_flags") or [])
                    ]
                    t1_rec["grounded_sources"] = _summarize_citations(ver.get("grounded_sources") or [])
                    t1_rec["pipeline_timings_ms"] = t1_cb.get("pipeline_timings_ms")
                else:
                    t1_rec["confirm_body"] = t1_cb
            else:
                t1_rec["extract_body"] = t1_eb
            report["checks"]["T1_dual_nsaid_thyronorm"] = t1_rec
            _pace(PACE_SECONDS)

            # --- 2A. T4: Multi-page Hospital Discharge Summary PDF ---
            print("[T4] Extracting t4_discharge_summary.pdf ...", flush=True)
            t4_bytes = (EXOTIC_DIR / "t4_discharge_summary.pdf").read_bytes()
            t4_status, t4_ext_ms, t4_eb = _extract_file(
                client, "t4_discharge_summary.pdf", t4_bytes, "application/pdf"
            )
            t4_rec: dict[str, Any] = {
                "extract_status": t4_status,
                "extract_ms": t4_ext_ms,
            }
            if t4_status == 200:
                t4_sid = t4_eb["session_id"]
                t4_assets = list(t4_eb.get("image_urls") or []) + list(t4_eb.get("strip_image_urls") or [])
                sessions_pending_wipe[t4_sid] = t4_assets
                t4_rec.update({
                    "session_id": t4_sid,
                    "mode": t4_eb.get("mode"),
                    "quality_check": t4_eb.get("quality_check"),
                    "dedup_summary": t4_eb.get("dedup_summary"),
                    "extracted_drugs": [
                        {
                            "brand_name": d.get("brand_name"),
                            "dosage_strength": d.get("dosage_strength"),
                            "frequency_raw": d.get("frequency_raw"),
                            "frequency_normalized": d.get("frequency_normalized"),
                            "entry_status": d.get("entry_status"),
                            "source_page": d.get("source_page"),
                            "component_molecules": d.get("component_molecules"),
                        }
                        for d in (t4_eb.get("extracted_drugs") or [])
                    ],
                })
                w = _wipe_session(client, t4_sid, t4_assets)
                report["wipes"].append({"label": "T4", **w})
                sessions_pending_wipe.pop(t4_sid, None)
                print(f"[T4] Wiped {t4_sid}: del={w['delete_status']}, get={w['post_delete_get_status']}", flush=True)
            else:
                t4_rec["extract_body"] = t4_eb
            report["checks"]["T4_discharge_pdf"] = t4_rec
            _pace(PACE_SECONDS)

            # --- 2B. T5a: Pharmacy Receipt -> HTTP 422 ---
            print("[T5a] Extracting t5a_pharmacy_receipt.png ...", flush=True)
            rcpt_bytes = (EXOTIC_DIR / "t5a_pharmacy_receipt.png").read_bytes()
            r_status, r_ms, r_body = _extract_file(
                client, "t5a_pharmacy_receipt.png", rcpt_bytes, "image/png"
            )
            report["checks"]["T5a_pharmacy_receipt"] = {
                "status": r_status,
                "ms": r_ms,
                "body": r_body,
            }
            if r_status == 200 and r_body.get("session_id"):
                sid = r_body["session_id"]
                sessions_pending_wipe[sid] = list(r_body.get("image_urls") or [])
            print(f"[T5a] status={r_status} ms={r_ms}", flush=True)
            _pace(PACE_SECONDS)

            # --- 2C. Blurry Rx -> HTTP 422 (GaussianBlur radius=14 of T1) ---
            print("[BLURRY] Generating GaussianBlur(radius=14) of T1 in memory ...", flush=True)
            with Image.open(EXOTIC_DIR / "t1_indian_dual_nsaid_rx.png") as im:
                blurred = im.convert("RGB").filter(ImageFilter.GaussianBlur(radius=14))
                buf = io.BytesIO()
                blurred.save(buf, format="PNG")
                blur_bytes = buf.getvalue()
            b_status, b_ms, b_body = _extract_file(
                client, "t_blurry_tmp.png", blur_bytes, "image/png"
            )
            report["checks"]["T_blurry_rx"] = {
                "status": b_status,
                "ms": b_ms,
                "image_bytes": len(blur_bytes),
                "body": b_body,
            }
            if b_status == 200 and b_body.get("session_id"):
                sid = b_body["session_id"]
                sessions_pending_wipe[sid] = list(b_body.get("image_urls") or [])
            print(f"[BLURRY] status={b_status} ms={b_ms}", flush=True)
            _pace(PACE_SECONDS)

            # --- 3. Live wss:// Voice + Multilingual Chat against verified T1 ---
            if t1_sid and t1_rec.get("confirm_status") == 200:
                ws_results = []
                for lang in ("en", "te", "hi", "ta"):
                    print(f"[WS] Connecting lang={lang} send_text_turn={lang == 'en'} ...", flush=True)
                    ws_r = asyncio.run(_ws_probe_lang(t1_sid, lang, send_text_turn=(lang == "en")))
                    ws_results.append(ws_r)
                    print(
                        f"[WS:{lang}] connected={ws_r['connected']} ready_ms={ws_r['ready_ms']} "
                        f"transcripts={len(ws_r['model_transcripts'])} pcm_bytes={ws_r['binary_pcm_bytes']} "
                        f"turn_complete={ws_r['turn_complete']} close={ws_r['close_code']}",
                        flush=True,
                    )
                    _pace(2.0)
                report["checks"]["ws_voice"] = ws_results

                chat_prompts = [
                    ("te", "Ee tablets kalipi vesukovacha?"),
                    ("te", "Thyronorm mariyu Shelcal kalisi vesukovacha?"),
                    ("hi", "Kya main Thyronorm aur Shelcal saath le sakta hoon?"),
                    ("ta", "Idhai saapittapin edukkanuma?"),
                    ("en", "Can I take Thyronorm and Shelcal together?"),
                ]
                chat_results = []
                for lang, prompt in chat_prompts:
                    print(f"[CHAT:{lang}] {prompt!r}", flush=True)
                    t0 = time.perf_counter()
                    rc = client.post(
                        f"/api/chat/{t1_sid}",
                        json={"message": prompt, "language": lang},
                    )
                    c_ms = _ms(t0)
                    entry: dict[str, Any] = {
                        "lang": lang,
                        "prompt": prompt,
                        "status": rc.status_code,
                        "ms": c_ms,
                    }
                    if rc.status_code == 200:
                        cb = rc.json()
                        cites = cb.get("citations") or []
                        entry.update({
                            "mode": cb.get("mode"),
                            "disclaimer": cb.get("disclaimer"),
                            "tts_hint_lang": cb.get("tts_hint_lang"),
                            "has_markdown_asterisks": "**" in (cb.get("reply") or ""),
                            "reply": cb.get("reply"),
                            "citations": _summarize_citations(cites),
                        })
                    else:
                        entry["body"] = rc.text[:400]
                    chat_results.append(entry)
                    print(f"[CHAT:{lang}] status={rc.status_code} ms={c_ms} mode={entry.get('mode')}", flush=True)
                    _pace(PACE_SECONDS)
                report["checks"]["multilingual_chat"] = chat_results
            else:
                report["checks"]["ws_voice"] = {"skipped": "T1 session not verified"}
                report["checks"]["multilingual_chat"] = {"skipped": "T1 session not verified"}

        finally:
            # Wipe any remaining sessions (including T1)
            for sid, assets in list(sessions_pending_wipe.items()):
                try:
                    w = _wipe_session(client, sid, assets)
                    report["wipes"].append({"label": f"cleanup_{sid}", **w})
                    print(f"[CLEANUP] Wiped {sid}: del={w['delete_status']}, get={w['post_delete_get_status']}", flush=True)
                except Exception as exc:  # noqa: BLE001
                    report["wipes"].append({"label": f"cleanup_{sid}", "session_id": sid, "error": str(exc)})

    report["finished_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    OUT_JSON.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[DONE] Saved full report to {OUT_JSON}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)

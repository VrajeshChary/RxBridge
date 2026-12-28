"""Gemini Live API (gemini-live-1, v1beta) WebSocket proxy & grounded multilingual Q&A (INV-07, INV-08, INV-02)."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re

from fastapi import WebSocket, WebSocketDisconnect

from app.config import Settings
from app.schemas import (
    SAFETY_BANNER,
    ChatResponse,
    LanguageCode,
    RiskCitation,
    SessionState,
    VoiceServerEvent,
)
from app.services.verifier import sanitize_non_diagnostic_text

logger = logging.getLogger("rxbridge.voice")

TTS_LANG_HINTS: dict[LanguageCode, str] = {
    "en": "en-IN",
    "te": "te-IN",
    "hi": "hi-IN",
    "ta": "ta-IN",
}

LANGUAGE_NAMES: dict[LanguageCode, str] = {
    "en": "English",
    "te": "Telugu (or natural Tenglish if the user writes in Latin-script Tenglish)",
    "hi": "Hindi (or natural Hinglish if the user writes in Latin-script Hinglish)",
    "ta": "Tamil (or natural Tanglish if the user writes in Latin-script Tanglish)",
}

_LOCALIZED_BANNER: dict[LanguageCode, str] = {
    "en": SAFETY_BANNER,
    "te": f"డాక్టర్ లేదా ఫార్మసిస్ట్‌తో నిర్ధారించుకోండి ({SAFETY_BANNER}).",
    "hi": f"डॉक्टर या फार्मासिस्ट से पुष्टि करें ({SAFETY_BANNER})।",
    "ta": f"மருத்துவர் அல்லது மருந்தாளருடன் சரிபார்க்கவும் ({SAFETY_BANNER}).",
}


def build_care_plan_context(session: SessionState) -> str:
    """Summarize verified regimen, risk flags, and strip matches for grounding."""
    lines: list[str] = [f"Session status: {session.status}"]
    if session.extracted_drugs:
        lines.append("Medications:")
        for d in session.extracted_drugs:
            comps = ", ".join(
                f"{c.generic_molecule} {c.strength_mg:g}{c.unit}" if c.strength_mg else c.generic_molecule
                for c in d.component_molecules
            )
            lines.append(
                f"- {d.brand_name} ({d.dosage_strength or 'strength unspecified'}), "
                f"freq={d.frequency_normalized or d.frequency_raw or 'unknown'}, "
                f"bucket={d.schedule.timing_bucket}, food={d.schedule.food_relation}, "
                f"actives=[{comps}]"
            )
    if session.verification:
        if session.verification.molecule_loads:
            lines.append("Daily Molecule Totals:")
            for ml in session.verification.molecule_loads:
                max_s = f" / max {ml.max_safe_daily_mg:g} mg" if ml.max_safe_daily_mg else ""
                lines.append(
                    f"- {ml.generic_molecule}: {ml.total_daily_mg:g} {ml.unit}{max_s} "
                    f"from {', '.join(ml.source_drugs)}"
                )
        if session.verification.risk_flags:
            lines.append("Risk Alerts:")
            for rf in session.verification.risk_flags:
                lines.append(f"- [{rf.severity} {rf.type}] {rf.title}: {rf.details}")
    if session.strip_matches:
        lines.append("Blister Strip Checks:")
        for sm in session.strip_matches:
            lines.append(f"- [{sm.status}] {sm.message}")
    return "\n".join(lines)


def build_system_instruction(session: SessionState, lang: LanguageCode) -> str:
    """Create strict non-diagnostic, regimen-grounded system instructions (INV-02, INV-08)."""
    context = build_care_plan_context(session)
    return (
        f"You are RxBridge AI, a calm, clear medication-safety companion. "
        f"Respond in {LANGUAGE_NAMES[lang]} using short, easy-to-read sentences suitable for seniors and caregivers. "
        "STRICT RULES: "
        "1. Only discuss medications, daily molecule totals, risk alerts, and strip checks listed below. Do not invent drugs. "
        "2. Never diagnose a disease and never tell the user to stop taking or discontinue a medicine unilaterally. "
        f"3. Always end with a reminder to {SAFETY_BANNER}. "
        f"\n\nVERIFIED CARE PLAN CONTEXT:\n{context}"
    )


def _detect_code_switch(message: str, selected_lang: LanguageCode) -> str:
    low = message.lower()
    if any(w in low for w in ("kalisi", "vesukovacha", "eppudu", "mandulu", "naku", "enti", "telsu", "thelus")):
        return "tenglish"
    if any(w in low for w in ("kya", "dono", "saath", "le sakta", "sakti", "kab", "lena", "dawa", "goli", "hai")):
        return "hinglish"
    if any(w in low for w in ("eppo", "sapidalama", "marundhu", "onnu", "rendu")):
        return "tanglish"
    return selected_lang


def _build_deterministic_reply(
    session: SessionState,
    message: str,
    lang: LanguageCode,
) -> ChatResponse:
    """Deterministic grounded multilingual responder covering en/te/hi/ta/Tenglish/Hinglish (INV-08)."""
    low = message.lower()
    style = _detect_code_switch(message, lang)
    effective_lang: LanguageCode = lang
    if style == "tenglish":
        effective_lang = "te"
    elif style == "hinglish":
        effective_lang = "hi"
    elif style == "tanglish":
        effective_lang = "ta"

    cited_risk_ids: list[str] = []
    cited_drug_ids: list[str] = []
    citations: list[RiskCitation] = []
    seen_urls: set[str] = set()

    def _add_cite(c: RiskCitation) -> None:
        if c.url not in seen_urls:
            seen_urls.add(c.url)
            citations.append(c)

    # Identify relevant drugs mentioned in question.
    for d in session.extracted_drugs:
        first_tok = d.brand_name.lower().split()[0]
        if d.brand_name.lower() in low or first_tok in low:
            cited_drug_ids.append(d.id)
        for comp in d.component_molecules:
            if comp.generic_molecule.lower() in low and d.id not in cited_drug_ids:
                cited_drug_ids.append(d.id)

    # Gather relevant risk flags.
    dup_flags = []
    mismatch_flags = []
    if session.verification:
        for rf in session.verification.risk_flags:
            if rf.type in ("DUPLICATE_MOLECULE", "OVERDOSE_THRESHOLD"):
                dup_flags.append(rf)
            if rf.type in ("STRENGTH_MISMATCH", "BRAND_MISMATCH"):
                mismatch_flags.append(rf)
            if (
                any(did in cited_drug_ids for did in rf.involved_drug_ids)
                or any(k in low for k in ("together", "kalisi", "saath", "safe", "overlap", "duplicate", "same", "risk", "alert", "warning", "strip", "mismatch", "1000", "500"))
            ):
                if rf.id not in cited_risk_ids:
                    cited_risk_ids.append(rf.id)
                for c in rf.citations:
                    _add_cite(c)

    asking_together = any(
        k in low for k in ("together", "kalisi", "vesukovacha", "saath", "ek saath", "dono", "overlap", "duplicate", "sapidalama")
    )
    asking_strip = any(k in low for k in ("strip", "mismatch", "1000", "500", "blister", "packet", "box"))
    asking_timing = any(k in low for k in ("when", "time", "timing", "morning", "night", "eppudu", "kab", "eppo", "schedule", "food", "sos", "before", "after"))

    parts: list[str] = []

    if (asking_together or not (asking_strip or asking_timing)) and dup_flags:
        rf = dup_flags[0]
        if rf.id not in cited_risk_ids:
            cited_risk_ids.append(rf.id)
        for c in rf.citations:
            _add_cite(c)
        for did in rf.involved_drug_ids:
            if did not in cited_drug_ids:
                cited_drug_ids.append(did)
        brands = ", ".join(
            d.brand_name for d in session.extracted_drugs if d.id in rf.involved_drug_ids
        )
        mols = ", ".join(rf.involved_molecules)
        total_str = f"{rf.daily_load_mg:g} mg/day" if rf.daily_load_mg else "multiple scheduled doses"
        max_str = f" (adult max {rf.max_safe_daily_mg:g} mg/day)" if rf.max_safe_daily_mg else ""

        if style == "tenglish":
            parts.append(
                f"Jagratta: {brands} anni lo okate active ingredient ({mols}) undi. "
                f"Mottam scheduled load {total_str}{max_str}. "
                "Kalisi vesukune mundu dayachesi doctor or pharmacist tho confirm cheyandi."
            )
        elif style == "hinglish":
            parts.append(
                f"Savdhani: {brands} sabhi mein ek hi active molecule ({mols}) hai. "
                f"Kul scheduled dose {total_str}{max_str} ho rahi hai. "
                "Inhe ek saath lene se pehle kripya apne doctor or pharmacist se confirm karein."
            )
        elif style == "tanglish":
            parts.append(
                f"Kavanam: {brands} ellathilum ore active ingredient ({mols}) irukku. "
                f"Motha daily load {total_str}{max_str}. "
                "Onna eduthukkuradhukku munnaadi doctor or pharmacist kitta confirm pannunga."
            )
        elif effective_lang == "te":
            parts.append(
                f"హెచ్చరిక: {brands} అన్నింటిలో {mols} ఉంది. మొత్తం రోజువారీ మోతాదు {total_str}{max_str}. "
                "వీటిని కలిపి తీసుకునే ముందు డాక్టర్ లేదా ఫార్మసిస్ట్‌తో నిర్ధారించుకోండి."
            )
        elif effective_lang == "hi":
            parts.append(
                f"चेतावनी: {brands} में समान सक्रिय तत्व ({mols}) है। कुल दैनिक मात्रा {total_str}{max_str} है। "
                "इन्हें एक साथ लेने से पहले डॉक्टर या फार्मासिस्ट से सलाह लें।"
            )
        elif effective_lang == "ta":
            parts.append(
                f"எச்சரிக்கை: {brands} ஆகியவற்றில் {mols} உள்ளது. மொத்த தினசரி அளவு {total_str}{max_str}. "
                "இவற்றை ஒன்றாக எடுக்கும் முன் மருத்துவர் அல்லது மருந்தாளருடன் சரிபார்க்கவும்."
            )
        else:
            parts.append(
                f"Safety note: {brands} all contain {mols}. Total scheduled load is {total_str}{max_str}. "
                "Please confirm whether all overlapping brands are intended before taking them together."
            )

    if asking_strip and (mismatch_flags or session.strip_matches):
        for sm in session.strip_matches:
            if sm.status in ("STRENGTH_MISMATCH", "UNPRESCRIBED_STRIP", "EXPIRED_STRIP"):
                if style == "tenglish":
                    parts.append(f"Strip alert: {sm.message}")
                elif style == "hinglish":
                    parts.append(f"Strip chetavni: {sm.message}")
                else:
                    parts.append(f"Strip check: {sm.message}")

    if asking_timing and session.extracted_drugs:
        sched_lines: list[str] = []
        for d in session.extracted_drugs:
            if cited_drug_ids and d.id not in cited_drug_ids:
                continue
            if d.schedule.timing_bucket == "AS_NEEDED":
                sched_lines.append(f"{d.brand_name}: As Needed ({d.frequency_normalized or 'SOS'})")
            elif d.schedule.timing_bucket == "CONFIRM_TIMING":
                sched_lines.append(f"{d.brand_name}: Confirm timing with doctor or pharmacist")
            else:
                slots = []
                if d.schedule.morning:
                    slots.append("Morning")
                if d.schedule.afternoon:
                    slots.append("Afternoon")
                if d.schedule.night:
                    slots.append("Night")
                food = d.schedule.food_relation.replace("_", " ")
                sched_lines.append(f"{d.brand_name}: {' / '.join(slots)} ({food})")
        if sched_lines:
            parts.append("Schedule: " + "; ".join(sched_lines) + ".")

    if not parts:
        drug_names = ", ".join(d.brand_name for d in session.extracted_drugs) or "none extracted yet"
        if style == "tenglish":
            parts.append(f"Me prescription lo unna mandulu: {drug_names}. Prathi dose ni doctor or pharmacist tho verify cheyandi.")
        elif style == "hinglish":
            parts.append(f"Aapke prescription mein yeh dawayein hain: {drug_names}. Har dose ko doctor or pharmacist se verify karein.")
        else:
            parts.append(f"Medications on this session: {drug_names}.")
        if session.verification and session.verification.risk_flags:
            top = session.verification.risk_flags[0]
            if top.id not in cited_risk_ids:
                cited_risk_ids.append(top.id)
            for c in top.citations:
                _add_cite(c)
            parts.append(f"Top safety alert: {top.title}.")

    if not citations:
        _add_cite(
            RiskCitation(
                title="RxBridge Verified Session Context",
                url="https://open.fda.gov/apis/drug/label/",
                source="Deterministic FDC Engine",
            )
        )

    banner_line = _LOCALIZED_BANNER[effective_lang]
    raw_reply = " ".join(parts)
    if SAFETY_BANNER.lower() not in raw_reply.lower():
        raw_reply = f"{raw_reply} {banner_line}"
    reply = sanitize_non_diagnostic_text(raw_reply)

    return ChatResponse(
        session_id=session.session_id,
        language=lang,
        reply=reply,
        cited_risk_ids=cited_risk_ids,
        cited_drug_ids=cited_drug_ids,
        citations=citations,
        disclaimer=SAFETY_BANNER,
        mode="demo",
        tts_hint_lang=TTS_LANG_HINTS[effective_lang],
    )


async def answer_grounded_chat(
    session: SessionState,
    message: str,
    lang: LanguageCode,
    settings: Settings,
) -> ChatResponse:
    """Answer user questions strictly grounded to session state (INV-08, INV-02)."""
    fallback = _build_deterministic_reply(session, message, lang)
    if settings.mode != "live" or not settings.active_api_key:
        return fallback

    try:
        from google import genai  # type: ignore[import-untyped]
        from google.genai import types  # type: ignore[import-untyped]

        client = genai.Client(api_key=settings.active_api_key)
        sys_inst = build_system_instruction(session, lang)
        response = await asyncio.to_thread(
            client.models.generate_content,
            model=settings.gemini_model,
            contents=message,
            config=types.GenerateContentConfig(
                system_instruction=sys_inst,
                temperature=0.1,
            ),
        )
        text = sanitize_non_diagnostic_text((response.text or "").strip())
        if not text:
            return fallback
        if SAFETY_BANNER.lower() not in text.lower():
            text = f"{text} {SAFETY_BANNER}."
        return ChatResponse(
            session_id=session.session_id,
            language=lang,
            reply=text,
            cited_risk_ids=fallback.cited_risk_ids,
            cited_drug_ids=fallback.cited_drug_ids,
            citations=fallback.citations,
            disclaimer=SAFETY_BANNER,
            mode="live",
            tts_hint_lang=fallback.tts_hint_lang,
        )
    except Exception as exc:
        logger.warning("Live chat failed (%s); returning deterministic grounded reply.", type(exc).__name__)
        return fallback


def _is_leading_zero_pcm(chunk: bytes) -> bool:
    """Ignore empty or <= 4-byte leading all-zero 24kHz PCM chunks (gemini-live-api-dev best practice)."""
    return len(chunk) == 0 or (len(chunk) <= 4 and all(b == 0 for b in chunk))


async def _send_event(ws: WebSocket, event: VoiceServerEvent) -> None:
    await ws.send_text(event.model_dump_json(exclude_none=True))


async def handle_voice_websocket(
    ws: WebSocket,
    session: SessionState,
    lang: LanguageCode,
    settings: Settings,
) -> None:
    """Bidirectional Gemini Live API (gemini-live-1, v1beta) WS proxy with clean fallback (INV-07)."""
    await ws.accept()
    chat_endpoint = f"/api/chat/{session.session_id}"

    if settings.mode != "live" or not settings.active_api_key:
        await _send_event(
            ws,
            VoiceServerEvent(
                type="fallback_required",
                reason="GOOGLE_API_KEY not configured; using grounded text Q&A fallback.",
                chat_endpoint=chat_endpoint,
                language=lang,
            ),
        )
        await ws.close(code=1000)
        return

    try:
        from google import genai  # type: ignore[import-untyped]
        from google.genai import types  # type: ignore[import-untyped]

        # Always pin v1beta on the client for Gemini Live API.
        client = genai.Client(
            api_key=settings.active_api_key,
            http_options={"api_version": settings.gemini_api_version},
        )
        live_config = types.LiveConnectConfig(
            response_modalities=[types.Modality.AUDIO],
            output_audio_transcription=types.AudioTranscriptionConfig(),
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name="Fola")
                )
            ),
            system_instruction=build_system_instruction(session, lang),
        )

        async with client.aio.live.connect(
            model=settings.gemini_live_model, config=live_config
        ) as live_session:
            await _send_event(ws, VoiceServerEvent(type="ready", language=lang))

            first_audio_sent = False

            async def upstream_to_client() -> None:
                nonlocal first_audio_sent
                # Wrap session.receive() in while True because BidiGenerateContent ends per turn.
                while True:
                    async for response in live_session.receive():
                        sc = getattr(response, "server_content", None)
                        if not sc:
                            continue
                        model_turn = getattr(sc, "model_turn", None)
                        if model_turn and getattr(model_turn, "parts", None):
                            for part in model_turn.parts:
                                inline = getattr(part, "inline_data", None)
                                if inline and getattr(inline, "data", None):
                                    pcm_bytes = inline.data
                                    if not first_audio_sent and _is_leading_zero_pcm(pcm_bytes):
                                        continue
                                    first_audio_sent = True
                                    await ws.send_bytes(pcm_bytes)
                        out_tr = getattr(sc, "output_transcription", None)
                        if out_tr and getattr(out_tr, "text", None):
                            await _send_event(
                                ws,
                                VoiceServerEvent(
                                    type="model_transcript",
                                    text=sanitize_non_diagnostic_text(out_tr.text),
                                    language=lang,
                                ),
                            )
                        if getattr(sc, "turn_complete", False):
                            await _send_event(ws, VoiceServerEvent(type="turn_complete", language=lang))

            async def client_to_upstream() -> None:
                while True:
                    msg = await ws.receive()
                    if msg.get("type") == "websocket.disconnect":
                        break
                    if msg.get("bytes") is not None:
                        pcm = msg["bytes"]
                        if pcm:
                            await live_session.send_realtime_input(
                                audio=types.Blob(data=pcm, mime_type="audio/pcm;rate=16000")
                            )
                    elif msg.get("text") is not None:
                        try:
                            ctrl = json.loads(msg["text"])
                        except json.JSONDecodeError:
                            continue
                        ctype = ctrl.get("type")
                        if ctype == "text_turn" and ctrl.get("text"):
                            await live_session.send_realtime_input(text=str(ctrl["text"]))
                        elif ctype == "end_turn":
                            await live_session.send_realtime_input(audio_stream_end=True)
                        elif ctype == "ping":
                            await _send_event(ws, VoiceServerEvent(type="ready", language=lang))

            recv_task = asyncio.create_task(upstream_to_client())
            send_task = asyncio.create_task(client_to_upstream())
            try:
                done, pending = await asyncio.wait(
                    {recv_task, send_task}, return_when=asyncio.FIRST_COMPLETED
                )
                for t in pending:
                    t.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await t
                for t in done:
                    exc = t.exception()
                    if exc and not isinstance(exc, WebSocketDisconnect):
                        raise exc
            finally:
                # Immediate teardown on disconnect prevents billed idle streams.
                for t in (recv_task, send_task):
                    if not t.done():
                        t.cancel()
                        with contextlib.suppress(asyncio.CancelledError):
                            await t

    except WebSocketDisconnect:
        return
    except Exception as exc:
        logger.warning("Gemini Live WS failed (%s); emitting fallback_required.", type(exc).__name__)
        with contextlib.suppress(Exception):
            await _send_event(
                ws,
                VoiceServerEvent(
                    type="fallback_required",
                    reason=f"Live voice unavailable ({type(exc).__name__}); using grounded text Q&A fallback.",
                    chat_endpoint=chat_endpoint,
                    language=lang,
                ),
            )
            await ws.close(code=1000)

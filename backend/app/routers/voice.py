"""Grounded multilingual chat endpoint and Gemini Live WebSocket proxy."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request, WebSocket
from fastapi.responses import JSONResponse, Response

from app.config import Settings, get_settings
from app.rate_limit import extract_client_ip, rate_limiter
from app.schemas import ChatRequest, ChatResponse, LanguageCode, TtsRequest, VoiceServerEvent
from app.services.errors import LiveUpstreamError
from app.services.live_voice import (
    answer_grounded_chat,
    handle_voice_websocket,
    synthesize_speech_wav,
)
from app.storage import get_store

router = APIRouter(tags=["Voice & Chat"])


@router.post("/api/chat/{session_id}", response_model=ChatResponse)
async def chat_with_care_plan(
    session_id: str,
    payload: ChatRequest,
    request: Request,
    settings: Settings = Depends(get_settings),
) -> ChatResponse | JSONResponse:
    """Grounded multilingual Q&A fallback supporting en, te, hi, ta, Tenglish, and Hinglish."""
    allowed, retry_after = rate_limiter.check(
        f"chat:{extract_client_ip(request)}", settings.rate_limit_per_minute
    )
    if not allowed:
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": str(retry_after)},
            content={"detail": "Too many chat requests. Please retry shortly.", "code": "RATE_LIMITED"},
        )
    store = get_store(settings)
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found or wiped.")
    try:
        return await answer_grounded_chat(
            session=session,
            message=payload.message,
            lang=payload.language,
            settings=settings,
        )
    except LiveUpstreamError as exc:
        return JSONResponse(
            status_code=503,
            content={"detail": exc.detail, "code": "UPSTREAM_AI_UNAVAILABLE", "retryable": exc.retryable},
        )


@router.post("/api/tts")
async def synthesize_tts(
    payload: TtsRequest,
    request: Request,
    settings: Settings = Depends(get_settings),
) -> Response:
    """Synthesize clear Gemini native-voice WAV audio for verified care-plan replies."""
    allowed, retry_after = rate_limiter.check(
        f"tts:{extract_client_ip(request)}", settings.rate_limit_per_minute
    )
    if not allowed:
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": str(retry_after)},
            content={"detail": "Too many voice synthesis requests. Please retry shortly.", "code": "RATE_LIMITED"},
        )
    wav_bytes = await synthesize_speech_wav(
        text=payload.text,
        lang=payload.language,
        settings=settings,
    )
    if not wav_bytes:
        return Response(status_code=204)
    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={"Cache-Control": "no-store"},
    )


@router.websocket("/ws/voice/{session_id}")
async def voice_websocket(
    websocket: WebSocket,
    session_id: str,
    lang: LanguageCode = Query(default="en"),
    settings: Settings = Depends(get_settings),
) -> None:
    """Bidirectional Gemini Live API WebSocket proxy (gemini-live-1, v1beta)."""
    allowed, _retry_after = rate_limiter.check(
        f"voice:{extract_client_ip(websocket)}", settings.rate_limit_per_minute
    )
    if not allowed:
        await websocket.accept()
        await websocket.send_text(
            VoiceServerEvent(
                type="fallback_required",
                reason="Rate limit reached for live voice; using grounded text Q&A fallback.",
                chat_endpoint=f"/api/chat/{session_id}",
                language=lang,
            ).model_dump_json(exclude_none=True)
        )
        await websocket.close(code=1000)
        return
    store = get_store(settings)
    session = store.get_session(session_id)
    if session is None:
        await websocket.accept()
        await websocket.send_text(
            VoiceServerEvent(
                type="error",
                reason="Session not found or wiped.",
                language=lang,
            ).model_dump_json(exclude_none=True)
        )
        await websocket.close(code=1008)
        return

    await handle_voice_websocket(
        ws=websocket,
        session=session,
        lang=lang,
        settings=settings,
    )

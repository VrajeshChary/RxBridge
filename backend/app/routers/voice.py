"""Grounded multilingual chat endpoint and Gemini Live WebSocket proxy."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket

from app.config import Settings, get_settings
from app.schemas import ChatRequest, ChatResponse, LanguageCode, VoiceServerEvent
from app.services.live_voice import answer_grounded_chat, handle_voice_websocket
from app.storage import get_store

router = APIRouter(tags=["Voice & Chat"])


@router.post("/api/chat/{session_id}", response_model=ChatResponse)
async def chat_with_care_plan(
    session_id: str,
    payload: ChatRequest,
    settings: Settings = Depends(get_settings),
) -> ChatResponse:
    """Grounded multilingual Q&A fallback supporting en, te, hi, ta, Tenglish, and Hinglish."""
    store = get_store(settings)
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found or wiped.")
    return await answer_grounded_chat(
        session=session,
        message=payload.message,
        lang=payload.language,
        settings=settings,
    )


@router.websocket("/ws/voice/{session_id}")
async def voice_websocket(
    websocket: WebSocket,
    session_id: str,
    lang: LanguageCode = Query(default="en"),
    settings: Settings = Depends(get_settings),
) -> None:
    """Bidirectional Gemini Live API WebSocket proxy (gemini-live-1, v1beta)."""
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

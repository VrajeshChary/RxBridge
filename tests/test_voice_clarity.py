"""Tests for native Indian voice selection, clear TTS endpoint, and offline fallback."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.services.live_voice import LANGUAGE_VOICES, build_system_instruction, select_voice_name


def test_select_voice_name_uses_native_studio_voices_not_fola() -> None:
    settings = Settings(google_api_key=None, gemini_api_key=None, gemini_live_voice=None)
    assert LANGUAGE_VOICES["en"] == "en-in-podcaster-11"
    assert LANGUAGE_VOICES["te"] == "te-in-advisor-3"
    assert LANGUAGE_VOICES["hi"] == "hi-in-csagent-4"
    assert LANGUAGE_VOICES["ta"] == "ta-in-advisor-4"
    assert LANGUAGE_VOICES["kn"] == "kn-in-tutor-1"
    assert LANGUAGE_VOICES["ml"] == "ml-in-podcaster-1"
    for lang in ("en", "te", "hi", "ta", "kn", "ml"):
        voice = select_voice_name(lang, settings)  # type: ignore[arg-type]
        assert voice != "Fola"
        assert voice == LANGUAGE_VOICES[lang]  # type: ignore[index]


def test_select_voice_name_respects_env_override() -> None:
    settings = Settings(google_api_key=None, gemini_api_key=None, gemini_live_voice="Kore")
    assert select_voice_name("te", settings) == "Kore"
    assert select_voice_name("hi", settings) == "Kore"


def test_system_instruction_includes_senior_clear_speech_rule() -> None:
    from app.services.extractor import build_demo_session

    settings = Settings(google_api_key=None, gemini_api_key=None)
    session = build_demo_session("scenario-a", settings=settings)
    inst = build_system_instruction(session, "en")
    assert "Pronounce units and medical shorthand in full words" in inst


def test_tts_endpoint_demo_returns_204_and_validates_payload() -> None:
    from app.config import get_settings

    demo_settings = Settings(_env_file=None, google_api_key=None, gemini_api_key=None)  # type: ignore[call-arg]
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: demo_settings
    try:
        client = TestClient(app)
        resp = client.post("/api/tts", json={"text": "Take Dolo 650 after food.", "language": "en"})
        assert resp.status_code == 204

        empty_resp = client.post("/api/tts", json={"text": "", "language": "en"})
        assert empty_resp.status_code == 422

        oversize_resp = client.post("/api/tts", json={"text": "a" * 1201, "language": "en"})
        assert oversize_resp.status_code == 422
    finally:
        app.dependency_overrides.clear()

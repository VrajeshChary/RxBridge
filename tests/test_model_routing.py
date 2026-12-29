"""Tests for role-based Gemini 4 model routing, thinking configs, and voice preservation."""

from __future__ import annotations

from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import create_app
from app.services.live_voice import LANGUAGE_VOICES
from app.services.verifier import thinking_config_for_model


class _FakeTypes:
    @staticmethod
    def ThinkingConfig(**kwargs):
        return SimpleNamespace(**kwargs)


def test_default_gemini_4_model_roster() -> None:
    settings = Settings(_env_file=None)
    assert settings.gemini_vision_model == "gemini-4-neon"
    assert settings.gemini_search_model == "gemini-4-carbon"
    assert settings.gemini_verify_model == "gemini-4-carbon"
    assert settings.effective_chat_model == "gemini-helium"
    assert settings.gemini_interactions_model == "gemini-helium"
    assert settings.gemini_live_model == "gemini-live-1"
    assert settings.gemini_tts_model == "gemini-3.8-flash-tts"


def test_env_model_overrides(monkeypatch) -> None:
    monkeypatch.setenv("GEMINI_VISION_MODEL", "gemini-4-carbon")
    monkeypatch.setenv("GEMINI_SEARCH_MODEL", "gemini-4-neon")
    monkeypatch.setenv("GEMINI_VERIFY_MODEL", "gemini-4-neon")
    monkeypatch.setenv("GEMINI_CHAT_MODEL", "gemini-4-neon")
    settings = Settings(_env_file=None)
    assert settings.gemini_vision_model == "gemini-4-carbon"
    assert settings.gemini_search_model == "gemini-4-neon"
    assert settings.gemini_verify_model == "gemini-4-neon"
    assert settings.effective_chat_model == "gemini-4-neon"


def test_chat_model_falls_back_to_gemini_model(monkeypatch) -> None:
    monkeypatch.delenv("GEMINI_CHAT_MODEL", raising=False)
    monkeypatch.setenv("GEMINI_MODEL", "gemini-4-neon")
    settings = Settings(_env_file=None)
    assert settings.effective_chat_model == "gemini-4-neon"


def test_thinking_config_for_gemini_4_models() -> None:
    carbon_cfg = thinking_config_for_model("gemini-4-carbon", _FakeTypes)
    neon_cfg = thinking_config_for_model("gemini-4-neon", _FakeTypes)
    helium_cfg = thinking_config_for_model("gemini-helium", _FakeTypes)
    assert carbon_cfg.thinking_level == "low"
    assert neon_cfg.thinking_level == "low"
    assert helium_cfg.thinking_budget == 0


def test_health_endpoint_exposes_active_models() -> None:
    app = create_app()
    override = Settings(_env_file=None, google_api_key=None, gemini_api_key=None)
    app.dependency_overrides[get_settings] = lambda: override
    client = TestClient(app)
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["models"] == {
        "vision": "gemini-4-neon",
        "search": "gemini-4-carbon",
        "verify": "gemini-4-carbon",
        "chat": "gemini-helium",
        "live_voice": "gemini-live-1",
        "tts": "gemini-3.8-flash-tts",
    }


def test_native_indian_voices_preserved() -> None:
    assert LANGUAGE_VOICES == {
        "en": "en-in-podcaster-11",
        "te": "te-in-advisor-3",
        "hi": "hi-in-csagent-4",
        "ta": "ta-in-advisor-4",
        "kn": "kn-in-tutor-1",
        "ml": "ml-in-podcaster-1",
    }

"""Application configuration loaded from environment variables."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent
WORKSPACE_DIR = BACKEND_DIR.parent


class Settings(BaseSettings):
    """Typed runtime configuration with safe offline defaults."""

    model_config = SettingsConfigDict(
        env_file=str(WORKSPACE_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "RxBridge AI"
    app_version: str = "1.0.0"

    # Gemini API credentials & role-specific Gemini 4 model routing.
    google_api_key: str | None = Field(default=None)
    gemini_api_key: str | None = Field(default=None)
    gemini_model: str = Field(default="gemini-helium")
    gemini_vision_model: str = Field(default="gemini-4-neon")
    gemini_search_model: str = Field(default="gemini-4-carbon")
    gemini_verify_model: str = Field(default="gemini-4-carbon")
    gemini_chat_model: str | None = Field(default=None)
    gemini_live_model: str = Field(default="gemini-live-1")
    gemini_live_voice: str | None = Field(default=None)
    gemini_tts_model: str = Field(default="gemini-3.8-flash-tts")
    gemini_api_version: str = Field(default="v1beta")
    # Optional secondary live Gemini Interactions API key/model resilience path.
    gemini_interactions_api_key: str | None = Field(default=None)
    gemini_interactions_model: str = Field(default="gemini-helium")

    # Optional Google Cloud persistence.
    storage_mode: Literal["auto", "gcp", "local"] = Field(
        default="auto",
        validation_alias=AliasChoices("STORAGE_BACKEND"),
    )
    google_cloud_project: str | None = Field(default=None)
    gcs_bucket: str | None = Field(
        default=None,
        validation_alias=AliasChoices("GCS_BUCKET_NAME", "GCS_BUCKET"),
    )
    firestore_collection: str = Field(default="sessions")
    firestore_database: str = Field(
        default="(default)",
        validation_alias=AliasChoices("FIRESTORE_DATABASE"),
    )

    # Optional OpenFDA API key for higher rate limits.
    fda_api_key: str | None = Field(default=None)

    # Storage & upload guardrails.
    data_dir: Path = Field(default=BACKEND_DIR / "tmp_data")
    samples_dir: Path = Field(default=Path(__file__).resolve().parent / "assets" / "samples")
    frontend_dist_dir: Path = Field(
        default=WORKSPACE_DIR / "frontend" / "dist",
        validation_alias=AliasChoices("FRONTEND_DIST_DIR", "STATIC_DIR"),
    )
    ephemeral_ttl_seconds: int = Field(default=1800, ge=60)
    max_upload_bytes: int = Field(default=10 * 1024 * 1024, ge=1024)
    max_total_upload_bytes: int = Field(default=25 * 1024 * 1024, ge=1024)
    hitl_confidence_threshold: float = Field(default=0.85, ge=0.0, le=1.0)

    # Per-IP rate limiting for live Gemini endpoints (0 disables limiting).
    rate_limit_per_minute: int = Field(
        default=20,
        ge=0,
        validation_alias=AliasChoices("RATE_LIMIT_PER_MINUTE"),
    )

    # Networking & CORS (accepts JSON array or comma-separated string via ALLOWED_ORIGINS).
    cors_origins: str | list[str] = Field(
        default_factory=lambda: [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:8080",
            "http://127.0.0.1:8080",
            "https://rxbridge-ai-441597538998.asia-south1.run.app",
            "https://rxbridge-ai-5cdz7uoohq-el.a.run.app",
        ],
        validation_alias=AliasChoices("CORS_ORIGINS", "ALLOWED_ORIGINS"),
    )

    @field_validator("cors_origins", mode="after")
    @classmethod
    def _parse_cors_origins(cls, value: str | list[str]) -> list[str]:
        if isinstance(value, str):
            return [item.strip() for item in value.split(",") if item.strip()]
        return value

    @property
    def active_api_key(self) -> str | None:
        key = (self.google_api_key or self.gemini_api_key or "").strip()
        return key or None

    def sync_api_key_env(self) -> None:
        """Set GOOGLE_API_KEY when unset so google-adk sees the credential.

        Does not mirror back into GEMINI_API_KEY to avoid duplicate-env warnings.
        Never prints or logs the key value.
        """
        key = self.active_api_key
        if not key:
            return
        os.environ.setdefault("GOOGLE_API_KEY", key)

    @property
    def effective_chat_model(self) -> str:
        return (self.gemini_chat_model or self.gemini_model).strip() or "gemini-helium"

    @property
    def mode(self) -> Literal["live", "demo"]:
        return "live" if self.active_api_key else "demo"

    @property
    def storage_backend(self) -> Literal["firestore", "sqlite"]:
        if self.storage_mode == "local":
            return "sqlite"
        if self.storage_mode == "gcp":
            return "firestore"
        project = (self.google_cloud_project or "").strip()
        return "firestore" if project else "sqlite"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached runtime settings and synchronize API key env vars."""
    settings = Settings()
    settings.sync_api_key_env()
    return settings

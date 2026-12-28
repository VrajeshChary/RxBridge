"""Application configuration loaded from environment variables."""

from __future__ import annotations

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

    # Gemini API credentials (supports either env var name).
    google_api_key: str | None = Field(default=None)
    gemini_api_key: str | None = Field(default=None)
    gemini_model: str = Field(default="gemini-helium")
    gemini_live_model: str = Field(default="gemini-live-1")
    gemini_api_version: str = Field(default="v1beta")

    # Optional Google Cloud persistence.
    google_cloud_project: str | None = Field(default=None)
    gcs_bucket: str | None = Field(default=None)
    firestore_collection: str = Field(default="sessions")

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
    hitl_confidence_threshold: float = Field(default=0.85, ge=0.0, le=1.0)

    # Networking & CORS (accepts JSON array or comma-separated string via ALLOWED_ORIGINS).
    cors_origins: str | list[str] = Field(
        default_factory=lambda: [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:8080",
            "http://127.0.0.1:8080",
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

    @property
    def mode(self) -> Literal["live", "demo"]:
        return "live" if self.active_api_key else "demo"

    @property
    def storage_backend(self) -> Literal["firestore", "sqlite"]:
        project = (self.google_cloud_project or "").strip()
        return "firestore" if project else "sqlite"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached runtime settings."""
    return Settings()

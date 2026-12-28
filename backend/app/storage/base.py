"""Abstract session storage interface and safe filename/ID sanitizers."""

from __future__ import annotations

import re
import uuid
from abc import ABC, abstractmethod
from pathlib import Path

from app.schemas import SessionState

_SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+$")


def sanitize_session_id(session_id: str) -> str:
    """Reject path traversal or malformed session identifiers."""
    if not session_id or not _SAFE_SEGMENT_RE.match(session_id) or ".." in session_id:
        raise ValueError("Invalid session_id")
    return session_id


def sanitize_filename(filename: str) -> str:
    """Reject path traversal in stored filenames."""
    base = Path(filename).name
    if not base or not _SAFE_SEGMENT_RE.match(base) or ".." in base:
        raise ValueError("Invalid filename")
    return base


def build_stored_filename(original_name: str, fallback_ext: str = ".png") -> str:
    """Generate a collision-free UUID filename preserving a safe extension (never patient names)."""
    ext = Path(original_name or "").suffix.lower()
    if ext not in {".png", ".jpg", ".jpeg", ".webp", ".pdf"}:
        ext = fallback_ext
    return f"{uuid.uuid4().hex}{ext}"


class SessionStore(ABC):
    """Abstract storage interface for session state and uploaded assets."""

    @abstractmethod
    def save_session(self, session: SessionState) -> None:
        """Idempotently upsert a SessionState."""

    @abstractmethod
    def get_session(self, session_id: str) -> SessionState | None:
        """Return active SessionState or None if missing/wiped/expired."""

    @abstractmethod
    def save_file(
        self, session_id: str, filename: str, data: bytes, content_type: str
    ) -> str:
        """Persist uploaded bytes and return the API URL to retrieve them."""

    @abstractmethod
    def read_file(self, session_id: str, filename: str) -> tuple[bytes, str] | None:
        """Return (bytes, media_type) for a stored asset, or None if missing."""

    @abstractmethod
    def wipe_session(self, session_id: str) -> bool:
        """Immediately delete all stored assets and DB row (INV-10). Return True if existed."""

    @abstractmethod
    def cleanup_expired_ephemeral(self, ttl_seconds: int) -> int:
        """Delete ephemeral sessions older than ttl_seconds."""

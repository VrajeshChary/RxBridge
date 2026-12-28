"""Session and uploaded file storage with SQLite+local and Firestore+GCS backends."""

from __future__ import annotations

import contextlib
import logging
import mimetypes
import re
import shutil
import sqlite3
import threading
import time
import uuid
from abc import ABC, abstractmethod
from pathlib import Path

from app.config import Settings
from app.schemas import SessionState

logger = logging.getLogger("rxbridge.storage")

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
    """Generate a collision-free UUID filename preserving a safe extension."""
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


class SQLiteLocalStore(SessionStore):
    """SQLite database + local filesystem store under DATA_DIR."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = Path(data_dir).resolve()
        self.uploads_dir = self.data_dir / "uploads"
        self.db_path = self.data_dir / "rxbridge.db"
        self._lock = threading.RLock()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        return conn

    def _init_db(self) -> None:
        with self._lock, contextlib.closing(self._connect()) as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS sessions (
                    session_id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,
                    ephemeral INTEGER NOT NULL DEFAULT 0,
                    created_epoch REAL NOT NULL,
                    updated_epoch REAL NOT NULL,
                    payload_json TEXT NOT NULL
                )
                """
            )
            conn.commit()

    def save_session(self, session: SessionState) -> None:
        sid = sanitize_session_id(session.session_id)
        now = time.time()
        created_epoch = session.created_at.timestamp()
        payload = session.model_dump_json()
        with self._lock, contextlib.closing(self._connect()) as conn:
            conn.execute(
                """
                INSERT INTO sessions (session_id, status, ephemeral, created_epoch, updated_epoch, payload_json)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET
                    status=excluded.status,
                    ephemeral=excluded.ephemeral,
                    updated_epoch=excluded.updated_epoch,
                    payload_json=excluded.payload_json
                """,
                (sid, session.status, 1 if session.ephemeral else 0, created_epoch, now, payload),
            )
            conn.commit()

    def get_session(self, session_id: str) -> SessionState | None:
        try:
            sid = sanitize_session_id(session_id)
        except ValueError:
            return None
        with self._lock, contextlib.closing(self._connect()) as conn:
            row = conn.execute(
                "SELECT payload_json FROM sessions WHERE session_id = ?",
                (sid,),
            ).fetchone()
        if row is None:
            return None
        return SessionState.model_validate_json(row["payload_json"])

    def save_file(
        self, session_id: str, filename: str, data: bytes, content_type: str
    ) -> str:
        sid = sanitize_session_id(session_id)
        fname = sanitize_filename(filename)
        session_dir = (self.uploads_dir / sid).resolve()
        if self.uploads_dir not in session_dir.parents:
            raise ValueError("Invalid upload path")
        session_dir.mkdir(parents=True, exist_ok=True)

        target = (session_dir / fname).resolve()
        if session_dir not in target.parents:
            raise ValueError("Invalid target file path")

        # Atomic write: write temp file then replace.
        tmp_path = session_dir / f".{fname}.{uuid.uuid4().hex}.tmp"
        with open(tmp_path, "wb") as fh:
            fh.write(data)
            fh.flush()
        tmp_path.replace(target)
        return f"/api/uploads/{sid}/{fname}"

    def read_file(self, session_id: str, filename: str) -> tuple[bytes, str] | None:
        try:
            sid = sanitize_session_id(session_id)
            fname = sanitize_filename(filename)
        except ValueError:
            return None
        session_dir = (self.uploads_dir / sid).resolve()
        target = (session_dir / fname).resolve()
        if self.uploads_dir not in session_dir.parents or session_dir not in target.parents:
            return None
        if not target.is_file():
            return None
        media_type, _ = mimetypes.guess_type(str(target))
        return target.read_bytes(), media_type or "application/octet-stream"

    def wipe_session(self, session_id: str) -> bool:
        try:
            sid = sanitize_session_id(session_id)
        except ValueError:
            return False

        existed = False
        with self._lock, contextlib.closing(self._connect()) as conn:
            cur = conn.execute("DELETE FROM sessions WHERE session_id = ?", (sid,))
            existed = cur.rowcount > 0
            conn.commit()

        session_dir = (self.uploads_dir / sid).resolve()
        if self.uploads_dir in session_dir.parents and session_dir.exists():
            shutil.rmtree(session_dir, ignore_errors=True)
            existed = True
        return existed

    def cleanup_expired_ephemeral(self, ttl_seconds: int) -> int:
        cutoff = time.time() - ttl_seconds
        with self._lock, contextlib.closing(self._connect()) as conn:
            rows = conn.execute(
                "SELECT session_id FROM sessions WHERE ephemeral = 1 AND created_epoch < ?",
                (cutoff,),
            ).fetchall()
        wiped = 0
        for row in rows:
            if self.wipe_session(row["session_id"]):
                wiped += 1
        return wiped


class FirestoreGCSStore(SessionStore):
    """Cloud Firestore + GCS store activated when GOOGLE_CLOUD_PROJECT is set.

    Cloud SDK imports are kept lazy so offline environments without GCP packages
    never fail at import time.
    """

    def __init__(self, project_id: str, bucket_name: str | None, collection: str) -> None:
        from google.cloud import firestore  # type: ignore[import-untyped]
        from google.cloud import storage  # type: ignore[import-untyped]

        self.project_id = project_id
        self.bucket_name = bucket_name or f"{project_id}-rxbridge-uploads"
        self.collection = collection
        self._db = firestore.Client(project=project_id)
        self._gcs = storage.Client(project=project_id)
        self._bucket = self._gcs.bucket(self.bucket_name)

    def save_session(self, session: SessionState) -> None:
        sid = sanitize_session_id(session.session_id)
        doc = {
            "session_id": sid,
            "status": session.status,
            "ephemeral": session.ephemeral,
            "created_epoch": session.created_at.timestamp(),
            "updated_epoch": time.time(),
            "payload_json": session.model_dump_json(),
        }
        self._db.collection(self.collection).document(sid).set(doc)

    def get_session(self, session_id: str) -> SessionState | None:
        try:
            sid = sanitize_session_id(session_id)
        except ValueError:
            return None
        snap = self._db.collection(self.collection).document(sid).get()
        if not snap.exists:
            return None
        data = snap.to_dict() or {}
        raw = data.get("payload_json")
        if not raw:
            return None
        return SessionState.model_validate_json(raw)

    def save_file(
        self, session_id: str, filename: str, data: bytes, content_type: str
    ) -> str:
        sid = sanitize_session_id(session_id)
        fname = sanitize_filename(filename)
        blob = self._bucket.blob(f"sessions/{sid}/{fname}")
        blob.upload_from_string(data, content_type=content_type)
        return f"/api/uploads/{sid}/{fname}"

    def read_file(self, session_id: str, filename: str) -> tuple[bytes, str] | None:
        try:
            sid = sanitize_session_id(session_id)
            fname = sanitize_filename(filename)
        except ValueError:
            return None
        blob = self._bucket.blob(f"sessions/{sid}/{fname}")
        if not blob.exists():
            return None
        data = blob.download_as_bytes()
        media_type = blob.content_type or mimetypes.guess_type(fname)[0] or "application/octet-stream"
        return data, media_type

    def wipe_session(self, session_id: str) -> bool:
        try:
            sid = sanitize_session_id(session_id)
        except ValueError:
            return False
        doc_ref = self._db.collection(self.collection).document(sid)
        existed = doc_ref.get().exists
        if existed:
            doc_ref.delete()
        prefix = f"sessions/{sid}/"
        for blob in self._gcs.list_blobs(self.bucket_name, prefix=prefix):
            blob.delete()
            existed = True
        return existed

    def cleanup_expired_ephemeral(self, ttl_seconds: int) -> int:
        cutoff = time.time() - ttl_seconds
        query = (
            self._db.collection(self.collection)
            .where("ephemeral", "==", True)
            .where("created_epoch", "<", cutoff)
        )
        wiped = 0
        for snap in query.stream():
            if self.wipe_session(snap.id):
                wiped += 1
        return wiped


_store_instance: SessionStore | None = None
_store_lock = threading.Lock()


def create_store(settings: Settings) -> SessionStore:
    """Create the configured storage backend with safe fallback logging."""
    if settings.storage_backend == "firestore" and settings.google_cloud_project:
        try:
            store = FirestoreGCSStore(
                project_id=settings.google_cloud_project,
                bucket_name=settings.gcs_bucket,
                collection=settings.firestore_collection,
            )
            logger.info("Initialized Firestore+GCS storage backend.")
            return store
        except Exception as exc:
            logger.warning(
                "Firestore+GCS initialization failed (%s); falling back to SQLite+local.",
                type(exc).__name__,
            )
    return SQLiteLocalStore(data_dir=settings.data_dir)


def get_store(settings: Settings) -> SessionStore:
    """Return process-wide SessionStore singleton."""
    global _store_instance
    if _store_instance is None:
        with _store_lock:
            if _store_instance is None:
                _store_instance = create_store(settings)
    return _store_instance

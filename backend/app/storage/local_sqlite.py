"""SQLite database + local filesystem store under DATA_DIR."""

from __future__ import annotations

import contextlib
import mimetypes
import shutil
import sqlite3
import threading
import time
import uuid
from pathlib import Path

from app.schemas import SessionState
from app.storage.base import SessionStore, sanitize_filename, sanitize_session_id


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

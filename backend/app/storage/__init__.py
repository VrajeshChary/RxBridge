"""Pluggable session storage package (SQLite+local default, Firestore+GCS in GCP mode)."""

from __future__ import annotations

import logging
import threading

from app.config import Settings
from app.storage.base import (
    SessionStore,
    build_stored_filename,
    sanitize_filename,
    sanitize_session_id,
)
from app.storage.gcp_firestore_gcs import FirestoreGCSStore
from app.storage.local_sqlite import SQLiteLocalStore

logger = logging.getLogger("rxbridge.storage")

_store_instance: SessionStore | None = None
_store_lock = threading.Lock()


def create_store(settings: Settings) -> SessionStore:
    """Create the configured storage backend with safe fallback logging."""
    if settings.storage_backend == "firestore":
        try:
            store = FirestoreGCSStore(
                project_id=settings.google_cloud_project,
                bucket_name=settings.gcs_bucket,
                collection=settings.firestore_collection,
                database=settings.firestore_database,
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


def reset_store() -> None:
    """Clear the cached SessionStore singleton (intended for tests)."""
    global _store_instance
    with _store_lock:
        _store_instance = None


__all__ = [
    "FirestoreGCSStore",
    "SQLiteLocalStore",
    "SessionStore",
    "build_stored_filename",
    "create_store",
    "get_store",
    "reset_store",
    "sanitize_filename",
    "sanitize_session_id",
]

"""Cloud Firestore Native (asia-south1) + GCS object store with 24h TTL & hard wipe."""

from __future__ import annotations

import mimetypes
import time
from datetime import timedelta, timezone

from app.schemas import SessionState
from app.storage.base import SessionStore, sanitize_filename, sanitize_session_id


class FirestoreGCSStore(SessionStore):
    """Cloud Firestore + GCS store activated when STORAGE_BACKEND=gcp or GOOGLE_CLOUD_PROJECT is set.

    Cloud SDK imports are kept lazy so offline environments without GCP packages
    never fail at import time.
    """

    def __init__(
        self,
        project_id: str | None = None,
        bucket_name: str | None = None,
        collection: str = "sessions",
        database: str = "(default)",
    ) -> None:
        from google.cloud import firestore  # type: ignore[import-untyped]
        from google.cloud import storage  # type: ignore[import-untyped]

        self.project_id = project_id
        self.database = database or "(default)"
        self.bucket_name = bucket_name or (
            f"{project_id}-rxbridge-uploads" if project_id else "rxbridge-uploads"
        )
        self.collection = collection
        try:
            self._db = firestore.Client(project=project_id, database=self.database)
        except TypeError:
            self._db = firestore.Client(project=project_id)
        self._gcs = storage.Client(project=project_id)
        self._bucket = self._gcs.bucket(self.bucket_name)

    def save_session(self, session: SessionState) -> None:
        sid = sanitize_session_id(session.session_id)
        created_utc = session.created_at
        if created_utc.tzinfo is None:
            created_utc = created_utc.replace(tzinfo=timezone.utc)
        expires_at = created_utc + timedelta(seconds=86400)
        doc = {
            "session_id": sid,
            "status": session.status,
            "ephemeral": session.ephemeral,
            "created_epoch": created_utc.timestamp(),
            "updated_epoch": time.time(),
            "ttl_expires_at": expires_at,
            "expire_at": expires_at,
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

    def _delete_subcollections(self, doc_ref: object) -> None:
        collections_fn = getattr(doc_ref, "collections", None)
        if not callable(collections_fn):
            return
        for subcol in collections_fn():
            for subdoc in subcol.stream():
                try:
                    subdoc.reference.delete()
                except Exception as exc:
                    if type(exc).__name__ != "NotFound":
                        raise

    def wipe_session(self, session_id: str) -> bool:
        try:
            sid = sanitize_session_id(session_id)
        except ValueError:
            return False
        doc_ref = self._db.collection(self.collection).document(sid)
        existed = False
        try:
            existed = bool(doc_ref.get().exists)
            self._delete_subcollections(doc_ref)
            if existed:
                doc_ref.delete()
        except Exception as exc:
            if type(exc).__name__ != "NotFound":
                raise
        prefix = f"sessions/{sid}/"
        for blob in self._gcs.list_blobs(self.bucket_name, prefix=prefix):
            try:
                blob.delete()
                existed = True
            except Exception as exc:
                if type(exc).__name__ != "NotFound":
                    raise
        return existed

    def cleanup_expired_ephemeral(self, ttl_seconds: int) -> int:
        cutoff = time.time() - ttl_seconds
        # Single-field inequality avoids requiring a Firestore composite index.
        query = self._db.collection(self.collection).where("created_epoch", "<", cutoff)
        wiped = 0
        for snap in query.stream():
            if (snap.to_dict() or {}).get("ephemeral") is True:
                if self.wipe_session(snap.id):
                    wiped += 1
        return wiped

"""RxBridge AI FastAPI application entrypoint."""

from __future__ import annotations

import json
import logging
import time
import uuid
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.routers import demo, prescriptions, voice
from app.schemas import HealthResponse
from app.services.live_voice import shutdown_active_voice_sockets
from app.services.safety_validator import redact_secrets
from app.services.sample_assets import get_sample_boxes
from app.storage import get_store


class _JsonLogFormatter(logging.Formatter):
    """Structured JSON log formatter emitting Cloud Logging severity and zero PII/secrets."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "severity": record.levelname,
            "level": record.levelname,
            "logger": record.name,
            "message": redact_secrets(record.getMessage()),
        }
        for key in ("request_id", "endpoint", "status_code", "latency_ms", "mode"):
            val = getattr(record, key, None)
            if val is not None:
                payload[key] = val
        return json.dumps(payload, ensure_ascii=True)


def _configure_logging() -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(_JsonLogFormatter())
    root = logging.getLogger("rxbridge")
    if not root.handlers:
        root.addHandler(handler)
    root.setLevel(logging.INFO)
    root.propagate = False
    logging.getLogger("google_genai._api_client").setLevel(logging.WARNING)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    _configure_logging()
    settings = get_settings()
    settings.sync_api_key_env()
    # Uses pre-generated build-time PNGs when present, avoiding cold-start re-encoding.
    get_sample_boxes(settings.samples_dir)
    store = get_store(settings)
    try:
        cleaned = store.cleanup_expired_ephemeral(settings.ephemeral_ttl_seconds)
        if cleaned:
            logging.getLogger("rxbridge.startup").info("Cleaned %d expired ephemeral sessions.", cleaned)
    except Exception:
        pass
    logging.getLogger("rxbridge.startup").info(
        "RxBridge AI started mode=%s storage=%s version=%s vision=%s search=%s verify=%s chat=%s live=%s tts=%s",
        settings.mode,
        settings.storage_backend,
        settings.app_version,
        settings.gemini_vision_model,
        settings.gemini_search_model,
        settings.gemini_verify_model,
        settings.effective_chat_model,
        settings.gemini_live_model,
        settings.gemini_tts_model,
    )
    yield
    await shutdown_active_voice_sockets()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="RxBridge AI API",
        version=settings.app_version,
        description=(
            "Grounded prescription extraction, HITL safety verification, blister-strip cross-matching, "
            "ABDM-ready FHIR R4 export, and multilingual voice guidance."
        ),
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Accept"],
    )

    _csp = (
        "default-src 'self'; "
        "img-src 'self' data: blob:; "
        "media-src 'self' blob: data:; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "connect-src 'self' ws: wss:; "
        "script-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'self'"
    )

    access_logger = logging.getLogger("rxbridge.access")

    @app.middleware("http")
    async def security_and_access_middleware(request: Request, call_next):
        req_id = (request.headers.get("x-request-id") or "").strip()[:64] or uuid.uuid4().hex[:16]
        t0 = time.perf_counter()
        response = await call_next(request)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        response.headers.setdefault("X-Request-ID", req_id)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault(
            "Permissions-Policy", "camera=(self), microphone=(self), geolocation=()"
        )
        if not request.url.path.startswith(("/docs", "/redoc", "/openapi.json")):
            response.headers.setdefault("Content-Security-Policy", _csp)

        # Structured access log with zero query strings, request bodies, OCR text, or PII.
        access_logger.info(
            "http_request",
            extra={
                "request_id": req_id,
                "endpoint": f"{request.method} {request.url.path}",
                "status_code": response.status_code,
                "latency_ms": latency_ms,
                "mode": settings.mode,
            },
        )
        return response

    def _health_payload() -> HealthResponse:
        return HealthResponse(
            status="ok",
            mode=settings.mode,
            storage=settings.storage_backend,
            version=settings.app_version,
            gemini_mode=settings.mode,
            storage_backend="gcp" if settings.storage_backend == "firestore" else "local",
            models={
                "vision": settings.gemini_vision_model,
                "search": settings.gemini_search_model,
                "verify": settings.gemini_verify_model,
                "chat": settings.effective_chat_model,
                "live_voice": settings.gemini_live_model,
                "tts": settings.gemini_tts_model,
            },
        )

    @app.get("/healthz", response_model=HealthResponse, tags=["Health"])
    async def healthz() -> HealthResponse:
        return _health_payload()

    @app.get("/health", response_model=HealthResponse, tags=["Health"])
    async def health() -> HealthResponse:
        return _health_payload()

    @app.get("/favicon.ico", include_in_schema=False)
    async def favicon() -> Response:
        return Response(status_code=204)

    app.include_router(demo.router)
    app.include_router(prescriptions.router)
    app.include_router(voice.router)

    # Serve built Vite SPA when frontend/dist exists (single-container Cloud Run mode).
    dist_dir = settings.frontend_dist_dir
    if dist_dir.is_dir():
        assets_dir = dist_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="spa-assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def spa_fallback(full_path: str):
            if full_path.startswith(("api/", "ws/", "health", "docs", "openapi.json", "redoc")):
                return JSONResponse(status_code=404, content={"detail": "Not found."})
            candidate = (dist_dir / full_path).resolve()
            if dist_dir.resolve() in candidate.parents and candidate.is_file():
                return FileResponse(str(candidate))
            index_file = dist_dir / "index.html"
            if index_file.is_file():
                return FileResponse(str(index_file))
            return JSONResponse(status_code=404, content={"detail": "Frontend build not found."})

    return app


app = create_app()

"""RxBridge AI FastAPI application entrypoint."""

from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.routers import demo, prescriptions, voice
from app.schemas import HealthResponse
from app.services.sample_assets import ensure_sample_assets
from app.storage import get_store


class _JsonLogFormatter(logging.Formatter):
    """Structured JSON log formatter emitting zero PII or secrets."""

    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        return json.dumps(payload, ensure_ascii=True)


def _configure_logging() -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(_JsonLogFormatter())
    root = logging.getLogger("rxbridge")
    if not root.handlers:
        root.addHandler(handler)
    root.setLevel(logging.INFO)
    root.propagate = False


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    _configure_logging()
    settings = get_settings()
    ensure_sample_assets(settings.samples_dir)
    store = get_store(settings)
    try:
        cleaned = store.cleanup_expired_ephemeral(settings.ephemeral_ttl_seconds)
        if cleaned:
            logging.getLogger("rxbridge.startup").info("Cleaned %d expired ephemeral sessions.", cleaned)
    except Exception:
        pass
    logging.getLogger("rxbridge.startup").info(
        "RxBridge AI started mode=%s storage=%s version=%s",
        settings.mode,
        settings.storage_backend,
        settings.app_version,
    )
    yield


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
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/healthz", response_model=HealthResponse, tags=["Health"])
    async def healthz() -> HealthResponse:
        return HealthResponse(
            status="ok",
            mode=settings.mode,
            storage=settings.storage_backend,
            version=settings.app_version,
        )

    @app.get("/health", response_model=HealthResponse, tags=["Health"])
    async def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            mode=settings.mode,
            storage=settings.storage_backend,
            version=settings.app_version,
        )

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

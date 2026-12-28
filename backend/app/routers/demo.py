"""Demo scenario and sample asset endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse

from app.config import Settings, get_settings
from app.schemas import DemoScenarioListResponse, ScenarioId, SessionState
from app.services.extractor import build_demo_session, get_demo_scenarios
from app.services.sample_assets import SAMPLE_FILENAMES, ensure_sample_assets
from app.storage import get_store, sanitize_filename

router = APIRouter(tags=["Demo"])

_ALLOWED_SAMPLES = set(SAMPLE_FILENAMES.values())


@router.get("/api/demo/scenarios", response_model=DemoScenarioListResponse)
async def list_demo_scenarios() -> DemoScenarioListResponse:
    """List the three deterministic Judge Demo scenarios."""
    return DemoScenarioListResponse(scenarios=get_demo_scenarios())


@router.post("/api/demo/{scenario_id}", response_model=SessionState)
async def start_demo_scenario(
    scenario_id: str,
    ephemeral: bool = Query(default=False),
    settings: Settings = Depends(get_settings),
) -> SessionState:
    """Create and persist a deterministic pre-extracted SessionState."""
    if scenario_id not in ("scenario-a", "scenario-b", "scenario-c"):
        raise HTTPException(
            status_code=404,
            detail=f"Unknown demo scenario: {scenario_id}",
        )
    typed_id: ScenarioId = scenario_id  # type: ignore[assignment]
    session = build_demo_session(typed_id, settings=settings, ephemeral=ephemeral)
    store = get_store(settings)
    store.save_session(session)
    return session


@router.get("/api/samples/{filename}")
async def get_sample_asset(
    filename: str,
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    """Serve a generated deterministic sample prescription or blister-strip image."""
    try:
        safe_name = sanitize_filename(filename)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="Sample asset not found.") from exc

    if safe_name not in _ALLOWED_SAMPLES:
        raise HTTPException(status_code=404, detail="Sample asset not found.")

    target = settings.samples_dir / safe_name
    if not target.is_file():
        ensure_sample_assets(settings.samples_dir)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Sample asset not found.")

    media_type = "image/svg+xml" if safe_name.endswith(".svg") else "image/png"
    return FileResponse(path=str(target), media_type=media_type)

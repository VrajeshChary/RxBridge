"""Prescription extraction, blister-strip upload, HITL gate, FHIR export, and zero-retention purge."""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import JSONResponse

from app.config import Settings, get_settings
from app.schemas import (
    SAFETY_BANNER,
    ConfirmRequest,
    FhirBundle,
    HitlGateError,
    NotVerifiedError,
    QualityCheck,
    QualityRejectError,
    SessionState,
    WipeResponse,
)
from app.services.extractor import (
    compute_unconfirmed_ids,
    extract_from_uploads,
    extract_strips_only,
)
from app.services.fhir import build_fhir_bundle
from app.services.image_preflight import QualityRejectException, validate_upload
from app.services.verifier import verify_regimen
from app.storage import build_stored_filename, get_store

logger = logging.getLogger("rxbridge.prescriptions")

router = APIRouter(tags=["Prescriptions"])


def _quality_reject_response(exc: QualityRejectException) -> JSONResponse:
    body = QualityRejectError(
        detail=exc.detail,
        quality_check=exc.quality_check,
        retake_prompt=exc.retake_prompt,
    )
    return JSONResponse(status_code=422, content=body.model_dump(mode="json"))


@router.get("/api/uploads/{session_id}/{filename}")
async def get_uploaded_asset(
    session_id: str,
    filename: str,
    settings: Settings = Depends(get_settings),
) -> Response:
    """Serve an uploaded prescription or strip file while the session is active (INV-10)."""
    store = get_store(settings)
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="Session or asset not found.")
    result = store.read_file(session_id, filename)
    if result is None:
        raise HTTPException(status_code=404, detail="Asset not found.")
    data, media_type = result
    return Response(content=data, media_type=media_type)


@router.post("/api/prescriptions/extract", response_model=SessionState)
async def extract_prescription(
    files: list[UploadFile] = File(...),
    strip_files: list[UploadFile] | None = File(default=None),
    ephemeral: bool = Form(default=False),
    settings: Settings = Depends(get_settings),
) -> SessionState | JSONResponse:
    """Upload Rx images/PDFs (+ optional strips) with INV-04 preflight and INV-06 dedup."""
    if not files:
        qc = QualityCheck(
            passed=False,
            is_blurry=False,
            resolution_ok=False,
            issues=["No prescription files were provided."],
            retake_prompt="Upload at least one clear prescription image or PDF.",
        )
        return _quality_reject_response(
            QualityRejectException("No prescription files were provided.", qc)
        )

    validated_rx = []
    combined_qc: QualityCheck | None = None
    for upload in files:
        raw_bytes = await upload.read()
        try:
            v_up, qc = validate_upload(
                upload.filename or "prescription.png",
                raw_bytes,
                settings.max_upload_bytes,
            )
            validated_rx.append(v_up)
            if combined_qc is None:
                combined_qc = qc
        except QualityRejectException as exc:
            # Zero drugs hallucinated, nothing persisted on INV-04 reject.
            return _quality_reject_response(exc)

    validated_strips = []
    for s_upload in (strip_files or []):
        if not s_upload or not (s_upload.filename or "").strip():
            continue
        raw_bytes = await s_upload.read()
        if not raw_bytes:
            continue
        try:
            v_st, _ = validate_upload(
                s_upload.filename or "strip.png",
                raw_bytes,
                settings.max_upload_bytes,
            )
            validated_strips.append(v_st)
        except QualityRejectException as exc:
            return _quality_reject_response(exc)

    assert combined_qc is not None
    session_id = f"rx-{uuid.uuid4().hex[:12]}"
    store = get_store(settings)
    image_urls: list[str] = []
    strip_image_urls: list[str] = []

    for v in validated_rx:
        stored_name = build_stored_filename(v.filename, ".pdf" if v.content_type == "application/pdf" else ".png")
        image_urls.append(store.save_file(session_id, stored_name, v.data, v.content_type))

    for v in validated_strips:
        stored_name = build_stored_filename(v.filename, ".png")
        strip_image_urls.append(store.save_file(session_id, stored_name, v.data, v.content_type))

    drugs, strip_items, dedup_summary, active_mode = await extract_from_uploads(
        uploads=validated_rx,
        strip_uploads=validated_strips,
        image_urls=image_urls,
        strip_image_urls=strip_image_urls,
        quality_check=combined_qc,
        settings=settings,
    )
    unconfirmed = compute_unconfirmed_ids(drugs, settings.hitl_confidence_threshold)

    session = SessionState(
        session_id=session_id,
        status="EXTRACTED",
        mode="live" if active_mode == "live" else "demo",
        ephemeral=ephemeral,
        created_at=datetime.now(timezone.utc),
        disclaimer=SAFETY_BANNER,
        image_urls=image_urls,
        strip_image_urls=strip_image_urls,
        quality_check=combined_qc,
        dedup_summary=dedup_summary,
        extracted_drugs=drugs,
        strip_items=strip_items,
        unconfirmed_item_ids=unconfirmed,
    )
    store.save_session(session)
    logger.info("session_extracted id=%s pages=%d drugs=%d mode=%s", session_id, dedup_summary.pages_processed, len(drugs), session.mode)
    return session


@router.post("/api/prescriptions/{session_id}/strips", response_model=SessionState)
async def upload_blister_strips(
    session_id: str,
    strip_files: list[UploadFile] = File(...),
    settings: Settings = Depends(get_settings),
) -> SessionState | JSONResponse:
    """Append blister-strip photos to an existing session and re-run strip matching if already verified."""
    store = get_store(settings)
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found or wiped.")

    validated_strips = []
    for s_upload in strip_files:
        raw_bytes = await s_upload.read()
        try:
            v_st, _ = validate_upload(
                s_upload.filename or "strip.png",
                raw_bytes,
                settings.max_upload_bytes,
            )
            validated_strips.append(v_st)
        except QualityRejectException as exc:
            return _quality_reject_response(exc)

    new_urls: list[str] = []
    for v in validated_strips:
        stored_name = build_stored_filename(v.filename, ".png")
        url = store.save_file(session_id, stored_name, v.data, v.content_type)
        new_urls.append(url)

    session.strip_image_urls.extend(new_urls)
    new_items = await extract_strips_only(validated_strips, new_urls, settings)
    session.strip_items.extend(new_items)

    if session.status == "VERIFIED":
        report, strip_matches, timeline = await verify_regimen(
            session.extracted_drugs, session.strip_items, settings
        )
        session.verification = report
        session.strip_matches = strip_matches
        session.schedule_timeline = timeline

    store.save_session(session)
    return session


@router.get("/api/prescriptions/{session_id}", response_model=SessionState)
async def get_prescription_session(
    session_id: str,
    settings: Settings = Depends(get_settings),
) -> SessionState:
    """Retrieve current SessionState or 404 if missing or wiped (INV-10)."""
    store = get_store(settings)
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found or wiped.")
    return session


@router.post("/api/prescriptions/{session_id}/confirm", response_model=SessionState)
async def confirm_prescription(
    session_id: str,
    payload: ConfirmRequest,
    settings: Settings = Depends(get_settings),
) -> SessionState | JSONResponse:
    """Enforce INV-01 HITL Hard Gate, then execute FDC decomposition and verification."""
    store = get_store(settings)
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found or wiped.")

    submitted_drugs = payload.drugs
    unconfirmed = compute_unconfirmed_ids(
        submitted_drugs, confidence_threshold=settings.hitl_confidence_threshold
    )
    if unconfirmed:
        # Keep session EXTRACTED and return exact HTTP 409 HitlGateError body.
        session.extracted_drugs = submitted_drugs
        session.unconfirmed_item_ids = unconfirmed
        store.save_session(session)
        gate_err = HitlGateError(
            detail="Confirm all low-confidence or incomplete medications before verification.",
            unconfirmed_item_ids=unconfirmed,
        )
        return JSONResponse(status_code=409, content=gate_err.model_dump(mode="json"))

    active_strips = (
        payload.strip_items if payload.strip_items is not None else session.strip_items
    )
    report, strip_matches, timeline = await verify_regimen(
        submitted_drugs, active_strips, settings
    )

    session.extracted_drugs = submitted_drugs
    session.strip_items = active_strips
    session.unconfirmed_item_ids = []
    session.verification = report
    session.strip_matches = strip_matches
    session.schedule_timeline = timeline
    session.status = "VERIFIED"
    session.confirmed_at = datetime.now(timezone.utc)
    store.save_session(session)
    logger.info(
        "session_verified id=%s drugs=%d risks=%d strip_matches=%d mode=%s",
        session_id,
        len(submitted_drugs),
        len(report.risk_flags),
        len(strip_matches),
        report.engine_mode,
    )
    return session


@router.get("/api/prescriptions/{session_id}/fhir", response_model=FhirBundle)
async def export_fhir_bundle(
    session_id: str,
    settings: Settings = Depends(get_settings),
) -> FhirBundle | JSONResponse:
    """Export ABDM-ready FHIR R4 Bundle after verification (INV-09)."""
    store = get_store(settings)
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found or wiped.")
    if session.status != "VERIFIED":
        err = NotVerifiedError(
            detail="Confirm and verify the prescription before exporting FHIR R4.",
        )
        return JSONResponse(status_code=409, content=err.model_dump(mode="json"))

    bundle = build_fhir_bundle(session)
    return JSONResponse(
        status_code=200,
        content=bundle.model_dump(mode="json", exclude_none=True),
        media_type="application/fhir+json",
    )


@router.delete("/api/prescriptions/{session_id}", response_model=WipeResponse)
async def wipe_prescription_session(
    session_id: str,
    settings: Settings = Depends(get_settings),
) -> WipeResponse:
    """Immediately delete stored images and database row (INV-10)."""
    store = get_store(settings)
    existed = store.wipe_session(session_id)
    if not existed:
        raise HTTPException(status_code=404, detail="Session not found.")
    logger.info("session_wiped id=%s", session_id)
    return WipeResponse(wiped=True, session_id=session_id)

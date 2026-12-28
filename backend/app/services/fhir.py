"""ABDM-ready FHIR R4 Bundle builder (INV-09)."""

from __future__ import annotations

from datetime import datetime, timezone

from app.schemas import (
    SAFETY_BANNER,
    ExtractedDrug,
    FhirBundle,
    FhirBundleEntry,
    FhirCoding,
    FhirDosageInstruction,
    FhirMedicationRequest,
    SessionState,
)


def _format_dosage_text(drug: ExtractedDrug) -> str:
    sched = drug.schedule
    form = (drug.dosage_form or "dose").lower()
    if sched.timing_bucket == "AS_NEEDED" or sched.as_needed:
        freq_lbl = drug.frequency_normalized or "SOS"
        return f"Take 1 {form} as needed ({freq_lbl}) after confirming dose limits"
    if sched.timing_bucket == "CONFIRM_TIMING":
        return f"Confirm timing with doctor or pharmacist ({drug.frequency_raw or 'timing unspecified'})"

    parts: list[str] = []
    if sched.morning > 0:
        parts.append(f"{sched.morning} {form} morning")
    if sched.afternoon > 0:
        parts.append(f"{sched.afternoon} {form} afternoon")
    if sched.night > 0:
        parts.append(f"{sched.night} {form} night")
    summary = ", ".join(parts) if parts else f"as directed ({drug.frequency_normalized or 'OD'})"
    if drug.frequency_normalized:
        summary += f" ({drug.frequency_normalized})"
    if sched.food_relation == "before_food":
        summary += ", before food"
    elif sched.food_relation == "after_food":
        summary += ", after food"
    elif sched.food_relation == "with_food":
        summary += ", with food"
    return summary


def build_fhir_bundle(session: SessionState) -> FhirBundle:
    """Construct a valid FHIR R4 Bundle (type: collection) of MedicationRequest entries."""
    timestamp = (session.confirmed_at or datetime.now(timezone.utc)).isoformat()
    entries: list[FhirBundleEntry] = []

    for drug in session.extracted_drugs:
        codings: list[dict[str, str]] = []
        for comp in drug.component_molecules:
            strength_str = ""
            if comp.strength_mg is not None:
                val = int(comp.strength_mg) if float(comp.strength_mg).is_integer() else comp.strength_mg
                strength_str = f" {val} {comp.unit or 'mg'}"
            codings.append(
                FhirCoding(
                    system="http://www.nlm.nih.gov/research/umls/rxnorm",
                    display=f"{comp.generic_molecule}{strength_str}".strip(),
                ).model_dump(exclude_none=True)
            )
        if not codings:
            codings.append(
                FhirCoding(
                    system="http://www.nlm.nih.gov/research/umls/rxnorm",
                    display=drug.brand_name,
                ).model_dump(exclude_none=True)
            )

        as_needed = bool(drug.schedule.as_needed or drug.schedule.timing_bucket == "AS_NEEDED")
        timing_obj: dict[str, object] = {}
        if drug.frequency_normalized and drug.frequency_normalized not in ("UNKNOWN", "SOS", "PRN"):
            freq_per_day = drug.schedule.morning + drug.schedule.afternoon + drug.schedule.night
            if freq_per_day > 0:
                timing_obj = {
                    "repeat": {
                        "frequency": freq_per_day,
                        "period": 1,
                        "periodUnit": "d",
                    },
                    "code": {"text": drug.frequency_normalized},
                }

        dosage = FhirDosageInstruction(
            text=_format_dosage_text(drug),
            asNeededBoolean=as_needed,
            timing=timing_obj or None,
        )

        notes: list[dict[str, str]] = [{"text": SAFETY_BANNER}]
        if session.verification:
            for rf in session.verification.risk_flags:
                if drug.id in rf.involved_drug_ids:
                    notes.append({"text": f"[{rf.severity}] {rf.title}: {rf.details}"})

        req_id = f"mr-{session.session_id}-{drug.id}"
        resource = FhirMedicationRequest(
            id=req_id,
            medicationCodeableConcept={
                "text": drug.brand_name,
                "coding": codings,
            },
            subject={"reference": "Patient/anonymous"},
            authoredOn=timestamp,
            dosageInstruction=[dosage],
            note=notes,
        )
        entries.append(
            FhirBundleEntry(
                fullUrl=f"urn:uuid:{req_id}",
                resource=resource,
            )
        )

    return FhirBundle(
        id=f"bundle-{session.session_id}",
        timestamp=timestamp,
        meta={
            "profile": [
                "https://nrces.in/ndhm/fhir/r4/StructureDefinition/DocumentBundle"
            ]
        },
        entry=entries,
    )

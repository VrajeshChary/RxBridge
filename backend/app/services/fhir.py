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
from app.services.safety_validator import sanitize_plain_text


def _format_dosage_text(drug: ExtractedDrug) -> str:
    sched = drug.schedule
    form = sanitize_plain_text(drug.dosage_form or "dose", max_chars=40).lower() or "dose"
    unit_note = f" ({sanitize_plain_text(drug.dose_unit, max_chars=24)})" if drug.dose_unit else ""
    lat_note = f" [{sanitize_plain_text(sched.eye_ear_laterality, max_chars=24)}]" if sched.eye_ear_laterality else ""

    if sched.timing_bucket == "TAPERING" or sched.taper_steps:
        steps = "; ".join(sanitize_plain_text(s, max_chars=120) for s in sched.taper_steps if s.strip())
        return f"Tapering regimen{unit_note}: {steps or 'follow clinician taper schedule'}"

    if sched.timing_bucket == "WEEKLY":
        day_note = f" ({sanitize_plain_text(sched.weekly_day_note, max_chars=80)})" if sched.weekly_day_note else ""
        return f"Take 1 {form}{unit_note} ONCE WEEKLY ONLY{day_note}{lat_note}"

    if sched.timing_bucket == "AS_NEEDED" or sched.as_needed:
        freq_lbl = sanitize_plain_text(drug.frequency_normalized or "SOS", max_chars=40)
        return f"Take 1 {form}{unit_note} as needed ({freq_lbl}){lat_note} after confirming dose limits"

    if sched.timing_bucket == "CONFIRM_TIMING":
        raw = sanitize_plain_text(drug.frequency_raw or "timing unspecified", max_chars=80)
        return f"Confirm timing with doctor or pharmacist ({raw}){lat_note}"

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
    summary += f"{unit_note}{lat_note}"
    if sched.food_relation == "before_food":
        summary += ", before food"
    elif sched.food_relation == "after_food":
        summary += ", after food"
    elif sched.food_relation == "with_food":
        summary += ", with food"
    return summary


def build_fhir_bundle(session: SessionState) -> FhirBundle:
    """Construct a valid FHIR R4 Bundle (type: collection) of ACTIVE MedicationRequest entries."""
    timestamp = (session.confirmed_at or datetime.now(timezone.utc)).isoformat()
    entries: list[FhirBundleEntry] = []

    for drug in session.extracted_drugs:
        # Exclude struck-through/cancelled medications from active FHIR orders.
        if drug.entry_status == "cancelled_on_rx":
            continue

        clean_brand = sanitize_plain_text(drug.brand_name, max_chars=120) or "Medication"
        codings: list[dict[str, str]] = []
        for comp in drug.component_molecules:
            clean_mol = sanitize_plain_text(comp.generic_molecule, max_chars=100)
            clean_unit = sanitize_plain_text(comp.unit or drug.dose_unit or "mg", max_chars=24)
            strength_str = ""
            if comp.strength_mg is not None:
                val = int(comp.strength_mg) if float(comp.strength_mg).is_integer() else comp.strength_mg
                strength_str = f" {val} {clean_unit}"
            codings.append(
                FhirCoding(
                    system="http://www.nlm.nih.gov/research/umls/rxnorm",
                    display=f"{clean_mol}{strength_str}".strip(),
                ).model_dump(exclude_none=True)
            )
        if not codings:
            codings.append(
                FhirCoding(
                    system="http://www.nlm.nih.gov/research/umls/rxnorm",
                    display=clean_brand,
                ).model_dump(exclude_none=True)
            )

        as_needed = bool(drug.schedule.as_needed or drug.schedule.timing_bucket == "AS_NEEDED")
        timing_obj: dict[str, object] = {}
        if drug.schedule.timing_bucket == "WEEKLY" or drug.frequency_normalized == "WEEKLY":
            timing_obj = {
                "repeat": {
                    "frequency": 1,
                    "period": 1,
                    "periodUnit": "wk",
                },
                "code": {"text": "WEEKLY"},
            }
        elif drug.schedule.timing_bucket == "TAPERING" or drug.frequency_normalized == "TAPERING":
            timing_obj = {
                "code": {"text": "TAPERING"},
            }
        elif drug.frequency_normalized and drug.frequency_normalized not in ("UNKNOWN", "SOS", "PRN"):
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
        if drug.schedule.weekly_day_note:
            notes.append({"text": f"Weekly schedule note: {sanitize_plain_text(drug.schedule.weekly_day_note, max_chars=200)}"})
        if drug.schedule.taper_steps:
            notes.append({"text": "Taper steps: " + "; ".join(sanitize_plain_text(s, max_chars=120) for s in drug.schedule.taper_steps)})
        if session.verification:
            for rf in session.verification.risk_flags:
                if drug.id in rf.involved_drug_ids:
                    notes.append({"text": sanitize_plain_text(f"[{rf.severity}] {rf.title}: {rf.details}", max_chars=400)})

        req_id = sanitize_plain_text(f"mr-{session.session_id}-{drug.id}", max_chars=128).replace(" ", "-")
        resource = FhirMedicationRequest(
            id=req_id,
            medicationCodeableConcept={
                "text": clean_brand,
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

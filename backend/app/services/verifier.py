"""Clinical verification engine: FDC decomposition (INV-03), strip matching, guardrails (INV-02), timeline."""

from __future__ import annotations

import asyncio
import logging
import re
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

import httpx

from app.config import Settings
from app.schemas import (
    SAFETY_BANNER,
    ExtractedDrug,
    GenericMapping,
    MoleculeLoad,
    RiskCitation,
    RiskFlag,
    RiskSeverity,
    ScheduleSlotItem,
    ScheduleTimeline,
    StripItem,
    StripMatch,
    VerificationReport,
)
from app.services.fdc_catalog import (
    ADULT_MAX_DAILY_MG,
    DDI_RULES,
    PARACETAMOL_CAUTION_MG,
    decompose_drug,
    display_molecule,
    lookup_fdc_entry,
    normalize_molecule,
    normalize_token,
    parse_strength_mg,
)

logger = logging.getLogger("rxbridge.verifier")

_SEVERITY_RANK: dict[RiskSeverity, int] = {
    "LOW": 1,
    "MODERATE": 2,
    "HIGH": 3,
    "CRITICAL": 4,
}

_BANNED_DIRECTIVE_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bstop taking immediately\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bdiscontinue immediately\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\bdiscontinue now\b", re.IGNORECASE), "confirm with your doctor or pharmacist before changing"),
    (re.compile(r"\breplace your prescription\b", re.IGNORECASE), "review prescription options with your doctor or pharmacist"),
    (re.compile(r"\bstop taking\b", re.IGNORECASE), "check with your doctor or pharmacist before taking"),
    (re.compile(r"\byou have\b", re.IGNORECASE), "this medication record may indicate a question for your doctor; confirm with"),
)

_DEFAULT_CITATION = RiskCitation(
    title="RxBridge Deterministic FDC Engine (NLEM 2022)",
    url="https://open.fda.gov/apis/drug/label/",
    source="Deterministic FDC Engine",
)

_OPENFDA_CITATION = RiskCitation(
    title="OpenFDA Drug Product Labeling API (verify terms at https://open.fda.gov/license)",
    url="https://open.fda.gov/apis/drug/label/",
    source="OpenFDA",
)


def sanitize_non_diagnostic_text(text: str) -> str:
    """Enforce INV-02 by stripping banned diagnostic or unilateral stop directives."""
    out = text.strip()
    for pattern, replacement in _BANNED_DIRECTIVE_PATTERNS:
        out = pattern.sub(replacement, out)
    return out


def enforce_risk_flag_guardrail(flag: RiskFlag) -> RiskFlag:
    """Guarantee every RiskFlag has non-empty citations and doctor/pharmacist action copy."""
    flag.title = sanitize_non_diagnostic_text(flag.title)
    flag.details = sanitize_non_diagnostic_text(flag.details)
    flag.action_required = sanitize_non_diagnostic_text(flag.action_required)
    if "doctor or pharmacist" not in flag.action_required.lower():
        flag.action_required = (
            f"{flag.action_required.rstrip('. ')}. {SAFETY_BANNER}."
        )
    if not flag.citations:
        flag.citations = [_DEFAULT_CITATION]
    return flag


async def lookup_openfda_label(
    molecule_or_brand: str,
    api_key: str | None = None,
    timeout_s: float = 4.0,
) -> RiskCitation | None:
    """Query OpenFDA drug/label using .exact matching (and quoted hyphenated NDC safety)."""
    term = molecule_or_brand.strip()
    if not term:
        return None
    # Quote hyphenated NDCs so '-' is not parsed as boolean NOT.
    if re.match(r"^\d+-\d+", term):
        search_expr = f'"{term}"'
    else:
        exact_name = term.upper()
        if exact_name == "PARACETAMOL":
            exact_name = "ACETAMINOPHEN"
        search_expr = f'openfda.generic_name.exact:"{exact_name}"'

    params: dict[str, Any] = {"search": search_expr, "limit": 1}
    if api_key:
        params["api_key"] = api_key

    url = "https://api.fda.gov/drug/label.json"
    try:
        async with httpx.AsyncClient(timeout=timeout_s) as client:
            resp = await client.get(url, params=params)
            if resp.status_code != 200:
                return None
            payload = resp.json()
            results = payload.get("results") or []
            if not results:
                return None
            openfda = results[0].get("openfda") or {}
            generic = (openfda.get("generic_name") or [term])[0]
            return RiskCitation(
                title=f"OpenFDA Drug Label: {generic}",
                url=f"https://api.fda.gov/drug/label.json?search={search_expr}&limit=1",
                source="OpenFDA",
            )
    except Exception as exc:
        logger.debug("OpenFDA lookup failed for %s: %s", term, type(exc).__name__)
        return None


async def run_isolated_adk_search(
    molecule_names: list[str],
    settings: Settings,
) -> tuple[str | None, list[RiskCitation]]:
    """Run a dedicated isolated Google ADK Agent with EXCLUSIVELY tools=[google_search].

    Lazy-imported so environments without google-adk or GOOGLE_API_KEY never fail.
    """
    if settings.mode != "live" or not molecule_names:
        return None, []
    try:
        from google.adk.agents import Agent  # type: ignore[import-untyped]
        from google.adk.runners import Runner  # type: ignore[import-untyped]
        from google.adk.sessions import InMemorySessionService  # type: ignore[import-untyped]
        from google.adk.tools import google_search  # type: ignore[import-untyped]
        from google.genai import types  # type: ignore[import-untyped]

        search_agent = Agent(
            name="rxbridge_safety_search",
            model=settings.gemini_model,
            description="Looks up official adult daily limits and interactions via Google Search.",
            instruction=(
                "Use Google Search to briefly summarize official maximum adult daily doses and "
                "notable duplicate-ingredient cautions for the listed medications. "
                "Never diagnose or advise stopping medications unilaterally."
            ),
            tools=[google_search],
        )
        session_service = InMemorySessionService()
        runner = Runner(
            agent=search_agent,
            app_name="rxbridge_verifier",
            session_service=session_service,
        )
        adk_session = await session_service.create_session(
            app_name="rxbridge_verifier", user_id="rxbridge_system"
        )
        query = (
            "Summarize key FDA/NLEM duplicate-ingredient and max daily adult dose cautions for: "
            + ", ".join(sorted(set(molecule_names)))
        )
        content = types.Content(role="user", parts=[types.Part(text=query)])

        chunks: list[str] = []
        citations: list[RiskCitation] = []
        async for event in runner.run_async(
            user_id="rxbridge_system",
            session_id=adk_session.id,
            new_message=content,
        ):
            if getattr(event, "is_final_response", lambda: False)():
                ev_content = getattr(event, "content", None)
                if ev_content and getattr(ev_content, "parts", None):
                    for part in ev_content.parts:
                        if getattr(part, "text", None):
                            chunks.append(part.text)
            gm = getattr(event, "grounding_metadata", None)
            if gm and getattr(gm, "grounding_chunks", None):
                for gc in gm.grounding_chunks:
                    web = getattr(gc, "web", None)
                    if web and getattr(web, "uri", None):
                        citations.append(
                            RiskCitation(
                                title=getattr(web, "title", None) or "Google Search Grounding",
                                url=web.uri,
                                source="Google Search",
                            )
                        )
        summary = sanitize_non_diagnostic_text(" ".join(chunks).strip()) or None
        return summary, citations
    except Exception as exc:
        logger.warning("ADK google_search grounding skipped (%s); using deterministic catalog.", type(exc).__name__)
        return None, []


def _daily_multiplier(drug: ExtractedDrug) -> float:
    """Return scheduled daily dose multiplier; 0 for SOS/PRN/CONFIRM_TIMING (INV-05)."""
    sched = drug.schedule
    if sched.timing_bucket != "SCHEDULED" or sched.as_needed:
        return 0.0
    return float(sched.morning + sched.afternoon + sched.night)


def _is_expired(expiry_str: str | None) -> bool:
    """Check simple MM/YYYY or YYYY-MM expiry strings against current UTC month."""
    if not expiry_str:
        return False
    now = datetime.now(timezone.utc)
    m = re.search(r"(0[1-9]|1[0-2])\s*[/\-]\s*(20\d{2}|\d{2})", expiry_str)
    if m:
        month = int(m.group(1))
        year = int(m.group(2))
        if year < 100:
            year += 2000
        return (year, month) < (now.year, now.month)
    m2 = re.search(r"(20\d{2})\s*[/\-]\s*(0[1-9]|1[0-2])", expiry_str)
    if m2:
        year = int(m2.group(1))
        month = int(m2.group(2))
        return (year, month) < (now.year, now.month)
    return False


def cross_match_strips(
    drugs: list[ExtractedDrug],
    strip_items: list[StripItem],
) -> list[StripMatch]:
    """Compare verified prescription drugs against physical blister-strip items.

    Emits exact StripMatchStatus values from contracts/openapi.json:
    MATCHED, STRENGTH_MISMATCH, UNPRESCRIBED_STRIP, MISSING_STRIP, EXPIRED_STRIP, UNMATCHED_RX.
    """
    if not strip_items:
        return []

    matches: list[StripMatch] = []
    matched_rx_ids: set[str] = set()
    counter = 0

    def _next_id() -> str:
        nonlocal counter
        counter += 1
        return f"match_{counter}"

    # Precompute molecule sets for each Rx drug.
    rx_info: list[tuple[ExtractedDrug, set[str], dict[str, float]]] = []
    for d in drugs:
        comps, _, _ = decompose_drug(
            d.brand_name, d.dosage_strength, d.generic_hint, d.component_molecules
        )
        mols = {normalize_molecule(c.generic_molecule) for c in comps}
        mg_map = {
            normalize_molecule(c.generic_molecule): c.strength_mg
            for c in comps
            if c.strength_mg is not None
        }
        rx_info.append((d, mols, mg_map))

    for strip in strip_items:
        strip_comps, _, _ = decompose_drug(
            strip.brand_name, strip.strength_label, strip.generic_molecule, strip.components
        )
        strip_mols = {normalize_molecule(c.generic_molecule) for c in strip_comps}
        strip_mg_map = {
            normalize_molecule(c.generic_molecule): c.strength_mg
            for c in strip_comps
            if c.strength_mg is not None
        }
        if strip.strength_mg is not None and len(strip_mols) == 1:
            only_mol = next(iter(strip_mols))
            strip_mg_map[only_mol] = strip.strength_mg

        best_drug: ExtractedDrug | None = None
        best_rx_mg: dict[str, float] = {}
        best_overlap: set[str] = set()

        for d, rx_mols, rx_mg in rx_info:
            overlap = rx_mols & strip_mols
            if not overlap and normalize_token(d.brand_name).split()[:1] == normalize_token(strip.brand_name).split()[:1]:
                overlap = rx_mols or strip_mols
            if overlap and len(overlap) > len(best_overlap):
                best_drug = d
                best_rx_mg = rx_mg
                best_overlap = overlap

        if best_drug is None:
            matches.append(
                StripMatch(
                    id=_next_id(),
                    status="UNPRESCRIBED_STRIP",
                    strip_item_id=strip.id,
                    strip_brand_name=strip.brand_name,
                    strip_strength=strip.strength_label
                    or (f"{int(strip.strength_mg)} mg" if strip.strength_mg else None),
                    message=(
                        f"Blister strip '{strip.brand_name}' does not match any medication on the prescription."
                    ),
                    severity="HIGH",
                    action_required="Hold this strip aside and verify with doctor or pharmacist before taking.",
                )
            )
            continue

        matched_rx_ids.add(best_drug.id)

        if _is_expired(strip.expiry_date):
            matches.append(
                StripMatch(
                    id=_next_id(),
                    status="EXPIRED_STRIP",
                    rx_drug_id=best_drug.id,
                    strip_item_id=strip.id,
                    rx_brand_name=best_drug.brand_name,
                    strip_brand_name=strip.brand_name,
                    rx_strength=best_drug.dosage_strength,
                    strip_strength=strip.strength_label,
                    message=(
                        f"Strip '{strip.brand_name}' shows expiry '{strip.expiry_date}', which appears past date."
                    ),
                    severity="CRITICAL",
                    action_required="Do not use expired stock; ask your pharmacist for a replacement and verify with doctor or pharmacist.",
                )
            )
            continue

        # Compare strength per overlapping molecule.
        mismatch_detail: tuple[str, float, float] | None = None
        for mol in sorted(best_overlap):
            rx_val = best_rx_mg.get(mol)
            st_val = strip_mg_map.get(mol)
            if rx_val is None:
                rx_val = parse_strength_mg(best_drug.dosage_strength)
            if st_val is None:
                st_val = strip.strength_mg or parse_strength_mg(strip.strength_label)
            if rx_val is not None and st_val is not None and abs(rx_val - st_val) > 0.5:
                mismatch_detail = (display_molecule(mol), rx_val, st_val)
                break

        if mismatch_detail is not None:
            mol_label, rx_val, st_val = mismatch_detail
            rx_fmt = f"{int(rx_val)} mg" if float(rx_val).is_integer() else f"{rx_val} mg"
            st_fmt = f"{int(st_val)} mg" if float(st_val).is_integer() else f"{st_val} mg"
            matches.append(
                StripMatch(
                    id=_next_id(),
                    status="STRENGTH_MISMATCH",
                    rx_drug_id=best_drug.id,
                    strip_item_id=strip.id,
                    rx_brand_name=best_drug.brand_name,
                    strip_brand_name=strip.brand_name,
                    rx_strength=rx_fmt,
                    strip_strength=st_fmt,
                    message=(
                        f"Strength mismatch for {mol_label}: prescription lists {best_drug.brand_name} ({rx_fmt}) "
                        f"but the photographed blister strip reads {strip.brand_name} ({st_fmt})."
                    ),
                    severity="CRITICAL",
                    action_required="Confirm the dispensed strength with your doctor or pharmacist before taking.",
                )
            )
        else:
            rx_str = best_drug.dosage_strength or (
                f"{int(next(iter(best_rx_mg.values())))} mg" if best_rx_mg else None
            )
            st_str = strip.strength_label or (
                f"{int(strip.strength_mg)} mg" if strip.strength_mg else rx_str
            )
            matches.append(
                StripMatch(
                    id=_next_id(),
                    status="MATCHED",
                    rx_drug_id=best_drug.id,
                    strip_item_id=strip.id,
                    rx_brand_name=best_drug.brand_name,
                    strip_brand_name=strip.brand_name,
                    rx_strength=rx_str,
                    strip_strength=st_str,
                    message=(
                        f"Blister strip '{strip.brand_name}' matches prescribed '{best_drug.brand_name}'"
                        + (f" ({st_str})." if st_str else ".")
                    ),
                    severity="LOW",
                    action_required="Strip matches prescription; verify with doctor or pharmacist if packaging changes.",
                )
            )

    # Record Rx drugs without a photographed strip when strips were supplied.
    for d in drugs:
        if d.id not in matched_rx_ids:
            matches.append(
                StripMatch(
                    id=_next_id(),
                    status="MISSING_STRIP",
                    rx_drug_id=d.id,
                    rx_brand_name=d.brand_name,
                    rx_strength=d.dosage_strength,
                    message=f"No blister strip photo uploaded yet for '{d.brand_name}'.",
                    severity="LOW",
                    action_required="Upload the strip photo to cross-check strength, or verify with doctor or pharmacist.",
                )
            )

    return matches


def build_schedule_timeline(
    drugs: list[ExtractedDrug],
    risk_flags: list[RiskFlag],
) -> ScheduleTimeline:
    """Build Morning, Afternoon, Night, and As Needed / Confirm Timing slots (INV-05)."""
    highest_by_drug: dict[str, RiskSeverity] = {}
    for flag in risk_flags:
        for did in flag.involved_drug_ids:
            prev = highest_by_drug.get(did)
            if prev is None or _SEVERITY_RANK[flag.severity] > _SEVERITY_RANK[prev]:
                highest_by_drug[did] = flag.severity

    morning: list[ScheduleSlotItem] = []
    afternoon: list[ScheduleSlotItem] = []
    night: list[ScheduleSlotItem] = []
    as_needed_or_confirm: list[ScheduleSlotItem] = []

    for d in drugs:
        sev = highest_by_drug.get(d.id)
        has_flag = sev is not None
        sched = d.schedule

        if (
            sched.timing_bucket in ("AS_NEEDED", "CONFIRM_TIMING")
            or sched.as_needed
            or (d.frequency_normalized in ("SOS", "PRN", "UNKNOWN", None))
        ):
            as_needed_or_confirm.append(
                ScheduleSlotItem(
                    drug_id=d.id,
                    brand_name=d.brand_name,
                    dosage_strength=d.dosage_strength,
                    dose_count=1.0 if sched.as_needed else 0.0,
                    food_relation=sched.food_relation,
                    has_risk_flag=has_flag,
                    risk_severity=sev,
                    notes=sched.notes or "As needed / confirm timing before taking.",
                )
            )
            continue

        if sched.morning > 0:
            morning.append(
                ScheduleSlotItem(
                    drug_id=d.id,
                    brand_name=d.brand_name,
                    dosage_strength=d.dosage_strength,
                    dose_count=float(sched.morning),
                    food_relation=sched.food_relation,
                    has_risk_flag=has_flag,
                    risk_severity=sev,
                    notes=sched.notes,
                )
            )
        if sched.afternoon > 0:
            afternoon.append(
                ScheduleSlotItem(
                    drug_id=d.id,
                    brand_name=d.brand_name,
                    dosage_strength=d.dosage_strength,
                    dose_count=float(sched.afternoon),
                    food_relation=sched.food_relation,
                    has_risk_flag=has_flag,
                    risk_severity=sev,
                    notes=sched.notes,
                )
            )
        if sched.night > 0:
            night.append(
                ScheduleSlotItem(
                    drug_id=d.id,
                    brand_name=d.brand_name,
                    dosage_strength=d.dosage_strength,
                    dose_count=float(sched.night),
                    food_relation=sched.food_relation,
                    has_risk_flag=has_flag,
                    risk_severity=sev,
                    notes=sched.notes,
                )
            )

    return ScheduleTimeline(
        morning=morning,
        afternoon=afternoon,
        night=night,
        as_needed_or_confirm=as_needed_or_confirm,
    )


async def verify_regimen(
    drugs: list[ExtractedDrug],
    strip_items: list[StripItem],
    settings: Settings,
) -> tuple[VerificationReport, list[StripMatch], ScheduleTimeline]:
    """Run deterministic FDC decomposition, daily load aggregation, strip matching, and optional live enrichment."""
    generic_mappings: list[GenericMapping] = []
    molecule_totals: dict[str, float] = defaultdict(float)
    molecule_sources: dict[str, list[str]] = defaultdict(list)
    molecule_drug_ids: dict[str, list[str]] = defaultdict(list)
    molecule_display: dict[str, str] = {}
    unique_molecules: list[str] = []

    for drug in drugs:
        comps, is_fdc, source_tag = decompose_drug(
            drug.brand_name,
            drug.dosage_strength,
            drug.generic_hint,
            drug.component_molecules,
        )
        drug.component_molecules = comps
        mult = _daily_multiplier(drug)

        for comp in comps:
            canon = normalize_molecule(comp.generic_molecule)
            disp = display_molecule(canon)
            molecule_display[canon] = disp
            if disp not in unique_molecules:
                unique_molecules.append(disp)

            daily_mg: float | None = None
            if comp.strength_mg is not None:
                daily_mg = round(comp.strength_mg * mult, 2)
                if mult > 0:
                    molecule_totals[canon] += daily_mg

            if drug.brand_name not in molecule_sources[canon]:
                molecule_sources[canon].append(drug.brand_name)
            if drug.id not in molecule_drug_ids[canon]:
                molecule_drug_ids[canon].append(drug.id)

            generic_mappings.append(
                GenericMapping(
                    drug_id=drug.id,
                    brand_name=drug.brand_name,
                    generic_molecule=disp,
                    strength_mg=comp.strength_mg,
                    unit=comp.unit or "mg",
                    dose_multiplier_per_day=mult,
                    daily_dose_mg=daily_mg,
                    is_fdc=is_fdc,
                    source=source_tag,  # type: ignore[arg-type]
                )
            )

    # Optional live enrichment (isolated ADK google_search + OpenFDA label lookup).
    search_summary: str | None = None
    grounded_sources: list[RiskCitation] = [_DEFAULT_CITATION, _OPENFDA_CITATION]

    if settings.mode == "live" and unique_molecules:
        adk_task = run_isolated_adk_search(unique_molecules, settings)
        fda_tasks = [lookup_openfda_label(m, settings.fda_api_key) for m in unique_molecules[:4]]
        results = await asyncio.gather(adk_task, *fda_tasks, return_exceptions=True)

        adk_res = results[0]
        if isinstance(adk_res, tuple):
            search_summary, adk_cites = adk_res
            for c in adk_cites:
                if c.url not in {g.url for g in grounded_sources}:
                    grounded_sources.append(c)

        for r in results[1:]:
            if isinstance(r, RiskCitation) and r.url not in {g.url for g in grounded_sources}:
                grounded_sources.append(r)

    # Aggregate molecule_loads.
    molecule_loads: list[MoleculeLoad] = []
    for canon, sources in molecule_sources.items():
        total_mg = round(molecule_totals.get(canon, 0.0), 2)
        max_mg = ADULT_MAX_DAILY_MG.get(canon)
        exceeds = bool(max_mg is not None and total_mg > max_mg)
        ratio = round(total_mg / max_mg, 2) if (max_mg is not None and max_mg > 0) else None
        molecule_loads.append(
            MoleculeLoad(
                generic_molecule=molecule_display[canon],
                total_daily_mg=total_mg,
                max_safe_daily_mg=max_mg,
                unit="mg",
                source_drugs=sources,
                exceeds_recommended_max=exceeds,
                ratio_to_max=ratio,
            )
        )
    molecule_loads.sort(key=lambda m: (m.ratio_to_max or 0.0, m.total_daily_mg), reverse=True)

    # Build RiskFlags deterministically (INV-02, INV-03).
    risk_flags: list[RiskFlag] = []
    risk_counter = 0

    def _next_risk_id() -> str:
        nonlocal risk_counter
        risk_counter += 1
        return f"risk_{risk_counter}"

    for load in molecule_loads:
        canon = normalize_molecule(load.generic_molecule)
        involved_ids = molecule_drug_ids[canon]
        if len(load.source_drugs) >= 2:
            if canon == "paracetamol" and load.total_daily_mg > (load.max_safe_daily_mg or 4000.0):
                sev: RiskSeverity = "CRITICAL"
                rtype = "OVERDOSE_THRESHOLD"
                title = f"Paracetamol exceeds adult daily maximum ({int(load.total_daily_mg)} mg/day)"
            elif canon == "paracetamol" and load.total_daily_mg >= PARACETAMOL_CAUTION_MG:
                sev = "CRITICAL"
                rtype = "DUPLICATE_MOLECULE"
                title = f"Duplicate Paracetamol overlap approaching limit ({int(load.total_daily_mg)} mg/day)"
            elif load.exceeds_recommended_max:
                sev = "CRITICAL"
                rtype = "OVERDOSE_THRESHOLD"
                title = f"Duplicate {load.generic_molecule} exceeds recommended daily max"
            else:
                sev = "HIGH"
                rtype = "DUPLICATE_MOLECULE"
                title = f"Duplicate {load.generic_molecule} across {len(load.source_drugs)} medications"

            brand_list = ", ".join(load.source_drugs)
            max_note = (
                f" vs recommended adult max {int(load.max_safe_daily_mg)} mg/day"
                if load.max_safe_daily_mg
                else ""
            )
            details = (
                f"{load.generic_molecule} appears in multiple prescribed brands ({brand_list}). "
                f"Scheduled daily total: {int(load.total_daily_mg) if load.total_daily_mg.is_integer() else load.total_daily_mg} mg/day"
                f"{max_note}."
            )
            cites = [_DEFAULT_CITATION]
            entry = lookup_fdc_entry(load.source_drugs[0])
            if entry:
                cites.append(
                    RiskCitation(
                        title=f"NLEM / OpenFDA Reference: {load.generic_molecule}",
                        url=entry.citation_url,
                        source="NLEM" if "NLEM" in entry.source_note else "OpenFDA",
                    )
                )
            risk_flags.append(
                enforce_risk_flag_guardrail(
                    RiskFlag(
                        id=_next_risk_id(),
                        severity=sev,
                        type=rtype,  # type: ignore[arg-type]
                        title=title,
                        details=details,
                        involved_drug_ids=involved_ids,
                        involved_molecules=[load.generic_molecule],
                        daily_load_mg=load.total_daily_mg,
                        max_safe_daily_mg=load.max_safe_daily_mg,
                        citations=cites,
                        search_rendered_content=search_summary,
                        action_required=(
                            "Confirm total daily dose and whether all overlapping products are intended. "
                            f"{SAFETY_BANNER}."
                        ),
                    )
                )
            )
        elif load.exceeds_recommended_max and load.max_safe_daily_mg is not None:
            risk_flags.append(
                enforce_risk_flag_guardrail(
                    RiskFlag(
                        id=_next_risk_id(),
                        severity="CRITICAL",
                        type="OVERDOSE_THRESHOLD",
                        title=f"{load.generic_molecule} exceeds recommended adult daily ceiling",
                        details=(
                            f"Scheduled total for {load.generic_molecule} is {int(load.total_daily_mg)} mg/day, "
                            f"above the reference adult max of {int(load.max_safe_daily_mg)} mg/day."
                        ),
                        involved_drug_ids=involved_ids,
                        involved_molecules=[load.generic_molecule],
                        daily_load_mg=load.total_daily_mg,
                        max_safe_daily_mg=load.max_safe_daily_mg,
                        citations=[_DEFAULT_CITATION, _OPENFDA_CITATION],
                        search_rendered_content=search_summary,
                        action_required=f"Review dosing frequency immediately. {SAFETY_BANNER}.",
                    )
                )
            )

    # DDI rules across present molecules.
    present_mols = set(molecule_sources.keys())
    for rule in DDI_RULES:
        m1, m2 = rule.molecules
        if m1 in present_mols and m2 in present_mols:
            involved = sorted(set(molecule_drug_ids[m1] + molecule_drug_ids[m2]))
            risk_flags.append(
                enforce_risk_flag_guardrail(
                    RiskFlag(
                        id=_next_risk_id(),
                        severity=rule.severity,  # type: ignore[arg-type]
                        type="DRUG_INTERACTION",
                        title=rule.title,
                        details=rule.details,
                        involved_drug_ids=involved,
                        involved_molecules=[display_molecule(m1), display_molecule(m2)],
                        citations=[rule.citation, _DEFAULT_CITATION],
                        search_rendered_content=search_summary,
                        action_required=f"Discuss timing or alternatives. {SAFETY_BANNER}.",
                    )
                )
            )

    # Strip cross-matching and surface mismatches as RiskFlags too.
    drugs_by_id = {d.id: d for d in drugs}
    strips_by_id = {s.id: s for s in strip_items}

    def _strip_match_molecules(match: StripMatch) -> list[str]:
        mols: list[str] = []
        if match.rx_drug_id and match.rx_drug_id in drugs_by_id:
            rx_drug = drugs_by_id[match.rx_drug_id]
            mols.extend(c.generic_molecule for c in rx_drug.component_molecules if c.generic_molecule)
        if not mols and match.strip_item_id and match.strip_item_id in strips_by_id:
            st_item = strips_by_id[match.strip_item_id]
            mols.extend(c.generic_molecule for c in st_item.components if c.generic_molecule)
            if not mols and st_item.generic_molecule:
                mols.append(display_molecule(st_item.generic_molecule))
            if not mols:
                mols.extend(c.generic_molecule for c in decompose_brand(st_item.brand_name))
        if not mols and match.rx_brand_name:
            mols.extend(c.generic_molecule for c in decompose_brand(match.rx_brand_name))
        if not mols and match.strip_brand_name:
            mols.extend(c.generic_molecule for c in decompose_brand(match.strip_brand_name))
        return sorted(set(mols)) if mols else []

    strip_matches = cross_match_strips(drugs, strip_items)
    for sm in strip_matches:
        if sm.status == "STRENGTH_MISMATCH":
            risk_flags.append(
                enforce_risk_flag_guardrail(
                    RiskFlag(
                        id=_next_risk_id(),
                        severity="CRITICAL",
                        type="STRENGTH_MISMATCH",
                        title=f"Blister strip strength mismatch: {sm.strip_brand_name}",
                        details=sm.message,
                        involved_drug_ids=[sm.rx_drug_id] if sm.rx_drug_id else [],
                        involved_molecules=_strip_match_molecules(sm),
                        citations=[_DEFAULT_CITATION],
                        action_required=sm.action_required,
                    )
                )
            )
        elif sm.status == "UNPRESCRIBED_STRIP":
            risk_flags.append(
                enforce_risk_flag_guardrail(
                    RiskFlag(
                        id=_next_risk_id(),
                        severity="HIGH",
                        type="BRAND_MISMATCH",
                        title=f"Unlisted blister strip detected: {sm.strip_brand_name}",
                        details=sm.message,
                        involved_drug_ids=[],
                        involved_molecules=_strip_match_molecules(sm),
                        citations=[_DEFAULT_CITATION],
                        action_required=sm.action_required,
                    )
                )
            )
        elif sm.status == "EXPIRED_STRIP":
            risk_flags.append(
                enforce_risk_flag_guardrail(
                    RiskFlag(
                        id=_next_risk_id(),
                        severity="CRITICAL",
                        type="BRAND_MISMATCH",
                        title=f"Expired blister strip detected: {sm.strip_brand_name}",
                        details=sm.message,
                        involved_drug_ids=[sm.rx_drug_id] if sm.rx_drug_id else [],
                        involved_molecules=_strip_match_molecules(sm),
                        citations=[_DEFAULT_CITATION],
                        action_required=sm.action_required,
                    )
                )
            )

    # Flag AMBIGUOUS_TIMING for drugs that still have CONFIRM_TIMING.
    for d in drugs:
        if d.schedule.timing_bucket == "CONFIRM_TIMING":
            risk_flags.append(
                enforce_risk_flag_guardrail(
                    RiskFlag(
                        id=_next_risk_id(),
                        severity="MODERATE",
                        type="AMBIGUOUS_TIMING",
                        title=f"Timing needs confirmation for {d.brand_name}",
                        details=(
                            f"'{d.brand_name}' had an ambiguous or missing frequency instruction "
                            "and was routed to As Needed / Confirm Timing rather than Morning."
                        ),
                        involved_drug_ids=[d.id],
                        involved_molecules=[c.generic_molecule for c in d.component_molecules],
                        citations=[_DEFAULT_CITATION],
                        action_required=f"Confirm exact dosing times. {SAFETY_BANNER}.",
                    )
                )
            )

    report = VerificationReport(
        generic_mappings=generic_mappings,
        molecule_loads=molecule_loads,
        risk_flags=risk_flags,
        safety_banner=SAFETY_BANNER,
        grounded_sources=grounded_sources,
        search_rendered_content=search_summary,
        verified_at=datetime.now(timezone.utc),
        engine_mode="live" if settings.mode == "live" else "demo",
    )
    timeline = build_schedule_timeline(drugs, risk_flags)
    return report, strip_matches, timeline

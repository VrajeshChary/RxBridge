"""Pure deterministic Indian brand, FDC decomposition, synonym, and ceiling catalog (INV-03)."""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.schemas import ComponentMolecule, RiskCitation


@dataclass(frozen=True)
class FdcEntry:
    canonical_brand: str
    components: tuple[tuple[str, float, str], ...]  # (generic_molecule, strength_mg, unit)
    is_fdc: bool
    source_note: str
    citation_url: str


@dataclass(frozen=True)
class DdiRule:
    molecules: tuple[str, str]  # lowercase canonical names
    severity: str  # "MODERATE" | "HIGH" | "CRITICAL"
    title: str
    details: str
    citation: RiskCitation


# Canonical lowercase molecule synonym mapping.
MOLECULE_SYNONYMS: dict[str, str] = {
    "acetaminophen": "paracetamol",
    "apap": "paracetamol",
    "paracetamol": "paracetamol",
    "pcm": "paracetamol",
    "amoxycillin": "amoxicillin",
    "amoxicillin": "amoxicillin",
    "clavulanate": "clavulanic acid",
    "clavulanic acid": "clavulanic acid",
    "potassium clavulanate": "clavulanic acid",
    "ibuprofen": "ibuprofen",
    "pantoprazole": "pantoprazole",
    "domperidone": "domperidone",
    "metformin": "metformin",
    "metformin hydrochloride": "metformin",
    "glimepiride": "glimepiride",
    "aspirin": "aspirin",
    "acetylsalicylic acid": "aspirin",
    "clopidogrel": "clopidogrel",
    "amlodipine": "amlodipine",
    "amlodipine besylate": "amlodipine",
    "azithromycin": "azithromycin",
    "montelukast": "montelukast",
    "levocetirizine": "levocetirizine",
    "telmisartan": "telmisartan",
    "hydrochlorothiazide": "hydrochlorothiazide",
    "hctz": "hydrochlorothiazide",
    "atorvastatin": "atorvastatin",
    "cetirizine": "cetirizine",
    "omeprazole": "omeprazole",
    "rabeprazole": "rabeprazole",
    "diclofenac": "diclofenac",
    "naproxen": "naproxen",
    "caffeine": "caffeine",
    "propyphenazone": "propyphenazone",
}

DISPLAY_MOLECULE_NAMES: dict[str, str] = {
    "paracetamol": "Paracetamol",
    "ibuprofen": "Ibuprofen",
    "amoxicillin": "Amoxicillin",
    "clavulanic acid": "Clavulanic Acid",
    "pantoprazole": "Pantoprazole",
    "domperidone": "Domperidone",
    "metformin": "Metformin",
    "glimepiride": "Glimepiride",
    "aspirin": "Aspirin",
    "clopidogrel": "Clopidogrel",
    "amlodipine": "Amlodipine",
    "azithromycin": "Azithromycin",
    "montelukast": "Montelukast",
    "levocetirizine": "Levocetirizine",
    "telmisartan": "Telmisartan",
    "hydrochlorothiazide": "Hydrochlorothiazide",
    "atorvastatin": "Atorvastatin",
    "cetirizine": "Cetirizine",
    "omeprazole": "Omeprazole",
    "rabeprazole": "Rabeprazole",
    "diclofenac": "Diclofenac",
    "naproxen": "Naproxen",
    "caffeine": "Caffeine",
    "propyphenazone": "Propyphenazone",
}

# Adult recommended maximum daily dose ceilings (mg/day).
ADULT_MAX_DAILY_MG: dict[str, float] = {
    "paracetamol": 4000.0,
    "ibuprofen": 2400.0,
    "diclofenac": 150.0,
    "metformin": 2550.0,
    "amlodipine": 10.0,
    "amoxicillin": 3000.0,
    "pantoprazole": 80.0,
    "domperidone": 30.0,
    "aspirin": 4000.0,
    "atorvastatin": 80.0,
    "telmisartan": 80.0,
    "azithromycin": 500.0,
}

# Caution thresholds (fraction of max safe dose or explicit mg/day).
PARACETAMOL_CAUTION_MG = 3000.0

# Keyed by normalized alphanumeric lowercase token string.
FDC_CATALOG: dict[str, FdcEntry] = {
    "dolo 650": FdcEntry(
        canonical_brand="Dolo 650",
        components=(("Paracetamol", 650.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Acetaminophen labeling",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22ACETAMINOPHEN%22",
    ),
    "dolo 500": FdcEntry(
        canonical_brand="Dolo 500",
        components=(("Paracetamol", 500.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22ACETAMINOPHEN%22",
    ),
    "calpol 500": FdcEntry(
        canonical_brand="Calpol 500",
        components=(("Paracetamol", 500.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Acetaminophen labeling",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22ACETAMINOPHEN%22",
    ),
    "calpol 650": FdcEntry(
        canonical_brand="Calpol 650",
        components=(("Paracetamol", 650.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22ACETAMINOPHEN%22",
    ),
    "crocin 500": FdcEntry(
        canonical_brand="Crocin 500",
        components=(("Paracetamol", 500.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22ACETAMINOPHEN%22",
    ),
    "crocin advance": FdcEntry(
        canonical_brand="Crocin Advance",
        components=(("Paracetamol", 500.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22ACETAMINOPHEN%22",
    ),
    "combiflam": FdcEntry(
        canonical_brand="Combiflam",
        components=(("Ibuprofen", 400.0, "mg"), ("Paracetamol", 325.0, "mg")),
        is_fdc=True,
        source_note="CDSCO FDC listing: Ibuprofen 400mg + Paracetamol 325mg",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "saridon": FdcEntry(
        canonical_brand="Saridon",
        components=(
            ("Propyphenazone", 150.0, "mg"),
            ("Paracetamol", 250.0, "mg"),
            ("Caffeine", 50.0, "mg"),
        ),
        is_fdc=True,
        source_note="CDSCO FDC listing",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "brufen 400": FdcEntry(
        canonical_brand="Brufen 400",
        components=(("Ibuprofen", 400.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Ibuprofen",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22IBUPROFEN%22",
    ),
    "augmentin 625": FdcEntry(
        canonical_brand="Augmentin 625",
        components=(("Amoxicillin", 500.0, "mg"), ("Clavulanic Acid", 125.0, "mg")),
        is_fdc=True,
        source_note="NLEM 2022 / CDSCO FDC listing",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "clavam 625": FdcEntry(
        canonical_brand="Clavam 625",
        components=(("Amoxicillin", 500.0, "mg"), ("Clavulanic Acid", 125.0, "mg")),
        is_fdc=True,
        source_note="NLEM 2022 / CDSCO FDC listing",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "moxikind cv 625": FdcEntry(
        canonical_brand="Moxikind-CV 625",
        components=(("Amoxicillin", 500.0, "mg"), ("Clavulanic Acid", 125.0, "mg")),
        is_fdc=True,
        source_note="NLEM 2022 / CDSCO FDC listing",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "pan d": FdcEntry(
        canonical_brand="Pan-D",
        components=(("Pantoprazole", 40.0, "mg"), ("Domperidone", 30.0, "mg")),
        is_fdc=True,
        source_note="CDSCO FDC listing: Pantoprazole 40mg + Domperidone 30mg",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "pantocid d": FdcEntry(
        canonical_brand="Pantocid-D",
        components=(("Pantoprazole", 40.0, "mg"), ("Domperidone", 30.0, "mg")),
        is_fdc=True,
        source_note="CDSCO FDC listing",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "pantocid 40": FdcEntry(
        canonical_brand="Pantocid 40",
        components=(("Pantoprazole", 40.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "pan 40": FdcEntry(
        canonical_brand="Pan 40",
        components=(("Pantoprazole", 40.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "glycomet 500": FdcEntry(
        canonical_brand="Glycomet 500",
        components=(("Metformin", 500.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Metformin",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22METFORMIN%20HYDROCHLORIDE%22",
    ),
    "glycomet 1000": FdcEntry(
        canonical_brand="Glycomet 1000",
        components=(("Metformin", 1000.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Metformin",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22METFORMIN%20HYDROCHLORIDE%22",
    ),
    "metformin 500": FdcEntry(
        canonical_brand="Metformin 500",
        components=(("Metformin", 500.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Metformin",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22METFORMIN%20HYDROCHLORIDE%22",
    ),
    "metformin 1000": FdcEntry(
        canonical_brand="Metformin 1000",
        components=(("Metformin", 1000.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Metformin",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22METFORMIN%20HYDROCHLORIDE%22",
    ),
    "glycomet gp1": FdcEntry(
        canonical_brand="Glycomet GP1",
        components=(("Glimepiride", 1.0, "mg"), ("Metformin", 500.0, "mg")),
        is_fdc=True,
        source_note="CDSCO FDC listing",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "ecosprin 75": FdcEntry(
        canonical_brand="Ecosprin 75",
        components=(("Aspirin", 75.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Aspirin",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "aspirin 75": FdcEntry(
        canonical_brand="Aspirin 75",
        components=(("Aspirin", 75.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "amlong 5": FdcEntry(
        canonical_brand="Amlong 5",
        components=(("Amlodipine", 5.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Amlodipine",
        citation_url="https://api.fda.gov/drug/label.json?search=openfda.generic_name.exact:%22AMLODIPINE%20BESYLATE%22",
    ),
    "amlodipine 5": FdcEntry(
        canonical_brand="Amlodipine 5",
        components=(("Amlodipine", 5.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "azithral 500": FdcEntry(
        canonical_brand="Azithral 500",
        components=(("Azithromycin", 500.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022 / OpenFDA Azithromycin",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "montair lc": FdcEntry(
        canonical_brand="Montair LC",
        components=(("Montelukast", 10.0, "mg"), ("Levocetirizine", 5.0, "mg")),
        is_fdc=True,
        source_note="CDSCO FDC listing",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "telma h": FdcEntry(
        canonical_brand="Telma H",
        components=(("Telmisartan", 40.0, "mg"), ("Hydrochlorothiazide", 12.5, "mg")),
        is_fdc=True,
        source_note="CDSCO FDC listing",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "telma 40": FdcEntry(
        canonical_brand="Telma 40",
        components=(("Telmisartan", 40.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
    "atorva 10": FdcEntry(
        canonical_brand="Atorva 10",
        components=(("Atorvastatin", 10.0, "mg"),),
        is_fdc=False,
        source_note="NLEM 2022",
        citation_url="https://open.fda.gov/apis/drug/label/",
    ),
}

DDI_RULES: tuple[DdiRule, ...] = (
    DdiRule(
        molecules=("ibuprofen", "aspirin"),
        severity="HIGH",
        title="NSAID and antiplatelet interaction (Ibuprofen + Aspirin)",
        details=(
            "Co-administration of Ibuprofen with low-dose Aspirin can increase GI bleeding risk "
            "and may reduce the cardioprotective effect of Aspirin."
        ),
        citation=RiskCitation(
            title="OpenFDA Drug Labeling: Ibuprofen / Aspirin interaction",
            url="https://www.fda.gov/drugs/postmarket-drug-safety-information-patients-and-providers/information-concomitant-use-ibuprofen-and-aspirin",
            source="OpenFDA",
        ),
    ),
    DdiRule(
        molecules=("ibuprofen", "diclofenac"),
        severity="HIGH",
        title="Duplicate NSAID therapy (Ibuprofen + Diclofenac)",
        details=(
            "Combining two NSAIDs raises the risk of stomach irritation, ulcers, and kidney strain "
            "without adding clear pain-relief benefit."
        ),
        citation=RiskCitation(
            title="OpenFDA NSAID Medication Guide",
            url="https://www.fda.gov/drugs/postmarket-drug-safety-information-patients-and-providers/nonsteroidal-anti-inflammatory-drugs-nsaids",
            source="OpenFDA",
        ),
    ),
    DdiRule(
        molecules=("pantoprazole", "clopidogrel"),
        severity="MODERATE",
        title="PPI and antiplatelet review (Pantoprazole + Clopidogrel)",
        details=(
            "Pantoprazole has lower CYP2C19 inhibition than omeprazole, but combined use with "
            "Clopidogrel should still be confirmed with the prescribing clinician."
        ),
        citation=RiskCitation(
            title="OpenFDA Clopidogrel Safety Labeling",
            url="https://open.fda.gov/apis/drug/label/",
            source="OpenFDA",
        ),
    ),
    DdiRule(
        molecules=("omeprazole", "clopidogrel"),
        severity="HIGH",
        title="Reduced antiplatelet effect (Omeprazole + Clopidogrel)",
        details=(
            "Omeprazole can reduce conversion of Clopidogrel to its active form and lower "
            "cardiovascular protection."
        ),
        citation=RiskCitation(
            title="OpenFDA Clopidogrel / Omeprazole Warning",
            url="https://open.fda.gov/apis/drug/label/",
            source="OpenFDA",
        ),
    ),
)


def normalize_token(value: str) -> str:
    """Lowercase alphanumeric single-spaced normalization for matching."""
    cleaned = re.sub(r"[^a-zA-Z0-9]+", " ", value.lower()).strip()
    return re.sub(r"\s+", " ", cleaned)


def normalize_molecule(name: str) -> str:
    """Map molecule synonyms to a canonical lowercase name."""
    tok = normalize_token(name)
    return MOLECULE_SYNONYMS.get(tok, tok)


def display_molecule(name: str) -> str:
    canon = normalize_molecule(name)
    return DISPLAY_MOLECULE_NAMES.get(canon, name.strip().title())


def parse_strength_mg(strength_text: str | None) -> float | None:
    """Extract numeric mg value from a string like '650 mg', '0.5 g', or '500mg'."""
    if not strength_text:
        return None
    match = re.search(r"(\d+(?:\.\d+)?)\s*(mcg|mg|g|gm)?", strength_text.lower())
    if not match:
        return None
    val = float(match.group(1))
    unit = match.group(2) or "mg"
    if unit in ("g", "gm"):
        return round(val * 1000.0, 3)
    if unit == "mcg":
        return round(val / 1000.0, 4)
    return val


def lookup_fdc_entry(
    brand_name: str, dosage_strength: str | None = None
) -> FdcEntry | None:
    """Match a brand string (with optional strength) against the deterministic FDC catalog."""
    norm_brand = normalize_token(brand_name)
    # Remove trailing dosage words like "mg", "tab", "tablet", "cap", "capsule", "sr", "od".
    stripped = re.sub(r"\b(mg|tab|tablet|tablets|cap|capsule|capsules|strip|syrup|inj)\b", "", norm_brand)
    stripped = re.sub(r"\s+", " ", stripped).strip()

    if norm_brand in FDC_CATALOG:
        return FDC_CATALOG[norm_brand]
    if stripped in FDC_CATALOG:
        return FDC_CATALOG[stripped]

    if dosage_strength:
        strength_num = parse_strength_mg(dosage_strength)
        if strength_num is not None:
            num_str = str(int(strength_num)) if strength_num.is_integer() else str(strength_num)
            combined = f"{stripped} {num_str}".strip()
            if combined in FDC_CATALOG:
                return FDC_CATALOG[combined]

    # Prefix/alias lookup for known multi-word brands.
    for key, entry in FDC_CATALOG.items():
        if stripped == key or stripped.startswith(key + " ") or key == norm_brand:
            return entry
    return None


def decompose_drug(
    brand_name: str,
    dosage_strength: str | None,
    generic_hint: str | None,
    existing_components: list[ComponentMolecule] | None = None,
) -> tuple[list[ComponentMolecule], bool, str]:
    """Return (components, is_fdc, source_tag) using FDC catalog first, then Rx hints."""
    entry = lookup_fdc_entry(brand_name, dosage_strength)
    if entry is not None:
        comps = [
            ComponentMolecule(
                generic_molecule=display_molecule(mol),
                strength_mg=mg,
                unit=unit,
            )
            for mol, mg, unit in entry.components
        ]
        # If strength was overridden on a single-molecule brand (e.g. Metformin 1000mg), respect it.
        if not entry.is_fdc and len(comps) == 1 and dosage_strength:
            parsed = parse_strength_mg(dosage_strength)
            if parsed is not None and parsed > 0:
                comps[0] = ComponentMolecule(
                    generic_molecule=comps[0].generic_molecule,
                    strength_mg=parsed,
                    unit="mg",
                )
        return comps, entry.is_fdc, "fdc_catalog"

    if existing_components:
        normalized = [
            ComponentMolecule(
                generic_molecule=display_molecule(c.generic_molecule),
                strength_mg=c.strength_mg,
                unit=c.unit or "mg",
            )
            for c in existing_components
        ]
        return normalized, len(normalized) > 1, "rx_hint"

    if generic_hint:
        parts = [p.strip() for p in re.split(r"[+/&,]", generic_hint) if p.strip()]
        comps: list[ComponentMolecule] = []
        for part in parts:
            mg = parse_strength_mg(part)
            mol_name = re.sub(r"\d+(?:\.\d+)?\s*(mcg|mg|g|gm)?", "", part, flags=re.IGNORECASE).strip()
            if mol_name:
                comps.append(
                    ComponentMolecule(
                        generic_molecule=display_molecule(mol_name),
                        strength_mg=mg if mg is not None else (parse_strength_mg(dosage_strength) if len(parts) == 1 else None),
                        unit="mg",
                    )
                )
        if comps:
            return comps, len(comps) > 1, "rx_hint"

    # Fallback: preserve brand name as unmapped hint with parsed strength.
    fallback_mg = parse_strength_mg(dosage_strength)
    return (
        [ComponentMolecule(generic_molecule=brand_name.strip(), strength_mg=fallback_mg, unit="mg")],
        False,
        "rx_hint",
    )

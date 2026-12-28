"""Generate deterministic, high-contrast PNG sample prescription and blister strip images.

Every box_2d coordinate [ymin, xmin, ymax, xmax] (0..1000) is computed directly from
the exact pixel rectangle used to draw the text on the PNG, ensuring exact alignment.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFilter, ImageFont

IMG_WIDTH = 1000
IMG_HEIGHT = 1200
STRIP_WIDTH = 1000
STRIP_HEIGHT = 760


def _px_to_box2d(
    left: int, top: int, right: int, bottom: int, width: int, height: int
) -> list[int]:
    """Convert pixel box to normalized [ymin, xmin, ymax, xmax] integer array (0..1000)."""
    ymin = max(0, min(1000, int(round((top / height) * 1000))))
    xmin = max(0, min(1000, int(round((left / width) * 1000))))
    ymax = max(ymin + 10, min(1000, int(round((bottom / height) * 1000))))
    xmax = max(xmin + 10, min(1000, int(round((right / width) * 1000))))
    return [ymin, xmin, ymax, xmax]


def _load_font(size: int, bold: bool = False, italic: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Load clean system TrueType fonts on Windows or Linux, falling back safely."""
    candidates: list[str] = []
    if bold:
        candidates.extend([
            "C:/Windows/Fonts/arialbd.ttf",
            "C:/Windows/Fonts/segoeuib.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        ])
    elif italic:
        candidates.extend([
            "C:/Windows/Fonts/segoesc.ttf",
            "C:/Windows/Fonts/georgiai.ttf",
            "C:/Windows/Fonts/ariali.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf",
        ])
    else:
        candidates.extend([
            "C:/Windows/Fonts/arial.ttf",
            "C:/Windows/Fonts/segoeui.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        ])
    for path in candidates:
        if Path(path).is_file():
            try:
                return ImageFont.truetype(path, size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def _draw_rx_header(
    draw: ImageDraw.ImageDraw,
    clinic_name: str,
    doctor_line: str,
    patient_line: str,
    date_line: str,
) -> None:
    font_clinic = _load_font(34, bold=True)
    font_sub = _load_font(20)
    font_rx = _load_font(44, bold=True)

    # Subtle clinical top bar
    draw.rectangle([0, 0, IMG_WIDTH, 18], fill="#0D9488")
    draw.text((64, 48), clinic_name, fill="#0F172A", font=font_clinic)
    draw.text((64, 96), doctor_line, fill="#475569", font=font_sub)
    draw.line([(64, 140), (IMG_WIDTH - 64, 140)], fill="#CBD5E1", width=2)

    draw.text((64, 162), patient_line, fill="#0F172A", font=font_sub)
    draw.text((660, 162), date_line, fill="#475569", font=font_sub)
    draw.line([(64, 206), (IMG_WIDTH - 64, 206)], fill="#E2E8F0", width=2)

    draw.text((64, 232), "Rx", fill="#0D9488", font=font_rx)


def _draw_rx_footer(draw: ImageDraw.ImageDraw, note: str, doctor_sig: str) -> None:
    font_note = _load_font(18)
    font_sig = _load_font(22, italic=True)
    draw.line([(64, 1020), (IMG_WIDTH - 64, 1020)], fill="#E2E8F0", width=2)
    draw.text((64, 1044), note, fill="#64748B", font=font_note)
    draw.text((660, 1098), doctor_sig, fill="#0F172A", font=font_sig)
    draw.text((660, 1134), "Digital sample for RxBridge AI demo", fill="#94A3B8", font=_load_font(15))


def _generate_scenario_a_rx(output_path: Path) -> dict[str, list[int]]:
    img = Image.new("RGB", (IMG_WIDTH, IMG_HEIGHT), "#FFFFFF")
    draw = ImageDraw.Draw(img)

    # Outer paper border
    draw.rectangle([14, 14, IMG_WIDTH - 14, IMG_HEIGHT - 14], outline="#E2E8F0", width=3)
    _draw_rx_header(
        draw,
        "Apollo Care Polyclinic",
        "Dr. S. Kulkarni, MD (General Medicine)  |  Reg No: TS/48219",
        "Patient: Demo Senior (68 yrs, M)",
        "Date: 28 Dec 2026",
    )

    lines = [
        ("drug_a1", "1. Tab. Dolo 650 mg", "BD (1-0-1) | After Food | 5 Days", "Paracetamol 650 mg", 320),
        ("drug_a2", "2. Tab. Calpol 500 mg", "TDS (1-1-1) | After Food | 5 Days", "Paracetamol 500 mg", 480),
        ("drug_a3", "3. Tab. Combiflam", "TDS (1-1-1) | After Food | 3 Days", "Ibuprofen 400 mg + Paracetamol 325 mg", 640),
        ("drug_a4", "4. Cap. Pan-D", "OD (1-0-0) | Before Breakfast | 7 Days", "Pantoprazole 40 mg + Domperidone 30 mg", 800),
    ]

    font_title = _load_font(30, bold=True)
    font_sig = _load_font(21)
    font_hint = _load_font(18)
    boxes: dict[str, list[int]] = {}

    for drug_id, title, sig, hint, y in lines:
        top, bottom = y - 16, y + 106
        left, right = 68, 928
        draw.rounded_rectangle([left, top, right, bottom], radius=12, fill="#F8FAFC", outline="#CBD5E1", width=2)
        draw.text((left + 28, y + 2), title, fill="#0F172A", font=font_title)
        draw.text((left + 408, y + 10), sig, fill="#334155", font=font_sig)
        draw.text((left + 28, y + 52), hint, fill="#64748B", font=font_hint)
        boxes[drug_id] = _px_to_box2d(left, top, right, bottom, IMG_WIDTH, IMG_HEIGHT)

    _draw_rx_footer(
        draw,
        "Advice: Adequate fluids, rest, follow up in 5 days with pharmacy review.",
        "Dr. S. Kulkarni",
    )
    img.save(output_path, "PNG", optimize=True)
    return boxes


def _generate_scenario_b_rx(output_path: Path) -> dict[str, list[int]]:
    img = Image.new("RGB", (IMG_WIDTH, IMG_HEIGHT), "#FCFCFA")
    draw = ImageDraw.Draw(img)
    draw.rectangle([14, 14, IMG_WIDTH - 14, IMG_HEIGHT - 14], outline="#E2E8F0", width=3)

    _draw_rx_header(
        draw,
        "Sunrise Family Clinic",
        "Dr. R. Mehta, MBBS  |  Reg No: MH/90214",
        "Patient: Demo Caregiver Case (54 yrs, F)",
        "Date: 28 Dec 2026",
    )

    font_title = _load_font(30, bold=True)
    font_hand = _load_font(32, italic=True)
    font_sig = _load_font(22)
    font_hint = _load_font(18)
    boxes: dict[str, list[int]] = {}

    # drug_b1: Clear Cap. Pan-D
    top, bottom, left, right = 310, 434, 68, 928
    draw.rounded_rectangle([left, top, right, bottom], radius=12, fill="#F8FAFC", outline="#CBD5E1", width=2)
    draw.text((left + 28, top + 18), "1. Cap. Pan-D", fill="#0F172A", font=font_title)
    draw.text((left + 420, top + 24), "OD (1-0-0)   |   Before Food   |   7 Days", fill="#334155", font=font_sig)
    draw.text((left + 28, top + 68), "Pantoprazole 40 mg + Domperidone 30 mg", fill="#64748B", font=font_hint)
    boxes["drug_b1"] = _px_to_box2d(left, top, right, bottom, IMG_WIDTH, IMG_HEIGHT)

    # drug_b2: Intentionally faint / smudged handwritten antibiotic line -> confidence 0.62
    top2, bottom2 = 500, 636
    draw.rounded_rectangle([left, top2, right, bottom2], radius=12, fill="#F8FAFC", outline="#D6D3D1", width=2)
    smudge = Image.new("RGBA", (right - left - 16, bottom2 - top2 - 16), (0, 0, 0, 0))
    sd = ImageDraw.Draw(smudge)
    sd.text((20, 14), "2. Tab. Augmentin 625  BD x 5d", fill=(85, 92, 108, 175), font=font_hand)
    sd.text((20, 64), "   (handwritten smudge - verify strength & name)", fill=(120, 128, 140, 165), font=font_hint)
    # Subtle horizontal smudge smear to visibly indicate low legibility
    sd.line([(160, 40), (390, 34)], fill=(120, 128, 140, 95), width=8)
    smudge = smudge.filter(ImageFilter.GaussianBlur(radius=1.35))
    img.paste(smudge, (left + 8, top2 + 8), smudge)
    boxes["drug_b2"] = _px_to_box2d(left, top2, right, bottom2, IMG_WIDTH, IMG_HEIGHT)

    # drug_b3: SOS painkiller (INV-05)
    top3, bottom3 = 702, 826
    draw.rounded_rectangle([left, top3, right, bottom3], radius=12, fill="#F8FAFC", outline="#CBD5E1", width=2)
    draw.text((left + 28, top3 + 18), "3. Tab. Dolo 650 mg", fill="#0F172A", font=font_title)
    draw.text((left + 420, top3 + 24), "SOS   |   As Needed for Fever", fill="#334155", font=font_sig)
    draw.text((left + 28, top3 + 68), "Paracetamol 650 mg (do not schedule automatically)", fill="#64748B", font=font_hint)
    boxes["drug_b3"] = _px_to_box2d(left, top3, right, bottom3, IMG_WIDTH, IMG_HEIGHT)

    _draw_rx_footer(
        draw,
        "Note: Item 2 has faint handwriting. Confirm antibiotic spelling before dispensing.",
        "Dr. R. Mehta",
    )
    img.save(output_path, "PNG", optimize=True)
    return boxes


def _generate_scenario_c_rx(output_path: Path) -> dict[str, list[int]]:
    img = Image.new("RGB", (IMG_WIDTH, IMG_HEIGHT), "#FFFFFF")
    draw = ImageDraw.Draw(img)
    draw.rectangle([14, 14, IMG_WIDTH - 14, IMG_HEIGHT - 14], outline="#E2E8F0", width=3)

    _draw_rx_header(
        draw,
        "Metro Heart & Diabetes Centre",
        "Dr. A. Nair, MD, DM  |  Reg No: KA/55108",
        "Patient: Demo Discharge Refill (62 yrs, M)",
        "Date: 28 Dec 2026",
    )

    font_title = _load_font(30, bold=True)
    font_sig = _load_font(22)
    font_hint = _load_font(18)
    boxes: dict[str, list[int]] = {}

    rows = [
        ("drug_c1", "1. Tab. Glycomet 500 mg", "BD (1-0-1)   |   After Food   |   30 Days", "Metformin Hydrochloride 500 mg", 350),
        ("drug_c2", "2. Tab. Amlong 5 mg", "OD (1-0-0)   |   After Breakfast   |   30 Days", "Amlodipine Besylate 5 mg", 560),
    ]
    for drug_id, title, sig, hint, y in rows:
        top, bottom, left, right = y - 16, y + 114, 68, 928
        draw.rounded_rectangle([left, top, right, bottom], radius=12, fill="#F8FAFC", outline="#CBD5E1", width=2)
        draw.text((left + 28, y + 4), title, fill="#0F172A", font=font_title)
        draw.text((left + 440, y + 10), sig, fill="#334155", font=font_sig)
        draw.text((left + 28, y + 58), hint, fill="#64748B", font=font_hint)
        boxes[drug_id] = _px_to_box2d(left, top, right, bottom, IMG_WIDTH, IMG_HEIGHT)

    _draw_rx_footer(
        draw,
        "Bring physical blister strips to pharmacist verification for strength matching.",
        "Dr. A. Nair",
    )
    img.save(output_path, "PNG", optimize=True)
    return boxes


def _draw_blister_cells(
    draw: ImageDraw.ImageDraw,
    x_start: int,
    y_start: int,
    cols: int,
    rows: int,
    fill_color: str,
) -> None:
    for r in range(rows):
        for c in range(cols):
            cx = x_start + c * 74
            cy = y_start + r * 60
            draw.ellipse([cx, cy, cx + 44, cy + 44], fill=fill_color, outline="#94A3B8", width=2)


def _generate_scenario_c_strips(output_path: Path) -> dict[str, list[int]]:
    img = Image.new("RGB", (STRIP_WIDTH, STRIP_HEIGHT), "#F1F5F9")
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, STRIP_WIDTH, 16], fill="#0F172A")
    draw.text((52, 34), "Physical Blister Strip Capture (Demo)", fill="#0F172A", font=_load_font(28, bold=True))
    draw.text((52, 72), "Compare printed strip strength against verified prescription", fill="#475569", font=_load_font(19))

    boxes: dict[str, list[int]] = {}

    # Strip 1: Metformin 1000 mg (STRENGTH_MISMATCH vs Rx 500 mg)
    s1_box = (52, 130, 948, 396)
    draw.rounded_rectangle(s1_box, radius=18, fill="#E2E8F0", outline="#64748B", width=3)
    draw.rounded_rectangle((68, 146, 932, 380), radius=12, fill="#FFFFFF", outline="#CBD5E1", width=2)
    draw.rectangle((68, 146, 102, 380), fill="#DC2626")
    draw.text((126, 174), "GLYCOMET 1000 SR", fill="#0F172A", font=_load_font(34, bold=True))
    draw.text((126, 224), "Metformin Hydrochloride 1000 mg", fill="#DC2626", font=_load_font(26, bold=True))
    draw.text((126, 268), "Batch: GM2609B   |   Exp: 11/2027", fill="#475569", font=_load_font(20))
    draw.text((126, 306), "Tablets IP   |   10 Tablets Strip", fill="#64748B", font=_load_font(18))
    _draw_blister_cells(draw, 690, 198, 3, 2, "#FEE2E2")
    boxes["strip_c1"] = _px_to_box2d(*s1_box, STRIP_WIDTH, STRIP_HEIGHT)

    # Strip 2: Amlong 5 mg (MATCHED vs Rx 5 mg)
    s2_box = (52, 444, 948, 710)
    draw.rounded_rectangle(s2_box, radius=18, fill="#E2E8F0", outline="#64748B", width=3)
    draw.rounded_rectangle((68, 460, 932, 694), radius=12, fill="#FFFFFF", outline="#CBD5E1", width=2)
    draw.rectangle((68, 460, 102, 694), fill="#0D9488")
    draw.text((126, 488), "AMLONG 5", fill="#0F172A", font=_load_font(34, bold=True))
    draw.text((126, 538), "Amlodipine Besylate 5 mg", fill="#0D9488", font=_load_font(26, bold=True))
    draw.text((126, 582), "Batch: AM4410A   |   Exp: 08/2028", fill="#475569", font=_load_font(20))
    draw.text((126, 620), "Tablets IP   |   15 Tablets Strip", fill="#64748B", font=_load_font(18))
    _draw_blister_cells(draw, 690, 512, 3, 2, "#CCFBF1")
    boxes["strip_c2"] = _px_to_box2d(*s2_box, STRIP_WIDTH, STRIP_HEIGHT)

    img.save(output_path, "PNG", optimize=True)
    return boxes


# Cached box coordinates computed when assets are generated.
SAMPLE_FILENAMES: dict[str, str] = {
    "scenario-a-rx": "scenario-a-rx.png",
    "scenario-b-rx": "scenario-b-rx.png",
    "scenario-c-rx": "scenario-c-rx.png",
    "scenario-c-strips": "scenario-c-strips.png",
}

_BOX_CACHE: dict[str, dict[str, list[int]]] = {}


def ensure_sample_assets(samples_dir: Path) -> dict[str, dict[str, list[int]]]:
    """Idempotently generate all deterministic demo PNGs and return exact box_2d maps."""
    samples_dir.mkdir(parents=True, exist_ok=True)
    _BOX_CACHE["scenario-a"] = _generate_scenario_a_rx(samples_dir / SAMPLE_FILENAMES["scenario-a-rx"])
    _BOX_CACHE["scenario-b"] = _generate_scenario_b_rx(samples_dir / SAMPLE_FILENAMES["scenario-b-rx"])
    _BOX_CACHE["scenario-c"] = _generate_scenario_c_rx(samples_dir / SAMPLE_FILENAMES["scenario-c-rx"])
    _BOX_CACHE["scenario-c-strips"] = _generate_scenario_c_strips(
        samples_dir / SAMPLE_FILENAMES["scenario-c-strips"]
    )
    return _BOX_CACHE


def get_sample_boxes(samples_dir: Path) -> dict[str, dict[str, list[int]]]:
    """Return cached exact box_2d mappings, generating PNGs if missing."""
    if not _BOX_CACHE:
        return ensure_sample_assets(samples_dir)
    for filename in SAMPLE_FILENAMES.values():
        if not (samples_dir / filename).is_file():
            return ensure_sample_assets(samples_dir)
    return _BOX_CACHE

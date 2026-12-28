"""Generate realistic synthetic test fixtures for live RxBridge AI auditing.

Creates:
- sample_handwritten_rx.png (900x1200 portrait clinic prescription)
- sample_blister_strip.png (1000x520 metallic blister strip foil photo)
- sample_non_square_rx.png (1200x700 wide landscape clinic prescription)
"""

from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

FIXTURES_DIR = Path(__file__).resolve().parent
FONTS_DIR = Path(r"C:\Windows\Fonts")


def _load_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for name in candidates:
        path = FONTS_DIR / name
        if path.exists():
            return ImageFont.truetype(str(path), size=size)
    return ImageFont.load_default()


def generate_handwritten_rx(out_path: Path) -> None:
    """Create a 900x1200 portrait handwritten/clinic Rx with 4 target medicines."""
    w, h = 900, 1200
    img = Image.new("RGB", (w, h), color=(250, 249, 245))
    draw = ImageDraw.Draw(img)

    # Subtle paper border and ruled lines
    draw.rectangle([28, 28, w - 28, h - 28], outline=(180, 188, 198), width=3)
    draw.rectangle([28, 28, w - 28, 190], fill=(15, 45, 72))

    header_font = _load_font(["arialbd.ttf", "segoeuib.ttf"], 38)
    sub_font = _load_font(["arial.ttf", "segoeui.ttf"], 22)
    meta_font = _load_font(["arialbd.ttf", "segoeui.ttf"], 24)
    rx_symbol_font = _load_font(["georgiab.ttf", "arialbd.ttf"], 64)
    hand_bold = _load_font(["segoeprb.ttf", "segoescb.ttf", "arialbd.ttf"], 38)
    hand_reg = _load_font(["segoepr.ttf", "Inkfree.ttf", "arial.ttf"], 31)
    small_font = _load_font(["arial.ttf", "segoeui.ttf"], 18)

    # Clinic header (fictional / synthetic)
    draw.text((64, 58), "CITY CARE GENERAL CLINIC", fill=(255, 255, 255), font=header_font)
    draw.text((64, 114), "Dr. A. K. Rao, MBBS, MD (Synthetic Test Rx)", fill=(203, 213, 225), font=sub_font)
    draw.text((64, 148), "Hyderabad  |  Reg No: TEST-0000", fill=(148, 163, 184), font=small_font)

    # Patient meta block
    draw.line([(56, 258), (w - 56, 258)], fill=(100, 116, 139), width=2)
    draw.text((64, 214), "Patient: Test Patient (Synthetic)", fill=(30, 41, 59), font=meta_font)
    draw.text((540, 214), "Age: 68 / M    Date: 28-12-2026", fill=(30, 41, 59), font=meta_font)

    # Rx symbol
    draw.text((64, 286), "Rx", fill=(13, 74, 107), font=rx_symbol_font)
    draw.line([(56, 370), (w - 56, 370)], fill=(203, 213, 225), width=2)

    # Ruled lines for visual realism
    for ry in range(440, 1020, 48):
        draw.line([(60, ry), (w - 60, ry)], fill=(226, 232, 240), width=1)

    ink_blue = (20, 35, 115)
    ink_note = (35, 50, 110)

    items = [
        (405, "1. Tab. Dolo 650 mg  -  BD  (1-0-1)", "   After food  x  5 days"),
        (548, "2. Tab. Calpol 500 mg  -  TDS  (1-1-1)", "   After food  x  5 days"),
        (691, "3. Tab. Combiflam  -  TDS  (1-1-1)", "   After food  x  3 days"),
        (834, "4. Cap. Pan-D  -  OD  AC  (1-0-0)", "   Before breakfast  x  7 days"),
    ]

    for y, line1, line2 in items:
        draw.text((88, y), line1, fill=ink_blue, font=hand_bold)
        draw.text((120, y + 54), line2, fill=ink_note, font=hand_reg)

    # Footer / signature line
    draw.line([(56, 1030), (w - 56, 1030)], fill=(148, 163, 184), width=2)
    draw.text((64, 1060), "Advice: Drink adequate water. Review in 5 days.", fill=(51, 65, 85), font=sub_font)
    draw.text((590, 1096), "Dr. A. K. Rao", fill=ink_blue, font=hand_reg)
    draw.line([(570, 1142), (w - 64, 1142)], fill=(71, 85, 105), width=2)
    draw.text((620, 1148), "Authorized Signature", fill=(100, 116, 139), font=small_font)

    img.save(out_path, format="PNG")


def generate_blister_strip(out_path: Path) -> None:
    """Create a 1000x520 realistic blister strip foil photo labeled Glycomet 1000 SR."""
    w, h = 1000, 520
    img = Image.new("RGB", (w, h), color=(216, 222, 230))
    draw = ImageDraw.Draw(img)

    # Outer desk shadow margin
    draw.rectangle([0, 0, w, h], fill=(241, 245, 249))
    # Metallic foil strip body
    draw.rounded_rectangle([40, 48, w - 40, h - 48], radius=24, fill=(198, 206, 214), outline=(100, 116, 139), width=4)
    # Subtle horizontal brushed-foil lines
    for y in range(60, h - 55, 6):
        c = 204 if (y // 6) % 2 == 0 else 192
        draw.line([(48, y), (w - 48, y)], fill=(c, c + 6, c + 12), width=1)

    # Red pharma stripe band
    draw.rectangle([44, 112, w - 44, 178], fill=(153, 27, 27))
    # Dark blue bottom warning strip
    draw.rectangle([44, h - 108, w - 44, h - 56], fill=(15, 23, 42))

    # Draw blister pockets along top/bottom sides as subtle circles
    for cx in [140, 320, 500, 680, 860]:
        draw.ellipse([cx - 34, 62, cx + 34, 102], fill=(226, 232, 240), outline=(100, 116, 139), width=2)

    title_font = _load_font(["arialbd.ttf", "segoeuib.ttf"], 54)
    generic_font = _load_font(["arialbd.ttf", "segoeuib.ttf"], 30)
    label_font = _load_font(["arial.ttf", "segoeui.ttf"], 22)
    warn_font = _load_font(["arialbd.ttf", "segoeuib.ttf"], 20)
    batch_font = _load_font(["courbd.ttf", "arialbd.ttf"], 22)

    draw.text((84, 120), "Rx  SCHEDULE H PRESCRIPTION DRUG", fill=(255, 255, 255), font=label_font)
    draw.text((84, 204), "Glycomet 1000 SR", fill=(15, 23, 42), font=title_font)
    draw.text((84, 278), "Metformin Hydrochloride 1000 mg", fill=(30, 41, 59), font=generic_font)
    draw.text((84, 320), "Sustained Release Tablets IP  (10 Tablets)", fill=(51, 65, 85), font=label_font)

    # Batch / Expiry info stamped on foil
    draw.text((84, 366), "B.No: TEST4821   MFG: 08/2026   EXP: 08/2028", fill=(15, 23, 42), font=batch_font)
    draw.text((84, 422), "CAUTION: To be sold by retail on prescription of RMP only.", fill=(248, 250, 252), font=warn_font)

    # Right side mark
    draw.rounded_rectangle([760, 204, 920, 320], radius=12, fill=(248, 250, 252), outline=(51, 65, 85), width=2)
    draw.text((786, 224), "1000 mg", fill=(153, 27, 27), font=generic_font)
    draw.text((806, 268), "SR TAB", fill=(15, 23, 42), font=label_font)

    img.save(out_path, format="PNG")


def generate_non_square_rx(out_path: Path) -> None:
    """Create a 1200x700 wide landscape Rx image with Metformin 500mg BD."""
    w, h = 1200, 700
    img = Image.new("RGB", (w, h), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)

    draw.rectangle([24, 24, w - 24, h - 24], outline=(148, 163, 184), width=3)
    draw.rectangle([24, 24, w - 24, 146], fill=(13, 110, 102))

    header_font = _load_font(["arialbd.ttf", "segoeuib.ttf"], 38)
    sub_font = _load_font(["arial.ttf", "segoeui.ttf"], 22)
    rx_font = _load_font(["georgiab.ttf", "arialbd.ttf"], 58)
    med_font = _load_font(["arialbd.ttf", "segoeuib.ttf"], 44)
    note_font = _load_font(["arial.ttf", "segoeui.ttf"], 28)

    draw.text((58, 48), "METRO DIABETES OUTPATIENT CLINIC", fill=(255, 255, 255), font=header_font)
    draw.text((58, 98), "Dr. S. Nair, MBBS, DM (Synthetic Landscape Rx)", fill=(204, 251, 241), font=sub_font)
    draw.text((890, 66), "Date: 28-12-2026", fill=(240, 253, 250), font=sub_font)

    draw.text((58, 184), "Patient: Landscape Aspect Test (Synthetic)     Age: 62 / F", fill=(15, 23, 42), font=sub_font)
    draw.line([(52, 230), (w - 52, 230)], fill=(203, 213, 225), width=2)

    draw.text((58, 260), "Rx", fill=(15, 23, 42), font=rx_font)

    # Deliberately placed on the right-center band to test horizontal normalization!
    draw.text((190, 320), "1. Tab. Metformin 500mg  BD  (1-0-1)", fill=(15, 23, 42), font=med_font)
    draw.text((230, 386), "After food  -  Morning and Night  x  30 days", fill=(51, 65, 85), font=note_font)

    draw.line([(52, 560), (w - 52, 560)], fill=(148, 163, 184), width=2)
    draw.text((58, 594), "Follow up with HbA1c report in 30 days.", fill=(71, 85, 105), font=sub_font)
    draw.text((920, 594), "Dr. S. Nair (Sign)", fill=(15, 23, 42), font=sub_font)

    img.save(out_path, format="PNG")


def main() -> None:
    FIXTURES_DIR.mkdir(parents=True, exist_ok=True)
    generate_handwritten_rx(FIXTURES_DIR / "sample_handwritten_rx.png")
    generate_blister_strip(FIXTURES_DIR / "sample_blister_strip.png")
    generate_non_square_rx(FIXTURES_DIR / "sample_non_square_rx.png")
    for name in ["sample_handwritten_rx.png", "sample_blister_strip.png", "sample_non_square_rx.png"]:
        p = FIXTURES_DIR / name
        with Image.open(p) as im:
            print(f"GENERATED {name}: {im.size[0]}x{im.size[1]} ({p.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

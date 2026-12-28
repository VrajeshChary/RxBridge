import { describe, expect, it } from "vitest";
import {
  applyFrequencyEdit,
  boxToPercent,
  boxToSvgRect,
  drugRequiresHitlReview,
  extractSafeSearchLinks,
  formatStripStatus,
  getUnconfirmedFlaggedIds,
  isAsNeededDrug,
} from "./domain";
import type { ExtractedDrug } from "../types/rx";

function makeDrug(overrides: Partial<ExtractedDrug> = {}): ExtractedDrug {
  return {
    id: "drug_1",
    brand_name: "Dolo 650",
    dosage_strength: "650 mg",
    frequency_raw: "BD",
    frequency_normalized: "BD",
    duration_days: 5,
    schedule: {
      morning: 1,
      afternoon: 0,
      night: 1,
      as_needed: false,
      timing_bucket: "SCHEDULED",
      food_relation: "after_food",
    },
    box_2d: [200, 100, 260, 800],
    page_index: 0,
    confidence: 0.94,
    verified_by_human: false,
    needs_review: false,
    review_reasons: [],
    component_molecules: [
      { generic_molecule: "Paracetamol", strength_mg: 650, unit: "mg" },
    ],
    ...overrides,
  };
}

describe("domain utilities", () => {
  it("converts normalized box_2d [ymin, xmin, ymax, xmax] to SVG rect and CSS percent", () => {
    expect(boxToSvgRect([200, 100, 260, 800])).toEqual({
      x: 100,
      y: 200,
      width: 700,
      height: 60,
    });
    expect(boxToPercent([200, 100, 260, 800])).toEqual({
      top: "20%",
      left: "10%",
      height: "6%",
      width: "70%",
    });
  });

  it("clamps out-of-range bounding box coordinates cleanly", () => {
    const rect = boxToSvgRect([-20, -10, 1200, 1100]);
    expect(rect).toEqual({ x: 0, y: 0, width: 1000, height: 1000 });
  });

  it("enforces INV-01 HITL flagging for low confidence or missing dosage/frequency", () => {
    const clean = makeDrug({ id: "d_clean", confidence: 0.92 });
    const lowConf = makeDrug({ id: "d_low", confidence: 0.62 });
    const missingFreq = makeDrug({
      id: "d_nofreq",
      frequency_raw: "",
      frequency_normalized: "UNKNOWN",
    });
    const confirmedLow = makeDrug({
      id: "d_confirmed",
      confidence: 0.62,
      verified_by_human: true,
    });

    expect(drugRequiresHitlReview(clean)).toBe(false);
    expect(drugRequiresHitlReview(lowConf)).toBe(true);
    expect(drugRequiresHitlReview(missingFreq)).toBe(true);
    expect(
      getUnconfirmedFlaggedIds([clean, lowConf, missingFreq, confirmedLow]),
    ).toEqual(["d_low", "d_nofreq"]);
  });

  it("routes SOS, PRN, and blank frequencies to As Needed / Confirm Timing (INV-05)", () => {
    const sosDrug = applyFrequencyEdit(makeDrug(), "SOS");
    expect(sosDrug.frequency_normalized).toBe("SOS");
    expect(sosDrug.schedule.morning).toBe(0);
    expect(sosDrug.schedule.afternoon).toBe(0);
    expect(sosDrug.schedule.night).toBe(0);
    expect(sosDrug.schedule.as_needed).toBe(true);
    expect(sosDrug.schedule.timing_bucket).toBe("AS_NEEDED");
    expect(isAsNeededDrug(sosDrug)).toBe(true);

    const blankDrug = applyFrequencyEdit(makeDrug(), "");
    expect(blankDrug.frequency_normalized).toBe("UNKNOWN");
    expect(blankDrug.schedule.morning).toBe(0);
    expect(blankDrug.schedule.timing_bucket).toBe("CONFIRM_TIMING");
  });

  it("maps StripMatchStatus enums exhaustively to display badges", () => {
    expect(formatStripStatus("MATCHED")).toBe("VERIFIED MATCH");
    expect(formatStripStatus("BRAND_SUBSTITUTION")).toBe(
      "BRAND SUBSTITUTION (SAME MOLECULE)",
    );
    expect(formatStripStatus("STRENGTH_MISMATCH")).toBe("STRENGTH MISMATCH");
    expect(formatStripStatus("DUPLICATE_STRIP")).toBe(
      "DUPLICATE ACTIVE INGREDIENT",
    );
    expect(formatStripStatus("UNPRESCRIBED_STRIP")).toBe("UNLISTED EXTRA STRIP");
  });

  it("excludes cancelled_on_rx drugs from HITL gating", () => {
    const cancelledLow = makeDrug({
      id: "d_cancel",
      confidence: 0.4,
      entry_status: "cancelled_on_rx",
    });
    expect(drugRequiresHitlReview(cancelledLow)).toBe(false);
    expect(getUnconfirmedFlaggedIds([cancelledLow])).toEqual([]);
  });

  it("extracts only http(s) links from search_rendered_content safely", () => {
    const html =
      '<a href="https://openfda.gov/label">OpenFDA</a> <a href="javascript:alert(1)">Bad</a>';
    expect(extractSafeSearchLinks(html)).toEqual([
      { label: "OpenFDA", url: "https://openfda.gov/label" },
    ]);
  });
});

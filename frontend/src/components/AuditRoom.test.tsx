import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AuditRoom } from "./AuditRoom";
import { SAFETY_BANNER, type SessionState } from "../types/rx";

function makeSession(): SessionState {
  return {
    session_id: "sess-b-1",
    status: "EXTRACTED",
    mode: "demo",
    ephemeral: true,
    scenario_id: "scenario-b",
    created_at: "2026-12-28T06:00:00Z",
    disclaimer: SAFETY_BANNER,
    image_urls: ["/api/samples/scenario_b_rx.png"],
    strip_image_urls: [],
    quality_check: {
      passed: true,
      is_blurry: false,
      is_rotated: false,
      is_non_medical: false,
      resolution_ok: true,
      issues: [],
    },
    dedup_summary: {
      pages_processed: 2,
      raw_items_found: 3,
      duplicates_merged: 1,
      merged_pairs: [
        {
          kept_drug_id: "drug_b1",
          dropped_label: "Pantocid 40mg OD",
          page_index: 1,
          reason: "duplicate_brand_strength_frequency",
        },
      ],
    },
    extracted_drugs: [
      {
        id: "drug_b1",
        brand_name: "Pantocid 40",
        dosage_strength: "40 mg",
        frequency_raw: "OD",
        frequency_normalized: "OD",
        duration_days: 7,
        schedule: {
          morning: 1,
          afternoon: 0,
          night: 0,
          as_needed: false,
          timing_bucket: "SCHEDULED",
          food_relation: "before_food",
        },
        box_2d: [180, 100, 260, 820],
        page_index: 0,
        confidence: 0.94,
        verified_by_human: false,
        needs_review: false,
        review_reasons: [],
        component_molecules: [],
      },
      {
        id: "drug_b2",
        brand_name: "Augmentin 625",
        dosage_strength: "625 mg",
        frequency_raw: "SOS",
        frequency_normalized: "SOS",
        duration_days: 5,
        schedule: {
          morning: 0,
          afternoon: 0,
          night: 0,
          as_needed: true,
          timing_bucket: "AS_NEEDED",
          food_relation: "after_food",
        },
        box_2d: [340, 100, 420, 820],
        page_index: 0,
        confidence: 0.62,
        verified_by_human: false,
        needs_review: true,
        review_reasons: ["Handwriting confidence below 85%"],
        component_molecules: [],
      },
    ],
    strip_items: [],
    unconfirmed_item_ids: ["drug_b2"],
    strip_matches: [],
    schedule_timeline: {
      morning: [],
      afternoon: [],
      night: [],
      as_needed_or_confirm: [],
    },
  };
}

describe("AuditRoom", () => {
  it("renders aligned SVG boxes, dedup banner, As Needed badge, and enforces INV-01 gate until confirmed", () => {
    const onConfirm = vi.fn();
    render(
      <AuditRoom
        session={makeSession()}
        isConfirming={false}
        isUploadingStrips={false}
        hitlError={null}
        actionError={null}
        onConfirmSession={onConfirm}
        onUploadStrips={vi.fn()}
        onClearErrors={vi.fn()}
      />,
    );

    // SVG bounding boxes rendered
    expect(screen.getByTestId("bbox-svg-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("bbox-rect-drug_b1")).toBeInTheDocument();
    expect(screen.getByTestId("bbox-rect-drug_b2")).toBeInTheDocument();

    // Dedup banner (INV-06)
    expect(screen.getByTestId("dedup-summary-banner")).toHaveTextContent(
      "Merged 1 duplicate entry",
    );

    // As Needed badge (INV-05)
    expect(screen.getByTestId("as-needed-badge-drug_b2")).toHaveTextContent(
      "As Needed / Confirm Timing",
    );

    // INV-01 hard gate blocks progression until drug_b2 is confirmed
    const proceedBtn = screen.getByTestId("confirm-and-check-safety");
    expect(proceedBtn).toBeDisabled();
    expect(screen.getByTestId("hitl-gate-counter")).toHaveTextContent(
      "Confirm 1 Unclear Entry",
    );

    // Confirming low-confidence drug unlocks the gate
    fireEvent.click(screen.getByTestId("confirm-drug-drug_b2"));
    expect(proceedBtn).toBeEnabled();
    expect(screen.getByTestId("hitl-gate-counter")).toHaveTextContent(
      "All Entries Verified",
    );

    fireEvent.click(proceedBtn);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("excludes cancelled_on_rx items from HITL gate and renders exotic unit/laterality/retry controls", () => {
    const base = makeSession();
    const onConfirm = vi.fn();
    base.quality_check.rotation_applied_degrees = 90;
    base.extracted_drugs = [
      {
        ...base.extracted_drugs[0]!,
        id: "drug_cancel",
        brand_name: "OldTab 10",
        confidence: 0.35,
        entry_status: "cancelled_on_rx",
        verified_by_human: false,
      },
      {
        ...base.extracted_drugs[0]!,
        id: "drug_eye",
        brand_name: "Moxicip Drops",
        confidence: 0.96,
        dose_unit: "drops",
        is_narrow_therapeutic_index: true,
        schedule: {
          ...base.extracted_drugs[0]!.schedule,
          eye_ear_laterality: "OD",
          timing_bucket: "WEEKLY",
        },
        frequency_normalized: "WEEKLY",
      },
    ];

    render(
      <AuditRoom
        session={base}
        isConfirming={false}
        isUploadingStrips={false}
        hitlError={null}
        actionError="Upstream AI unavailable."
        actionErrorRetryable
        onConfirmSession={onConfirm}
        onUploadStrips={vi.fn()}
        onClearErrors={vi.fn()}
      />,
    );

    expect(screen.getByTestId("rotation-applied-badge")).toHaveTextContent(
      "Rotated 90° upright",
    );
    expect(screen.getByTestId("cancelled-badge-drug_cancel")).toHaveTextContent(
      "Cancelled on Rx (Excluded)",
    );
    expect(screen.getByTestId("hitl-gate-counter")).toHaveTextContent(
      "All Entries Verified",
    );
    expect(screen.getByTestId("drug-card-drug_eye")).toHaveTextContent("drops");
    expect(screen.getByTestId("drug-card-drug_eye")).toHaveTextContent("OD");
    expect(screen.getByTestId("drug-card-drug_eye")).toHaveTextContent("Weekly");
    expect(screen.getByTestId("drug-card-drug_eye")).toHaveTextContent("High-Risk NTI");

    fireEvent.click(screen.getByTestId("audit-retry-btn"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("allows adding a manual medication (without drawing a stray SVG box) and removing it cleanly", () => {
    render(
      <AuditRoom
        session={makeSession()}
        isConfirming={false}
        isUploadingStrips={false}
        hitlError={null}
        actionError={null}
        onConfirmSession={vi.fn()}
        onUploadStrips={vi.fn()}
        onClearErrors={vi.fn()}
      />,
    );

    expect(screen.getByText("Extracted medications (2)")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("add-manual-drug-btn"));
    expect(screen.getByText("Extracted medications (3)")).toBeInTheDocument();
    // Blank manual entry locks submit until named & confirmed
    expect(screen.getByTestId("confirm-and-check-safety")).toBeDisabled();
    // Only the 2 OCR drugs render bounding boxes in SVG
    expect(screen.getByTestId("bbox-svg-overlay").querySelectorAll("g").length).toBe(2);

    // Remove the newly added manual row
    const removeButtons = screen.getAllByRole("button", { name: /^Remove/i });
    expect(removeButtons.length).toBe(3);
    fireEvent.click(removeButtons[2]!);
    expect(screen.getByText("Extracted medications (2)")).toBeInTheDocument();
  });
});

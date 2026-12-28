import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CarePlan } from "./CarePlan";
import { SAFETY_BANNER, type FhirBundle, type SessionState } from "../types/rx";

function makeVerifiedSession(): SessionState {
  return {
    session_id: "sess-a-1",
    status: "VERIFIED",
    mode: "demo",
    ephemeral: true,
    scenario_id: "scenario-a",
    created_at: "2026-12-28T06:00:00Z",
    confirmed_at: "2026-12-28T06:02:00Z",
    disclaimer: SAFETY_BANNER,
    image_urls: ["/api/samples/scenario_a_rx.png"],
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
      pages_processed: 1,
      raw_items_found: 3,
      duplicates_merged: 0,
      merged_pairs: [],
    },
    extracted_drugs: [],
    strip_items: [],
    unconfirmed_item_ids: [],
    verification: {
      generic_mappings: [
        {
          drug_id: "d1",
          brand_name: "Combiflam",
          generic_molecule: "Ibuprofen",
          strength_mg: 400,
          unit: "mg",
          daily_dose_mg: 1200,
          is_fdc: true,
          source: "fdc_catalog",
        },
        {
          drug_id: "d1",
          brand_name: "Combiflam",
          generic_molecule: "Paracetamol",
          strength_mg: 325,
          unit: "mg",
          daily_dose_mg: 975,
          is_fdc: true,
          source: "fdc_catalog",
        },
      ],
      molecule_loads: [
        {
          generic_molecule: "Paracetamol",
          total_daily_mg: 3775,
          max_safe_daily_mg: 4000,
          unit: "mg",
          source_drugs: ["Dolo 650", "Calpol 500", "Combiflam"],
          exceeds_recommended_max: false,
          ratio_to_max: 0.94,
        },
      ],
      risk_flags: [
        {
          id: "risk-1",
          severity: "CRITICAL",
          type: "DUPLICATE_MOLECULE",
          title: "Duplicate Paracetamol detected across three brands",
          details: "Combined daily Paracetamol load is 3775 mg.",
          involved_drug_ids: ["d1", "d2", "d3"],
          involved_molecules: ["Paracetamol"],
          daily_load_mg: 3775,
          max_safe_daily_mg: 4000,
          citations: [
            {
              title: "FDA Acetaminophen Guidance",
              url: "https://www.fda.gov/",
              source: "OpenFDA",
            },
          ],
          action_required: "Verify with Doctor or Pharmacist before giving doses.",
        },
      ],
      safety_banner: SAFETY_BANNER,
      grounded_sources: [],
      verified_at: "2026-12-28T06:02:00Z",
      engine_mode: "demo",
    },
    strip_matches: [
      {
        id: "sm-1",
        status: "STRENGTH_MISMATCH",
        rx_brand_name: "Metformin",
        rx_strength: "500 mg",
        strip_brand_name: "Metformin",
        strip_strength: "1000 mg",
        message: "Dispensed strip is double the prescribed strength.",
        severity: "HIGH",
        action_required: "Verify with Doctor or Pharmacist.",
      },
    ],
    schedule_timeline: {
      morning: [
        {
          drug_id: "d1",
          brand_name: "Dolo 650",
          dosage_strength: "650 mg",
          dose_count: 1,
          food_relation: "after_food",
          has_risk_flag: true,
          risk_severity: "CRITICAL",
        },
      ],
      afternoon: [],
      night: [],
      as_needed_or_confirm: [
        {
          drug_id: "d4",
          brand_name: "Pan-D",
          dosage_strength: "40/30 mg",
          dose_count: 1,
          food_relation: "before_food",
          has_risk_flag: false,
        },
      ],
    },
  };
}

describe("CarePlan", () => {
  it("renders safety banner, critical FDC load bar, strip mismatch badge, and timeline buckets", () => {
    render(
      <CarePlan
        session={makeVerifiedSession()}
        isExportingFhir={false}
        fhirError={null}
        onExportFhir={vi.fn(async () => null)}
        onOpenVoiceGuide={vi.fn()}
      />,
    );

    expect(screen.getByTestId("safety-banner")).toHaveTextContent(SAFETY_BANNER);
    expect(screen.getByTestId("risk-flag-risk-1")).toHaveTextContent(
      "Duplicate Paracetamol detected across three brands",
    );
    expect(screen.getByTestId("molecule-load-paracetamol")).toHaveTextContent(
      "3775 mg / 4000 mg max",
    );
    expect(screen.getByTestId("strip-match-STRENGTH_MISMATCH")).toHaveTextContent(
      "STRENGTH MISMATCH",
    );
    expect(
      screen.getByTestId("timeline-slot-as-needed-confirm-timing"),
    ).toHaveTextContent("Pan-D");
  });

  it("opens FHIR R4 preview modal when Export FHIR is clicked (INV-09)", async () => {
    const mockBundle: FhirBundle = {
      resourceType: "Bundle",
      id: "bundle-test",
      type: "collection",
      timestamp: "2026-12-28T06:02:00Z",
      entry: [],
    };
    const onExportFhir = vi.fn(async () => mockBundle);

    render(
      <CarePlan
        session={makeVerifiedSession()}
        isExportingFhir={false}
        fhirError={null}
        onExportFhir={onExportFhir}
        onOpenVoiceGuide={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("export-fhir-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("fhir-preview-modal")).toBeInTheDocument();
    });
    expect(screen.getByTestId("fhir-preview-modal")).toHaveTextContent(
      "bundle-test",
    );
  });
});

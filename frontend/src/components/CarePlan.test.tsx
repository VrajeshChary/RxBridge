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
    expect(screen.getAllByTestId("safety-banner")).toHaveLength(1);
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
      screen.getByTestId("timeline-slot-evening-night"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("timeline-slot-as-needed-confirm-timing"),
    ).toHaveTextContent("Pan-D");
  });

  it("expands active-molecule dose math drawer and copies caregiver summary", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const session = makeVerifiedSession();
    if (session.verification?.generic_mappings[1]) {
      session.verification.generic_mappings[1].dose_multiplier_per_day = 3;
    }

    render(
      <CarePlan
        session={session}
        isExportingFhir={false}
        fhirError={null}
        onExportFhir={vi.fn(async () => null)}
        onOpenVoiceGuide={vi.fn()}
      />,
    );

    const toggle = screen.getByTestId("dose-math-toggle-risk-1");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const drawer = screen.getByTestId("dose-math-drawer-risk-1");
    expect(
      screen.getByTestId("dose-formula-paracetamol"),
    ).toHaveTextContent("Combiflam x3 = 3,775 mg / 4,000 mg daily ceiling");
    expect(drawer).toHaveTextContent("325 mg x 3/day = 975 mg");
    expect(drawer).not.toHaveTextContent("Ibuprofen");
    expect(drawer).toHaveTextContent("OpenFDA: FDA Acetaminophen Guidance");
    expect(drawer.querySelector("a")?.getAttribute("href")).toBe("https://www.fda.gov/");
    expect(drawer).not.toHaveTextContent(SAFETY_BANNER);

    fireEvent.click(screen.getByTestId("copy-summary-btn"));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("RxBridge AI Caregiver Summary"),
    );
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

  it("renders Weekly, Tapering, Cancelled sections and new StripMatchStatus badges", () => {
    const session = makeVerifiedSession();
    session.strip_matches.push(
      {
        id: "sm-sub",
        status: "BRAND_SUBSTITUTION",
        rx_brand_name: "Augmentin 625",
        strip_brand_name: "Clavam 625",
        message: "Same active ingredients and strength.",
        severity: "LOW",
        action_required: "Verify with Doctor or Pharmacist.",
      },
      {
        id: "sm-extra",
        status: "UNPRESCRIBED_STRIP",
        strip_brand_name: "ExtraTab 50",
        message: "Not listed on prescription.",
        severity: "MODERATE",
        action_required: "Verify with Doctor or Pharmacist.",
      },
    );
    session.schedule_timeline.weekly = [
      {
        drug_id: "d_mtx",
        brand_name: "Methotrexate",
        dosage_strength: "7.5 mg",
        dose_count: 1,
        dose_unit: "tablets",
        food_relation: "after_food",
        has_risk_flag: true,
        weekly_day_note: "Sundays only",
      },
    ];
    session.schedule_timeline.tapering = [
      {
        drug_id: "d_pred",
        brand_name: "Prednisolone",
        dosage_strength: "10 mg",
        dose_count: 1,
        food_relation: "after_food",
        has_risk_flag: false,
        taper_steps: ["Days 1-3: 40 mg/day", "Days 4-6: 20 mg/day"],
      },
    ];
    session.schedule_timeline.cancelled = [
      {
        drug_id: "d_old",
        brand_name: "OldMed 25",
        dosage_strength: "25 mg",
        dose_count: 0,
        food_relation: "unknown",
        has_risk_flag: false,
      },
    ];

    render(
      <CarePlan
        session={session}
        isExportingFhir={false}
        fhirError={null}
        onExportFhir={vi.fn(async () => null)}
        onOpenVoiceGuide={vi.fn()}
      />,
    );

    expect(screen.getByTestId("weekly-schedule-section")).toHaveTextContent(
      "Sundays only",
    );
    expect(screen.getByTestId("tapering-regimen-section")).toHaveTextContent(
      "Days 1-3: 40 mg/day",
    );
    expect(screen.getByTestId("cancelled-on-rx-section")).toHaveTextContent(
      "OldMed 25",
    );
    expect(screen.getByTestId("strip-match-BRAND_SUBSTITUTION")).toHaveTextContent(
      "BRAND SUBSTITUTION (SAME MOLECULE)",
    );
    expect(screen.getByTestId("strip-match-UNPRESCRIBED_STRIP")).toHaveTextContent(
      "UNLISTED EXTRA STRIP",
    );
  });
});

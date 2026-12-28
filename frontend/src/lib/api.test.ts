import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HitlGateApiError,
  QualityRejectApiError,
  UpstreamAiApiError,
  confirmPrescription,
  exportFhirBundle,
  extractPrescription,
  getHealth,
  parseVoiceServerEvent,
  sendChatMessage,
} from "./api";
import { SAFETY_BANNER } from "../types/rx";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("api boundary validation", () => {
  it("parses HTTP 422 QualityRejectError into QualityRejectApiError (INV-04)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          detail: "The uploaded image is too blurry.",
          code: "IMAGE_QUALITY_REJECTED",
          quality_check: {
            passed: false,
            is_blurry: true,
            is_rotated: false,
            is_non_medical: false,
            laplacian_variance: 12.4,
            resolution_ok: false,
            issues: ["Low resolution"],
            retake_prompt: "Retake in bright light.",
          },
          retake_prompt: "Retake in bright light.",
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );

    const file = new File(["blur"], "blur.png", { type: "image/png" });
    await expect(
      extractPrescription({ files: [file], ephemeral: true }),
    ).rejects.toBeInstanceOf(QualityRejectApiError);
  });

  it("parses HTTP 409 HitlGateError with exact unconfirmed_item_ids (INV-01)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          detail: "Confirm all low-confidence medications first.",
          code: "HITL_CONFIRMATION_REQUIRED",
          unconfirmed_item_ids: ["drug_b2"],
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    try {
      await confirmPrescription("sess-1", { drugs: [] });
      expect.unreachable("Should have thrown HitlGateApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(HitlGateApiError);
      if (err instanceof HitlGateApiError) {
        expect(err.payload.unconfirmed_item_ids).toEqual(["drug_b2"]);
      }
    }
  });

  it("validates FHIR R4 Bundle response shape (INV-09)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          resourceType: "Bundle",
          id: "bundle-1",
          type: "collection",
          timestamp: "2026-12-28T06:00:00Z",
          entry: [
            {
              fullUrl: "urn:uuid:med-1",
              resource: {
                resourceType: "MedicationRequest",
                id: "med-1",
                status: "active",
                intent: "order",
                medicationCodeableConcept: {
                  text: "Dolo 650",
                  coding: [
                    {
                      system: "http://www.nlm.nih.gov/research/umls/rxnorm",
                      display: "Paracetamol 650 mg",
                    },
                  ],
                },
                subject: { reference: "Patient/anonymous" },
                authoredOn: "2026-12-28T06:00:00Z",
                dosageInstruction: [
                  { text: "1 tablet morning, 1 tablet night", asNeededBoolean: false },
                ],
                note: [{ text: SAFETY_BANNER }],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/fhir+json" } },
      ),
    );

    const bundle = await exportFhirBundle("sess-1");
    expect(bundle.resourceType).toBe("Bundle");
    expect(bundle.type).toBe("collection");
    expect(bundle.entry[0]?.resource.medicationCodeableConcept.text).toBe(
      "Dolo 650",
    );
  });

  it("calls /health (never GFE-reserved /healthz) for Cloud Run compatibility", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          status: "ok",
          mode: "live",
          storage: "sqlite",
          version: "1.0.0",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const health = await getHealth();
    expect(fetchSpy).toHaveBeenCalledWith("/health");
    expect(health.mode).toBe("live");
  });

  it("parses structured WS fallback_required event and rejects malformed JSON (INV-07)", () => {
    const valid = parseVoiceServerEvent(
      JSON.stringify({
        type: "fallback_required",
        reason: "GOOGLE_API_KEY not configured",
        chat_endpoint: "/api/chat/sess-1",
        language: "te",
      }),
    );
    expect(valid).not.toBeNull();
    expect(valid?.type).toBe("fallback_required");

    expect(parseVoiceServerEvent("{not-json")).toBeNull();
    expect(parseVoiceServerEvent(JSON.stringify({ type: "unknown_event" }))).toBeNull();
  });

  it("parses HTTP 503 UPSTREAM_AI_UNAVAILABLE into retryable UpstreamAiApiError", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          detail: "Upstream Gemini service timed out.",
          code: "UPSTREAM_AI_UNAVAILABLE",
          retryable: true,
        }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      ),
    );

    try {
      await sendChatMessage("sess-1", { message: "Hello", language: "en" });
      expect.unreachable("Should have thrown UpstreamAiApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(UpstreamAiApiError);
      if (err instanceof UpstreamAiApiError) {
        expect(err.payload.retryable).toBe(true);
      }
    }
  });
});

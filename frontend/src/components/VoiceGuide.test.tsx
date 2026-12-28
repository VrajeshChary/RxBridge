import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceGuide } from "./VoiceGuide";
import { SAFETY_BANNER, type SessionState } from "../types/rx";

function makeVerifiedSession(): SessionState {
  return {
    session_id: "sess-v-1",
    status: "VERIFIED",
    mode: "demo",
    ephemeral: true,
    created_at: "2026-12-28T06:00:00Z",
    disclaimer: SAFETY_BANNER,
    image_urls: [],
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
      raw_items_found: 1,
      duplicates_merged: 0,
      merged_pairs: [],
    },
    extracted_drugs: [],
    strip_items: [],
    unconfirmed_item_ids: [],
    strip_matches: [],
    schedule_timeline: {
      morning: [],
      afternoon: [],
      night: [],
      as_needed_or_confirm: [],
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("VoiceGuide", () => {
  it("switches language pills, shows Tenglish/Hinglish quick chips, and posts grounded chat (INV-08)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session_id: "sess-v-1",
          language: "te",
          reply: "Dolo 650 and Calpol 500 rendintilo Paracetamol undi. Doctor ni adagandi.",
          cited_risk_ids: ["risk-1"],
          cited_drug_ids: ["d1", "d2"],
          citations: [
            {
              title: "FDC Engine",
              url: "https://openfda.gov/",
              source: "OpenFDA",
            },
          ],
          disclaimer: SAFETY_BANNER,
          mode: "demo",
          tts_hint_lang: "te-IN",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<VoiceGuide session={makeVerifiedSession()} />);

    fireEvent.click(screen.getByTestId("lang-pill-te"));
    const chips = screen.getAllByTestId("quick-ask-chip");
    expect(chips[0]).toHaveTextContent("Ee tablets kalipi vesukovacha?");

    fireEvent.click(chips[0]!);
    await waitFor(() => {
      expect(screen.getByTestId("chat-msg-assistant")).toHaveTextContent(
        "Paracetamol",
      );
    });
    expect(screen.getByTestId("chat-msg-assistant")).toHaveTextContent(
      SAFETY_BANNER,
    );
  });

  it("degrades cleanly to fallback text Q&A when WS emits fallback_required (INV-07)", async () => {
    class MockWebSocket {
      static readonly OPEN = 1;
      readyState = 1;
      binaryType = "arraybuffer";
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      constructor() {
        setTimeout(() => {
          this.onmessage?.(
            new MessageEvent("message", {
              data: JSON.stringify({
                type: "fallback_required",
                reason: "GOOGLE_API_KEY not configured",
                chat_endpoint: "/api/chat/sess-v-1",
                language: "en",
              }),
            }),
          );
        }, 0);
      }

      send() {
        // no-op
      }

      close() {
        this.onclose?.();
      }
    }

    vi.stubGlobal("WebSocket", MockWebSocket);

    render(<VoiceGuide session={makeVerifiedSession()} />);
    fireEvent.click(screen.getByTestId("mic-start-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("voice-fallback-banner")).toBeInTheDocument();
    });
    expect(screen.getByTestId("voice-status-badge")).toHaveTextContent(
      "Text Q&A + Browser TTS",
    );
  });
});

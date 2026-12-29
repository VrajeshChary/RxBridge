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

  it("renders Markdown bold and bullets cleanly without raw asterisks", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session_id: "sess-v-1",
          language: "en",
          reply: "**Paracetamol Alert:**\n* Dolo 650\n* Calpol 500",
          cited_risk_ids: ["risk-1"],
          cited_drug_ids: ["d1", "d2"],
          citations: [],
          disclaimer: SAFETY_BANNER,
          mode: "live",
          tts_hint_lang: "en-IN",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<VoiceGuide session={makeVerifiedSession()} />);
    fireEvent.click(screen.getAllByTestId("quick-ask-chip")[0]!);

    await waitFor(() => {
      expect(screen.getByTestId("chat-msg-assistant")).toBeInTheDocument();
    });
    const bubble = screen.getByTestId("chat-msg-assistant");
    expect(bubble.querySelector("strong")?.textContent).toBe("Paracetamol Alert:");
    expect(bubble.querySelectorAll("li").length).toBe(2);
    expect(bubble.textContent).not.toContain("**");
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
      "Text + TTS Fallback",
    );
  });

  it("attempts two auto-reconnects on unexpected WS close before falling back", async () => {
    let connectionCount = 0;

    class FlakyWebSocket {
      static readonly OPEN = 1;
      readyState = 1;
      binaryType = "arraybuffer";
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      constructor() {
        connectionCount += 1;
        setTimeout(() => {
          this.onclose?.();
        }, 0);
      }

      send() {
        // no-op
      }

      close() {
        // no-op
      }
    }

    vi.stubGlobal("WebSocket", FlakyWebSocket);
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: vi.fn() }],
        })),
      },
      configurable: true,
    });
    vi.stubGlobal(
      "AudioContext",
      class MockAudioContext {
        sampleRate = 48000;
        createMediaStreamSource() {
          return { connect: vi.fn() };
        }
        createScriptProcessor() {
          return { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
        }
        destination = {};
        async close() {
          return undefined;
        }
      },
    );

    render(<VoiceGuide session={makeVerifiedSession()} />);
    fireEvent.click(screen.getByTestId("mic-start-btn"));

    await waitFor(
      () => {
        expect(screen.getByTestId("voice-fallback-banner")).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
    expect(connectionCount).toBe(3);
    expect(screen.getByTestId("voice-status-badge")).toHaveTextContent(
      "Text + TTS Fallback",
    );
  });

  it("uses neutral slate styling for fallback status badge and exact chips across en/te/hi/ta", () => {
    render(<VoiceGuide session={makeVerifiedSession()} />);

    expect(screen.getAllByTestId("quick-ask-chip").map((c) => c.textContent)).toEqual([
      "Which medicines contain paracetamol?",
      "Can I take these tablets together?",
      "Which medicines should I take before food?",
      "Summarize my daily schedule.",
    ]);

    fireEvent.click(screen.getByTestId("lang-pill-te"));
    expect(screen.getAllByTestId("quick-ask-chip")[0]).toHaveTextContent(
      "Ee tablets kalipi vesukovacha?",
    );

    fireEvent.click(screen.getByTestId("lang-pill-hi"));
    expect(screen.getAllByTestId("quick-ask-chip")[0]).toHaveTextContent(
      "Kya main yeh khali pet le sakta hoon?",
    );

    fireEvent.click(screen.getByTestId("lang-pill-ta"));
    expect(screen.getAllByTestId("quick-ask-chip")[0]).toHaveTextContent(
      "Idhai saapittapin edukkanuma?",
    );
  });

  it("renders fallback badge with neutral slate classes (no amber)", async () => {
    vi.stubGlobal("WebSocket", class {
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
              data: JSON.stringify({ type: "fallback_required", reason: "offline" }),
            }),
          );
        }, 0);
      }
      send() {}
      close() {
        this.onclose?.();
      }
    });

    render(<VoiceGuide session={makeVerifiedSession()} />);
    fireEvent.click(screen.getByTestId("mic-start-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("voice-fallback-banner")).toBeInTheDocument();
    });
    const badge = screen.getByTestId("voice-status-badge");
    expect(badge.className).toContain("bg-surface-muted");
    expect(badge.className).not.toContain("bg-amber-fill");
  });

  it("distinguishes OpenFDA citation labels and avoids duplicate Verify with Doctor or Pharmacist lines", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session_id: "sess-v-1",
          language: "en",
          reply: "Dolo 650 and Calpol 500 share Paracetamol. Verify with Doctor or Pharmacist.",
          cited_risk_ids: ["risk-1"],
          cited_drug_ids: ["d1", "d2"],
          citations: [
            {
              title: "OpenFDA Drug Label: ACETAMINOPHEN",
              url: "https://api.fda.gov/drug/label.json",
              source: "OpenFDA",
            },
            {
              title: "OpenFDA Drug Label: IBUPROFEN",
              url: "https://api.fda.gov/drug/label.json",
              source: "OpenFDA",
            },
          ],
          disclaimer: SAFETY_BANNER,
          mode: "live",
          tts_hint_lang: "en-IN",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<VoiceGuide session={makeVerifiedSession()} />);
    fireEvent.click(screen.getAllByTestId("quick-ask-chip")[0]!);

    await waitFor(() => {
      expect(screen.getByTestId("chat-msg-assistant")).toBeInTheDocument();
    });
    const bubble = screen.getByTestId("chat-msg-assistant");
    expect(bubble).toHaveTextContent("OpenFDA: Acetaminophen");
    expect(bubble).toHaveTextContent("OpenFDA: Ibuprofen");
    const disclaimerMatches =
      bubble.textContent?.match(/verify with doctor or pharmacist/gi) ?? [];
    expect(disclaimerMatches).toHaveLength(1);
  });

  it("supports Kannada and Malayalam pills and shows retryable HTTP 503 banner without entering fallback", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            detail: "Gemini chat unavailable.",
            code: "UPSTREAM_AI_UNAVAILABLE",
            retryable: true,
          }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session_id: "sess-v-1",
            language: "kn",
            reply: "Doctor salahe padeyiri.",
            cited_risk_ids: [],
            cited_drug_ids: [],
            citations: [],
            disclaimer: SAFETY_BANNER,
            mode: "live",
            tts_hint_lang: "kn-IN",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    render(<VoiceGuide session={makeVerifiedSession()} />);
    expect(screen.getByTestId("lang-pill-kn")).toHaveTextContent("ಕನ್ನಡ");
    expect(screen.getByTestId("lang-pill-ml")).toHaveTextContent("മലയാളം");

    fireEvent.click(screen.getByTestId("lang-pill-kn"));
    fireEvent.click(screen.getAllByTestId("quick-ask-chip")[0]!);

    await waitFor(() => {
      expect(screen.getByTestId("chat-retry-btn")).toBeInTheDocument();
    });
    expect(screen.getByTestId("voice-status-badge")).toHaveTextContent("Ready");

    fireEvent.click(screen.getByTestId("chat-retry-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("chat-msg-assistant")).toHaveTextContent(
        "Doctor salahe padeyiri.",
      );
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("merges streaming model_transcript deltas into one bubble per turn and starts a new bubble after turn_complete", async () => {
    class StreamingWebSocket {
      static readonly OPEN = 1;
      readyState = 1;
      binaryType = "arraybuffer";
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      constructor() {
        setTimeout(() => {
          this.emit({ type: "ready", language: "en" });
          this.emit({ type: "model_transcript", text: "Always" });
          this.emit({ type: "model_transcript", text: " verify" });
          this.emit({ type: "model_transcript", text: " with your doctor." });
          this.emit({ type: "turn_complete", language: "en" });
          this.emit({ type: "model_transcript", text: "Next turn reply." });
        }, 0);
      }

      emit(payload: Record<string, unknown>) {
        this.onmessage?.(
          new MessageEvent("message", { data: JSON.stringify(payload) }),
        );
      }

      send() {
        // no-op
      }

      close() {
        this.onclose?.();
      }
    }

    vi.stubGlobal("WebSocket", StreamingWebSocket);
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: vi.fn() }],
        })),
      },
      configurable: true,
    });
    vi.stubGlobal(
      "AudioContext",
      class MockAudioContext {
        sampleRate = 48000;
        createMediaStreamSource() {
          return { connect: vi.fn() };
        }
        createScriptProcessor() {
          return { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null };
        }
        destination = {};
        async close() {
          return undefined;
        }
      },
    );

    render(<VoiceGuide session={makeVerifiedSession()} />);
    fireEvent.click(screen.getByTestId("mic-start-btn"));

    await waitFor(() => {
      expect(screen.getAllByTestId("chat-msg-assistant")).toHaveLength(2);
    });
    const bubbles = screen.getAllByTestId("chat-msg-assistant");
    expect(bubbles[0]).toHaveTextContent("Always verify with your doctor.");
    expect(bubbles[1]).toHaveTextContent("Next turn reply.");
  });
});

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ExternalLink,
  Hand,
  MessageSquare,
  Mic,
  MicOff,
  RefreshCw,
  Send,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  SAFETY_BANNER,
  type LanguageCode,
  type RiskCitation,
  type SessionState,
} from "../types/rx";
import {
  UpstreamAiApiError,
  buildVoiceWsUrl,
  parseVoiceServerEvent,
  sendChatMessage,
} from "../lib/api";
import {
  PcmPlaybackQueue,
  downsampleTo16k,
  float32ToInt16Pcm,
  speakWithGeminiOrBrowserTts,
  stopAllTts,
} from "../lib/audio";
import { getLanguageMeta, isValidExternalUrl } from "../lib/domain";

export interface VoiceGuideProps {
  session: SessionState;
}

type VoiceConnectionState =
  | "idle"
  | "connecting"
  | "live"
  | "speaking"
  | "reconnecting"
  | "fallback";

interface GuideMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  language: LanguageCode;
  ttsLocale?: string;
  citedRiskIds?: string[];
  citations?: RiskCitation[];
  disclaimer?: string;
  retryText?: string;
}

const LANGUAGES: readonly LanguageCode[] = ["en", "te", "hi", "ta", "kn", "ml"];

const SHORT_PLACEHOLDERS: Record<LanguageCode, string> = {
  en: "Ask about your medicines...",
  te: "Telugu lo adagandi...",
  hi: "Hindi mein poochhein...",
  ta: "Tamil-il kelungal...",
  kn: "Kannada alli keli...",
  ml: "Malayalam-il chodikku...",
};

function createId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatCitationBadgeLabel(citation: RiskCitation): string {
  const title = citation.title.trim();
  const fdaMatch = /^OpenFDA\s+Drug\s+Label:\s*(.+)$/i.exec(title);
  if (fdaMatch?.[1]) {
    const formatted = fdaMatch[1]
      .trim()
      .toLowerCase()
      .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
    const shortened =
      formatted.length > 20 ? `${formatted.slice(0, 18)}...` : formatted;
    return `OpenFDA: ${shortened}`;
  }
  if (title.length > 0 && title.toLowerCase() !== citation.source.toLowerCase()) {
    const candidate = `${citation.source}: ${title}`;
    return candidate.length > 28 ? `${candidate.slice(0, 25)}...` : candidate;
  }
  return citation.source;
}

/**
 * Safely renders inline **bold** segments as React <strong> elements
 * without dangerouslySetInnerHTML.
 */
function renderInlineBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function FormattedReplyText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: Array<{ kind: "list"; items: string[] } | { kind: "para"; text: string }> = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      const item = bulletMatch[1] ?? "";
      const prev = blocks[blocks.length - 1];
      if (prev && prev.kind === "list") {
        prev.items.push(item);
      } else {
        blocks.push({ kind: "list", items: [item] });
      }
    } else {
      const cleanHeading = trimmed.replace(/^#{1,6}\s+/, "");
      blocks.push({ kind: "para", text: cleanHeading });
    }
  }

  return (
    <div className="space-y-2">
      {blocks.map((block, idx) =>
        block.kind === "list" ? (
          <ul key={idx} className="list-disc space-y-1 pl-5">
            {block.items.map((item, itemIdx) => (
              <li key={itemIdx}>{renderInlineBold(item)}</li>
            ))}
          </ul>
        ) : (
          <p key={idx}>{renderInlineBold(block.text)}</p>
        ),
      )}
    </div>
  );
}

function appendTranscriptDelta(existing: string, delta: string): string {
  if (!existing) return delta.trimStart();
  if (!delta) return existing;
  if (/\s$/.test(existing) || /^\s/.test(delta) || /^[.,!?;:)\]}"'’”]/.test(delta)) {
    return existing + delta;
  }
  return `${existing} ${delta}`;
}

export function VoiceGuide({ session }: VoiceGuideProps) {
  const [language, setLanguage] = useState<LanguageCode>("en");
  const [connState, setConnState] = useState<VoiceConnectionState>("idle");
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [messages, setMessages] = useState<GuideMessage[]>([]);
  const [inputText, setInputText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [isSpeakingTts, setIsSpeakingTts] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playbackRef = useRef<PcmPlaybackQueue | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const activeLiveAssistantIdRef = useRef<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const manualStopRef = useRef<boolean>(false);
  const reconnectAttemptsRef = useRef<number>(0);
  const fallbackTriggeredRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const pingIntervalRef = useRef<number | null>(null);

  const RECONNECT_DELAYS_MS: readonly number[] = [600, 1500];
  const WS_PING_INTERVAL_MS = 45_000;

  const langMeta = getLanguageMeta(language);

  useEffect(() => {
    const container = messagesContainerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    return () => {
      manualStopRef.current = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (pingIntervalRef.current !== null) {
        window.clearInterval(pingIntervalRef.current);
      }
      teardownVoiceSession();
      playbackRef.current?.dispose();
      stopAllTts();
    };
  }, []);

  function startPingLoop() {
    if (pingIntervalRef.current !== null) {
      window.clearInterval(pingIntervalRef.current);
    }
    pingIntervalRef.current = window.setInterval(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: "ping" }));
      }
    }, WS_PING_INTERVAL_MS);
  }

  function teardownVoiceSession() {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (pingIntervalRef.current !== null) {
      window.clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close();
      audioCtxRef.current = null;
    }
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.stop();
      }
      micStreamRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // Socket may already be closed.
      }
      wsRef.current = null;
    }
    playbackRef.current?.interrupt();
    activeLiveAssistantIdRef.current = null;
  }

  function enterFallback(reason: string) {
    fallbackTriggeredRef.current = true;
    teardownVoiceSession();
    setConnState("fallback");
    setFallbackReason(reason);
  }

  function scheduleReconnectOrFallback(reason: string) {
    if (manualStopRef.current || fallbackTriggeredRef.current) {
      return;
    }
    const attemptIndex = reconnectAttemptsRef.current;
    const delayMs = RECONNECT_DELAYS_MS[attemptIndex];
    if (delayMs !== undefined) {
      reconnectAttemptsRef.current = attemptIndex + 1;
      teardownVoiceSession();
      setConnState("reconnecting");
      reconnectTimerRef.current = window.setTimeout(() => {
        if (!manualStopRef.current && !fallbackTriggeredRef.current) {
          void startLiveVoice(true);
        }
      }, delayMs);
      return;
    }
    enterFallback(reason);
  }

  function handleInterrupt() {
    playbackRef.current?.interrupt();
    stopAllTts();
    activeLiveAssistantIdRef.current = null;
    setIsSpeakingTts(false);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "end_turn" }));
    }
    if (connState === "speaking") {
      setConnState("live");
    }
  }

  async function startLiveVoice(isReconnect = false, langOverride?: LanguageCode) {
    const targetLang = langOverride ?? language;
    if (!isReconnect) {
      manualStopRef.current = false;
      reconnectAttemptsRef.current = 0;
      fallbackTriggeredRef.current = false;
      setFallbackReason(null);
      setConnState("connecting");
    }

    if (typeof WebSocket === "undefined") {
      enterFallback("WebSocket voice is unavailable in this browser. Switched to grounded text Q&A.");
      return;
    }

    if (playbackRef.current === null) {
      playbackRef.current = new PcmPlaybackQueue(24000);
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(buildVoiceWsUrl(session.session_id, targetLang));
      ws.binaryType = "arraybuffer";
    } catch {
      scheduleReconnectOrFallback(
        "Unable to open live voice socket. Switched to grounded text Q&A.",
      );
      return;
    }

    wsRef.current = ws;

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        if (event.data.byteLength > 0) {
          playbackRef.current?.enqueue(event.data);
          setConnState("speaking");
        }
        return;
      }

      if (typeof event.data !== "string") return;
      const parsed = parseVoiceServerEvent(event.data);
      if (!parsed) return;

      switch (parsed.type) {
        case "ready":
          reconnectAttemptsRef.current = 0;
          startPingLoop();
          setConnState("live");
          break;
        case "transcript":
          if (parsed.text) {
            activeLiveAssistantIdRef.current = null;
            const textVal = parsed.text;
            setMessages((prev) => [
              ...prev,
              { id: createId(), role: "user", text: textVal, language: targetLang },
            ]);
          }
          break;
        case "model_transcript":
          if (parsed.text) {
            const chunk = parsed.text;
            const activeId = activeLiveAssistantIdRef.current;
            if (activeId) {
              setMessages((prev) => {
                const idx = prev.findIndex((m) => m.id === activeId);
                if (idx === -1) {
                  return [
                    ...prev,
                    {
                      id: activeId,
                      role: "assistant",
                      text: chunk.trimStart(),
                      language: targetLang,
                      disclaimer: SAFETY_BANNER,
                    },
                  ];
                }
                const next = [...prev];
                const cur = next[idx]!;
                next[idx] = {
                  ...cur,
                  text: appendTranscriptDelta(cur.text, chunk),
                };
                return next;
              });
            } else {
              const newId = createId();
              activeLiveAssistantIdRef.current = newId;
              setMessages((prev) => [
                ...prev,
                {
                  id: newId,
                  role: "assistant",
                  text: chunk.trimStart(),
                  language: targetLang,
                  disclaimer: SAFETY_BANNER,
                },
              ]);
            }
          }
          break;
        case "turn_complete":
          activeLiveAssistantIdRef.current = null;
          setConnState("live");
          break;
        case "fallback_required":
          enterFallback(
            parsed.reason ??
              "Live voice mode is offline. Switched to grounded text Q&A with browser voice playback.",
          );
          break;
        case "error":
          scheduleReconnectOrFallback(
            parsed.reason ??
              parsed.text ??
              "Live voice encountered an error. Switched to grounded text Q&A.",
          );
          break;
        default: {
          const _exhaustive: never = parsed;
          return _exhaustive;
        }
      }
    };

    ws.onerror = () => {
      scheduleReconnectOrFallback(
        "Live voice connection failed. Using grounded text Q&A with browser TTS.",
      );
    };

    ws.onclose = () => {
      if (wsRef.current !== ws) {
        return;
      }
      if (fallbackTriggeredRef.current) {
        setConnState("fallback");
        return;
      }
      if (manualStopRef.current) {
        setConnState("idle");
        return;
      }
      scheduleReconnectOrFallback(
        "Live voice disconnected unexpectedly. Switched to grounded text Q&A with browser TTS.",
      );
    };

    // Attempt microphone capture; degrade cleanly to text mode if denied or unavailable
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      enterFallback(
        "Microphone access is unavailable in this environment. Using grounded text Q&A.",
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      micStreamRef.current = stream;

      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      processor.onaudioprocess = (audioEvent) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const channel = audioEvent.inputBuffer.getChannelData(0);
        const downsampled = downsampleTo16k(channel, audioCtx.sampleRate);
        const pcmBuffer = float32ToInt16Pcm(downsampled);
        ws.send(pcmBuffer);
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);
      setConnState((prev) =>
        prev === "fallback" || prev === "reconnecting" ? prev : "live",
      );
    } catch {
      enterFallback(
        "Microphone permission denied. Switched to grounded text Q&A with browser voice playback.",
      );
    }
  }

  function stopLiveVoice() {
    manualStopRef.current = true;
    teardownVoiceSession();
    setConnState((prev) => (prev === "fallback" ? "fallback" : "idle"));
  }

  function switchLanguage(nextLang: LanguageCode) {
    setLanguage(nextLang);
    stopAllTts();
    setIsSpeakingTts(false);
    if (connState === "live" || connState === "speaking") {
      // Reconnect so Gemini Live binds the new language's native studio voice.
      manualStopRef.current = true;
      teardownVoiceSession();
      void startLiveVoice(false, nextLang);
    }
  }

  async function submitQuestion(textToSend: string) {
    const trimmed = textToSend.trim();
    if (trimmed.length === 0 || isSending) return;

    setInputText("");
    activeLiveAssistantIdRef.current = null;
    setMessages((prev) => [
      ...prev,
      { id: createId(), role: "user", text: trimmed, language },
    ]);

    // If Live WS is active, also send text turn over socket; otherwise use HTTP /api/chat
    if (
      connState === "live" &&
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN
    ) {
      wsRef.current.send(
        JSON.stringify({ type: "text_turn", text: trimmed, language }),
      );
      return;
    }

    setIsSending(true);
    try {
      const response = await sendChatMessage(session.session_id, {
        message: trimmed,
        language,
      });

      const assistantMsg: GuideMessage = {
        id: createId(),
        role: "assistant",
        text: response.reply,
        language: response.language,
        ttsLocale: response.tts_hint_lang,
        citedRiskIds: response.cited_risk_ids,
        citations: response.citations,
        disclaimer: response.disclaimer,
      };
      setMessages((prev) => [...prev, assistantMsg]);

      if (autoSpeak) {
        void speakWithGeminiOrBrowserTts(
          response.reply,
          response.language,
          response.tts_hint_lang,
          session.mode === "live",
          () => setIsSpeakingTts(true),
          () => setIsSpeakingTts(false),
        );
      }
    } catch (err) {
      const retryable = err instanceof UpstreamAiApiError && err.payload.retryable;
      const errText =
        err instanceof Error ? err.message : "Unable to answer right now.";
      setMessages((prev) => [
        ...prev,
        {
          id: createId(),
          role: "system",
          text: errText,
          language,
          retryText: retryable ? trimmed : undefined,
        },
      ]);
    } finally {
      setIsSending(false);
    }
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    void submitQuestion(inputText);
  }

  const isOrbActive = connState === "live" || connState === "speaking" || isSpeakingTts;

  return (
    <section className="rx-fade-in mx-auto max-w-7xl px-4 pt-6 pb-[env(safe-area-inset-bottom)] sm:px-6 lg:px-8">
      {/* Header + Language pills */}
      <div className="mb-5 flex flex-col gap-3 border-b border-border pb-4 lg:mb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-[1.5rem] font-semibold tracking-[-0.025em] text-ink sm:text-[1.85rem]">
            Ask About Your Medicines
          </h1>
          <p className="text-muted-accessible mt-1 text-[0.9rem] text-ink-muted">
            1. Pick your language below. 2. Tap &ldquo;Tap to Speak&rdquo; or tap any question.
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[0.74rem] font-semibold uppercase tracking-wide text-ink-subtle">
            Choose Language:
          </span>
          <div
            role="group"
            aria-label="Select guidance language"
            className="flex flex-wrap items-center gap-1.5"
          >
            {LANGUAGES.map((code) => {
              const meta = getLanguageMeta(code);
              const active = language === code;
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => switchLanguage(code)}
                  data-testid={`lang-pill-${code}`}
                  aria-pressed={active}
                  className={`inline-flex min-h-[44px] items-center justify-center rounded-full border px-3.5 py-1.5 text-[0.86rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
                    active
                      ? "border-teal bg-teal text-canvas"
                      : "border-border bg-canvas text-ink hover:bg-surface"
                  }`}
                >
                  {meta.nativeLabel}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        {/* LEFT: Compact horizontal bar on < lg; full concentric Waveform Orb card on lg+ */}
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2.5 rounded-2xl border border-border bg-surface p-4 sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 lg:col-span-5 lg:flex-col lg:flex-nowrap lg:items-center lg:justify-between lg:gap-0 lg:p-6">
          {/* Status badge: beside orb on < lg, top centered on lg+ */}
          <div className="col-start-2 row-start-1 flex flex-wrap items-center justify-start gap-2 sm:order-2 sm:mr-auto lg:order-1 lg:mr-0 lg:w-full lg:justify-center">
            <span
              data-testid="voice-status-badge"
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[0.74rem] font-semibold uppercase tracking-wider ${
                isOrbActive
                  ? "border-teal/40 bg-teal-tint text-teal-dark"
                  : connState === "fallback" || connState === "reconnecting"
                    ? "border-border-strong bg-surface-muted text-ink"
                    : "border-border-strong bg-canvas text-ink-muted"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isOrbActive ? "bg-teal" : "bg-ink-subtle"
                }`}
              />
              {connState === "live"
                ? "Listening"
                : connState === "speaking" || isSpeakingTts
                  ? "Speaking"
                  : connState === "connecting"
                    ? "Connecting"
                    : connState === "reconnecting"
                      ? "Reconnecting"
                      : connState === "fallback"
                        ? "Text + TTS Fallback"
                        : "Ready"}
            </span>
          </div>

          {/* Flat SVG concentric Waveform Orb: compact h-14 w-14 on < lg, full h-48 w-48 xl:h-56 xl:w-56 on lg+ */}
          <div className="col-start-1 row-start-1 flex items-center justify-center sm:order-1 lg:order-2 lg:my-6">
            <svg
              viewBox="0 0 220 220"
              className="h-14 w-14 shrink-0 lg:h-48 lg:w-48 xl:h-56 xl:w-56"
              aria-hidden="true"
            >
              <circle
                cx="110"
                cy="110"
                r="92"
                fill="none"
                stroke={isOrbActive ? "#0D9488" : "#CBD5E1"}
                strokeWidth="1.5"
                strokeOpacity={isOrbActive ? 0.35 : 0.6}
                className={isOrbActive ? "rx-orb-ring-outer" : ""}
              />
              <circle
                cx="110"
                cy="110"
                r="70"
                fill={isOrbActive ? "#CCFBF1" : "#F1F5F9"}
                fillOpacity={isOrbActive ? 0.48 : 0.8}
                stroke={isOrbActive ? "#0D9488" : "#CBD5E1"}
                strokeWidth="1.5"
                className={isOrbActive ? "rx-orb-ring-inner" : ""}
              />
              <circle
                cx="110"
                cy="110"
                r="46"
                fill={isOrbActive ? "#0D9488" : "#0F172A"}
              />
              {/* Clean 5-bar waveform motif */}
              {[
                { x: 92, h: isOrbActive ? 22 : 12 },
                { x: 101, h: isOrbActive ? 34 : 18 },
                { x: 110, h: isOrbActive ? 42 : 24 },
                { x: 119, h: isOrbActive ? 30 : 18 },
                { x: 128, h: isOrbActive ? 20 : 12 },
              ].map((bar) => (
                <rect
                  key={bar.x}
                  x={bar.x - 2}
                  y={110 - bar.h / 2}
                  width="4"
                  height={bar.h}
                  rx="2"
                  fill="#FFFFFF"
                />
              ))}
            </svg>
          </div>

          <div className="col-span-2 row-start-2 flex w-full flex-col gap-2 sm:order-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center lg:w-full lg:flex-col lg:gap-3">
            <div className="flex items-center gap-2 lg:justify-center lg:gap-2.5">
              {connState === "live" ||
              connState === "speaking" ||
              connState === "connecting" ||
              connState === "reconnecting" ? (
                <button
                  type="button"
                  onClick={stopLiveVoice}
                  data-testid="mic-stop-btn"
                  className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-crimson px-4 py-2.5 text-[0.9rem] font-semibold text-canvas transition-colors hover:bg-crimson/90 sm:flex-none sm:px-5 lg:text-[0.88rem]"
                >
                  <MicOff className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Stop Speaking</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void startLiveVoice()}
                  data-testid="mic-start-btn"
                  className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-teal px-4 py-2.5 text-[0.9rem] font-semibold text-canvas transition-colors hover:bg-teal-dark sm:flex-none sm:px-5 lg:text-[0.88rem]"
                >
                  <Mic className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Tap to Speak</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleInterrupt}
                disabled={!isOrbActive}
                data-testid="barge-in-btn"
                className="inline-flex min-h-[48px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-border-strong bg-canvas px-3.5 py-2.5 text-[0.85rem] font-medium text-ink transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-45 sm:px-4"
              >
                <Hand className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Pause</span>
              </button>
            </div>

            <div className="flex items-center justify-start sm:justify-center">
              <button
                type="button"
                onClick={() => {
                  if (autoSpeak) {
                    stopAllTts();
                    setIsSpeakingTts(false);
                  }
                  setAutoSpeak((v) => !v);
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2.5 py-1 text-[0.78rem] font-medium text-ink-muted hover:bg-surface-muted hover:text-ink"
              >
                {autoSpeak ? (
                  <Volume2 className="h-3.5 w-3.5 shrink-0 text-teal" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5 shrink-0 text-ink-subtle" aria-hidden="true" />
                )}
                <span>
                  Read answers aloud: {autoSpeak ? "On" : "Off"}
                </span>
              </button>
            </div>
          </div>

          {fallbackReason !== null && (
            <div
              data-testid="voice-fallback-banner"
              className="col-span-2 row-start-3 w-full rounded-xl border border-border-strong bg-surface-muted px-3.5 py-2.5 text-[0.8rem] text-ink sm:order-4 sm:basis-full lg:mt-3"
            >
              <p className="font-semibold text-ink">
                Text + TTS fallback active
              </p>
              <p className="mt-0.5 text-ink-muted">
                Live mic is unavailable right now — type or tap a question below and tap &ldquo;Listen&rdquo; to hear answers aloud.
              </p>
            </div>
          )}
        </div>

        {/* RIGHT: Grounded Q&A transcript + Quick-Ask chips */}
        <div className="flex h-[480px] max-h-[72dvh] flex-col overflow-hidden rounded-2xl border border-border bg-canvas sm:h-[540px] lg:col-span-7 lg:h-[600px] lg:max-h-[78dvh]">
          <div className="flex items-center justify-between border-b border-border bg-surface px-4 py-3">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-teal" aria-hidden="true" />
              <h2 className="text-[0.92rem] font-semibold text-ink">
                Grounded Q&amp;A ({langMeta.englishLabel})
              </h2>
            </div>
            <span className="text-[0.74rem] text-ink-subtle">
              Session {session.session_id.slice(-8)}
            </span>
          </div>

          {/* Messages */}
          <div ref={messagesContainerRef} className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center py-8 text-center">
                <p className="text-[0.92rem] font-medium text-ink">
                  Tap a quick question below or start typing.
                </p>
                <p className="mt-1 max-w-md text-[0.82rem] text-ink-subtle">
                  Ask in Tenglish or Hinglish. Answers use only your verified prescription and safety alerts.
                </p>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  data-testid={`chat-msg-${msg.role}`}
                  className={`flex flex-col ${
                    msg.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-4 py-3 text-[0.88rem] leading-relaxed ${
                      msg.role === "user"
                        ? "bg-ink text-canvas"
                        : msg.role === "system"
                          ? "border border-crimson-border/50 bg-crimson-fill text-crimson"
                          : "border border-border bg-surface text-ink"
                    }`}
                  >
                    {msg.role === "assistant" ? (
                      <FormattedReplyText text={msg.text} />
                    ) : (
                      <p className="whitespace-pre-wrap">{msg.text}</p>
                    )}

                    {msg.role === "system" && msg.retryText && (
                      <button
                        type="button"
                        disabled={isSending}
                        onClick={() => void submitQuestion(msg.retryText ?? "")}
                        data-testid="chat-retry-btn"
                        className="mt-2 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-[0.76rem] font-semibold text-canvas transition-colors hover:bg-teal disabled:opacity-50"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    )}

                    {msg.role === "assistant" && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border pt-2">
                        {msg.citedRiskIds && msg.citedRiskIds.length > 0 && (
                          <span className="rounded bg-crimson-fill px-1.5 py-0.5 text-[0.68rem] font-semibold text-crimson">
                            Cites {msg.citedRiskIds.length}{" "}
                            {msg.citedRiskIds.length === 1 ? "alert" : "alerts"}
                          </span>
                        )}
                        {msg.citations?.map((c, idx) => {
                          const label = formatCitationBadgeLabel(c);
                          return isValidExternalUrl(c.url) ? (
                            <a
                              key={`${c.title}-${idx}`}
                              href={c.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={c.title}
                              className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-canvas px-2 py-0.5 text-[0.68rem] font-medium text-ink-muted hover:border-teal hover:text-teal-dark"
                            >
                              <span>{label}</span>
                              <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                            </a>
                          ) : (
                            <span
                              key={`${c.title}-${idx}`}
                              title={c.title}
                              className="rounded-full border border-border-strong bg-canvas px-2 py-0.5 text-[0.68rem] font-medium text-ink-muted"
                            >
                              {label}
                            </span>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() =>
                            void speakWithGeminiOrBrowserTts(
                              msg.text,
                              msg.language,
                              msg.ttsLocale ?? langMeta.ttsLocale,
                              session.mode === "live",
                              () => setIsSpeakingTts(true),
                              () => setIsSpeakingTts(false),
                            )
                          }
                          aria-label="Read answer aloud"
                          className="ml-auto inline-flex min-h-[40px] items-center gap-1 rounded-md px-2.5 py-1 text-[0.74rem] font-medium text-teal-dark hover:bg-teal-tint"
                        >
                          <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>Listen</span>
                        </button>
                      </div>
                    )}

                    {msg.role === "assistant" &&
                      msg.disclaimer &&
                      !msg.text
                        .toLowerCase()
                        .includes("verify with doctor or pharmacist") && (
                        <p className="mt-1.5 text-[0.72rem] font-semibold text-teal-dark">
                          {msg.disclaimer}
                        </p>
                      )}
                  </div>
                </div>
              ))
            )}
            <div ref={scrollEndRef} />
          </div>

          {/* Language-specific Quick-Ask Chips (INV-08) */}
          <div className="border-t border-border bg-surface/60 px-4 py-2.5">
            <p className="mb-1.5 text-[0.74rem] font-semibold uppercase tracking-wide text-ink-subtle">
              Tap a common question:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {langMeta.quickAsks.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={isSending}
                  onClick={() => void submitQuestion(chip)}
                  data-testid="quick-ask-chip"
                  className="inline-flex min-h-[40px] items-center rounded-full border border-border-strong bg-canvas px-3 py-1.5 text-left text-[0.78rem] font-medium text-ink transition-colors hover:border-teal hover:bg-teal-tint hover:text-teal-dark disabled:opacity-50"
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>

          {/* Input composer */}
          <form
            onSubmit={handleFormSubmit}
            className="flex items-center gap-2 border-t border-border bg-canvas p-3"
          >
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder={SHORT_PLACEHOLDERS[language]}
              data-testid="chat-input"
              className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-border bg-surface px-3.5 py-2 text-[1rem] text-ink placeholder:text-ink-subtle focus:border-teal focus:bg-canvas focus:outline-none focus:ring-1 focus:ring-teal xl:min-h-[40px] xl:text-[0.88rem]"
            />
            <button
              type="submit"
              disabled={isSending || inputText.trim().length === 0}
              data-testid="chat-send-btn"
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg bg-teal px-4 py-2.5 text-[0.86rem] font-semibold text-canvas transition-colors hover:bg-teal-dark disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-subtle lg:min-h-[40px]"
            >
              <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{isSending ? "Sending..." : "Ask"}</span>
            </button>
          </form>
        </div>
      </div>
    </section>
  );
}

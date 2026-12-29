import { useEffect, useRef, useState, type FormEvent } from "react";
import { motion } from "framer-motion";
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
  speakWithBrowserTts,
  stopBrowserTts,
} from "../lib/audio";
import { getLanguageMeta, isValidExternalUrl } from "../lib/domain";
import { SPRING_SNAPPY, SWISS_EASE } from "../lib/motion";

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

const EQ_BARS = [
  { x: 92, idleH: 12, peaks: [16, 30, 14, 24, 16], duration: 0.95 },
  { x: 101, idleH: 18, peaks: [22, 42, 20, 34, 22], duration: 0.82 },
  { x: 110, idleH: 24, peaks: [28, 48, 26, 40, 28], duration: 0.74 },
  { x: 119, idleH: 18, peaks: [20, 38, 18, 30, 20], duration: 0.88 },
  { x: 128, idleH: 12, peaks: [14, 28, 16, 22, 14], duration: 1.02 },
] as const;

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
  const blocks: Array<
    { kind: "list"; items: string[] } | { kind: "para"; text: string }
  > = [];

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
    const el = scrollEndRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length]);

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
      stopBrowserTts();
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
    stopBrowserTts();
    setIsSpeakingTts(false);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "end_turn" }));
    }
    if (connState === "speaking") {
      setConnState("live");
    }
  }

  async function startLiveVoice(isReconnect = false) {
    if (!isReconnect) {
      manualStopRef.current = false;
      reconnectAttemptsRef.current = 0;
      fallbackTriggeredRef.current = false;
      setFallbackReason(null);
      setConnState("connecting");
    }

    if (typeof WebSocket === "undefined") {
      enterFallback(
        "WebSocket voice is unavailable in this browser. Switched to grounded text Q&A.",
      );
      return;
    }

    if (playbackRef.current === null) {
      playbackRef.current = new PcmPlaybackQueue(24000);
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(buildVoiceWsUrl(session.session_id, language));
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
        if (event.data.byteLength > 4) {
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
            const textVal = parsed.text;
            setMessages((prev) => [
              ...prev,
              { id: createId(), role: "user", text: textVal, language },
            ]);
          }
          break;
        case "model_transcript":
          if (parsed.text) {
            const textVal = parsed.text;
            setMessages((prev) => [
              ...prev,
              {
                id: createId(),
                role: "assistant",
                text: textVal,
                language,
                disclaimer: SAFETY_BANNER,
              },
            ]);
          }
          break;
        case "turn_complete":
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
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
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
    stopBrowserTts();
    setIsSpeakingTts(false);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: "set_lang", language: nextLang }),
      );
    }
  }

  async function submitQuestion(textToSend: string) {
    const trimmed = textToSend.trim();
    if (trimmed.length === 0 || isSending) return;

    setInputText("");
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
        speakWithBrowserTts(
          response.reply,
          response.tts_hint_lang,
          () => setIsSpeakingTts(true),
          () => setIsSpeakingTts(false),
        );
      }
    } catch (err) {
      const retryable =
        err instanceof UpstreamAiApiError && err.payload.retryable;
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

  const isOrbActive =
    connState === "live" || connState === "speaking" || isSpeakingTts;

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: SWISS_EASE }}
      className="mx-auto max-w-[1360px] px-5 py-10 md:px-10 md:py-14"
    >
      {/* Swiss header + sliding language pill selector */}
      <div className="mb-8 flex flex-col gap-5 border-b border-border pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="type-eyebrow mb-2">STEP 04 · MULTILINGUAL LIVE VOICE</p>
          <h1 className="type-section">Voice Guide</h1>
          <p className="type-body text-muted-accessible mt-2">
            Ask in English, Telugu, Hindi, Tamil, Tenglish, or Hinglish.
          </p>
        </div>

        <div
          role="group"
          aria-label="Select guidance language"
          className="inline-flex flex-wrap items-center gap-1 border border-border bg-surface p-1"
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
                className={`relative rounded-full px-3.5 py-1.5 text-[0.84rem] font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal ${
                  active ? "text-canvas" : "text-ink hover:text-teal-dark"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="voice-lang-active"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-full bg-teal"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">{meta.nativeLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 12-column Swiss layout */}
      <div className="grid grid-cols-4 items-start gap-x-6 gap-y-8 md:grid-cols-12">
        {/* LEFT: Sticky architectural Voice Console */}
        <div className="col-span-4 flex flex-col items-center justify-between border border-border bg-surface p-6 md:sticky md:top-28 md:col-span-5">
          <div className="w-full text-center">
            <span
              data-testid="voice-status-badge"
              className={`inline-flex items-center gap-1.5 border px-3 py-1 font-mono text-[0.72rem] font-semibold uppercase tracking-wider ${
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

          {/* Flat concentric rings + 5 real-time animated #0D9488 equalizer bars */}
          <div className="my-7 flex items-center justify-center">
            <svg
              viewBox="0 0 220 220"
              className="h-48 w-48 sm:h-56 sm:w-56"
              aria-hidden="true"
            >
              <circle
                cx="110"
                cy="110"
                r="92"
                fill="none"
                stroke={isOrbActive ? "#0D9488" : "#CBD5E1"}
                strokeWidth="1.25"
                strokeOpacity={isOrbActive ? 0.38 : 0.65}
                className={isOrbActive ? "rx-orb-ring-outer" : ""}
              />
              <circle
                cx="110"
                cy="110"
                r="70"
                fill={isOrbActive ? "#CCFBF1" : "#F1F5F9"}
                fillOpacity={isOrbActive ? 0.45 : 0.7}
                stroke={isOrbActive ? "#0D9488" : "#CBD5E1"}
                strokeWidth="1.25"
                className={isOrbActive ? "rx-orb-ring-inner" : ""}
              />
              <circle
                cx="110"
                cy="110"
                r="46"
                fill={isOrbActive ? "#F0FDFA" : "#FFFFFF"}
                stroke={isOrbActive ? "#0D9488" : "#CBD5E1"}
                strokeWidth="1.5"
              />
              {EQ_BARS.map((bar) => (
                <motion.rect
                  key={bar.x}
                  x={bar.x - 2}
                  width="4"
                  rx="2"
                  fill={isOrbActive ? "#0D9488" : "#0B1220"}
                  initial={false}
                  animate={
                    isOrbActive
                      ? {
                          height: [...bar.peaks],
                          y: bar.peaks.map((h) => 110 - h / 2),
                        }
                      : {
                          height: bar.idleH,
                          y: 110 - bar.idleH / 2,
                        }
                  }
                  transition={
                    isOrbActive
                      ? {
                          duration: bar.duration,
                          repeat: Infinity,
                          ease: "easeInOut",
                        }
                      : { duration: 0.25, ease: SWISS_EASE }
                  }
                />
              ))}
            </svg>
          </div>

          <div className="w-full space-y-3">
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {connState === "live" ||
              connState === "speaking" ||
              connState === "connecting" ||
              connState === "reconnecting" ? (
                <button
                  type="button"
                  onClick={stopLiveVoice}
                  data-testid="mic-stop-btn"
                  className="inline-flex items-center gap-2 bg-crimson px-5 py-2.5 text-[0.86rem] font-semibold text-canvas transition-all duration-150 hover:bg-crimson/90 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-crimson"
                >
                  <MicOff className="h-4 w-4" aria-hidden="true" />
                  <span>Stop Mic</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void startLiveVoice()}
                  data-testid="mic-start-btn"
                  className="inline-flex items-center gap-2 bg-teal px-5 py-2.5 text-[0.86rem] font-semibold text-canvas transition-all duration-150 hover:bg-teal-dark active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
                >
                  <Mic className="h-4 w-4" aria-hidden="true" />
                  <span>Start Live Voice</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleInterrupt}
                disabled={!isOrbActive}
                data-testid="barge-in-btn"
                className="inline-flex items-center gap-1.5 border border-border-strong bg-canvas px-4 py-2.5 text-[0.84rem] font-medium text-ink transition-all duration-150 hover:border-teal hover:bg-surface-muted active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Hand className="h-4 w-4" aria-hidden="true" />
                <span>Interrupt</span>
              </button>
            </div>

            <div className="flex items-center justify-center">
              <button
                type="button"
                onClick={() => {
                  if (autoSpeak) {
                    stopBrowserTts();
                    setIsSpeakingTts(false);
                  }
                  setAutoSpeak((v) => !v);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[0.78rem] font-medium text-ink-muted transition-colors duration-150 hover:bg-surface-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal"
              >
                {autoSpeak ? (
                  <Volume2 className="h-3.5 w-3.5 text-teal" aria-hidden="true" />
                ) : (
                  <VolumeX
                    className="h-3.5 w-3.5 text-ink-subtle"
                    aria-hidden="true"
                  />
                )}
                <span>Browser voice readout: {autoSpeak ? "On" : "Off"}</span>
              </button>
            </div>

            {fallbackReason !== null && (
              <div
                data-testid="voice-fallback-banner"
                className="border border-border-strong bg-surface-muted px-3.5 py-2.5 text-[0.8rem] text-ink"
              >
                <p className="font-semibold text-ink">
                  Text + TTS fallback active
                </p>
                <p className="mt-0.5 text-ink-muted">{fallbackReason}</p>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT: Grounded Q&A transcript + Quick-Ask chips */}
        <div className="col-span-4 flex min-h-[520px] flex-col overflow-hidden border border-border bg-canvas md:col-span-7">
          <div className="flex items-center justify-between border-b border-border bg-surface px-4 py-3">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-teal" aria-hidden="true" />
              <h2 className="text-[0.92rem] font-semibold text-ink">
                Grounded Q&amp;A ({langMeta.englishLabel})
              </h2>
            </div>
            <span className="font-mono text-[0.72rem] tabular-nums text-ink-subtle">
              Session {session.session_id.slice(-8)}
            </span>
          </div>

          {/* Messages */}
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center py-10 text-center">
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
                    className={`max-w-[90%] px-4 py-3 text-[0.88rem] leading-relaxed ${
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
                        className="mt-2 inline-flex items-center gap-1.5 bg-ink px-3 py-1.5 text-[0.76rem] font-semibold text-canvas transition-all duration-150 hover:bg-teal active:scale-[0.98] disabled:opacity-50"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    )}

                    {msg.role === "assistant" && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border pt-2">
                        {msg.citedRiskIds && msg.citedRiskIds.length > 0 && (
                          <span className="bg-crimson-fill px-1.5 py-0.5 font-mono text-[0.68rem] font-semibold tabular-nums text-crimson">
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
                              className="inline-flex items-center gap-1 border border-border-strong bg-canvas px-2 py-0.5 text-[0.68rem] font-medium text-ink-muted transition-colors duration-150 hover:border-teal hover:text-teal-dark"
                            >
                              <span>{label}</span>
                              <ExternalLink
                                className="h-2.5 w-2.5"
                                aria-hidden="true"
                              />
                            </a>
                          ) : (
                            <span
                              key={`${c.title}-${idx}`}
                              title={c.title}
                              className="border border-border-strong bg-canvas px-2 py-0.5 text-[0.68rem] font-medium text-ink-muted"
                            >
                              {label}
                            </span>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() =>
                            speakWithBrowserTts(
                              msg.text,
                              msg.ttsLocale ?? langMeta.ttsLocale,
                              () => setIsSpeakingTts(true),
                              () => setIsSpeakingTts(false),
                            )
                          }
                          aria-label="Read answer aloud"
                          className="ml-auto inline-flex items-center gap-1 px-1.5 py-0.5 text-[0.7rem] font-medium text-teal-dark transition-colors duration-150 hover:bg-teal-tint"
                        >
                          <Volume2 className="h-3 w-3" aria-hidden="true" />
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
          <div className="border-t border-border bg-surface/60 px-4 py-3">
            <div className="flex flex-wrap gap-1.5">
              {langMeta.quickAsks.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={isSending}
                  onClick={() => void submitQuestion(chip)}
                  data-testid="quick-ask-chip"
                  className="rounded-full border border-border-strong bg-canvas px-3 py-1 text-[0.78rem] font-medium text-ink transition-all duration-150 hover:border-teal hover:bg-teal-tint hover:text-teal-dark active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:opacity-50"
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
              placeholder={langMeta.placeholder}
              data-testid="chat-input"
              className="flex-1 border border-border bg-surface px-3.5 py-2.5 text-[0.88rem] text-ink placeholder:text-ink-subtle transition-colors duration-150 hover:border-border-strong focus:border-teal focus:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-teal"
            />
            <button
              type="submit"
              disabled={isSending || inputText.trim().length === 0}
              data-testid="chat-send-btn"
              className="inline-flex shrink-0 items-center gap-1.5 bg-teal px-4 py-2.5 text-[0.86rem] font-semibold text-canvas transition-all duration-150 hover:bg-teal-dark active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:cursor-not-allowed disabled:bg-border-strong disabled:text-ink-subtle"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>{isSending ? "Sending..." : "Ask"}</span>
            </button>
          </form>
        </div>
      </div>
    </motion.section>
  );
}

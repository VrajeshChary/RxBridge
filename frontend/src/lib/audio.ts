/**
 * Browser PCM audio utilities for Gemini Live WebSocket (16kHz in, 24kHz out)
 * and SpeechSynthesis fallback TTS.
 */

export function downsampleTo16k(
  input: Float32Array,
  inputSampleRate: number,
): Float32Array {
  const targetRate = 16000;
  if (inputSampleRate === targetRate) {
    return input;
  }
  if (inputSampleRate < targetRate) {
    return input;
  }
  const ratio = inputSampleRate / targetRate;
  const newLength = Math.floor(input.length / ratio);
  const result = new Float32Array(newLength);
  for (let i = 0; i < newLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      sum += input[j] ?? 0;
      count += 1;
    }
    result[i] = count > 0 ? sum / count : 0;
  }
  return result;
}

export function float32ToInt16Pcm(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i] ?? 0;
    const clamped = Math.max(-1, Math.min(1, raw));
    const intVal = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(i * 2, Math.round(intVal), true);
  }
  return buffer;
}

export function int16PcmToFloat32(buffer: ArrayBuffer): Float32Array<ArrayBuffer> {
  const usableBytes = buffer.byteLength - (buffer.byteLength % 2);
  const view = new DataView(buffer, 0, usableBytes);
  const sampleCount = usableBytes / 2;
  const out = new Float32Array(new ArrayBuffer(sampleCount * 4));
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return out;
}

declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext;
  }
}

export class PcmPlaybackQueue {
  private context: AudioContext | null = null;
  private nextStartTime = 0;
  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private remainderByte: number | null = null;
  private readonly sampleRate: number;

  constructor(sampleRate = 24000) {
    this.sampleRate = sampleRate;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    const AudioCtx = window.AudioContext ?? window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (this.context === null) {
      this.context = new AudioCtx({ sampleRate: this.sampleRate });
    }
    if (this.context.state === "suspended") {
      void this.context.resume();
    }
    return this.context;
  }

  private alignChunk(pcmBytes: ArrayBuffer): ArrayBuffer {
    const incoming = new Uint8Array(pcmBytes);
    const hasCarry = this.remainderByte !== null;
    const totalLen = incoming.byteLength + (hasCarry ? 1 : 0);
    if (totalLen === 0) {
      return new ArrayBuffer(0);
    }
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    if (this.remainderByte !== null) {
      merged[0] = this.remainderByte;
      offset = 1;
      this.remainderByte = null;
    }
    merged.set(incoming, offset);
    if (merged.byteLength % 2 === 1) {
      this.remainderByte = merged[merged.byteLength - 1] ?? null;
      return merged.slice(0, merged.byteLength - 1).buffer;
    }
    return merged.buffer;
  }

  enqueue(pcmBytes: ArrayBuffer): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const aligned = this.alignChunk(pcmBytes);
    const samples = int16PcmToFloat32(aligned);
    if (samples.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, samples.length, this.sampleRate);
    audioBuffer.copyToChannel(samples, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    // 50ms lookahead buffer when starting from idle prevents jitter/crackle.
    const startAt = this.nextStartTime > now ? this.nextStartTime : now + 0.05;
    source.start(startAt);
    this.nextStartTime = startAt + audioBuffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
    };
  }

  interrupt(): void {
    for (const source of this.activeSources) {
      try {
        source.stop();
      } catch {
        // Source may already be stopped.
      }
      source.disconnect();
    }
    this.activeSources.clear();
    this.remainderByte = null;
    if (this.context !== null) {
      this.nextStartTime = this.context.currentTime;
    }
  }

  dispose(): void {
    this.interrupt();
    this.remainderByte = null;
    if (this.context !== null) {
      void this.context.close();
      this.context = null;
    }
  }
}

/**
 * Strip simple Markdown syntax (bold, italic, bullets, headings, links)
 * so SpeechSynthesis reads natural sentences instead of asterisks.
 */
export function stripMarkdownForTts(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\n{2,}/g, ". ")
    .replace(/\s*\n\s*/g, ". ")
    .replace(/\.{2,}/g, ".")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function isSpeechSynthesisAvailable(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

const PREFERRED_VOICE_TOKENS = [
  "google",
  "natural",
  "online",
  "neerja",
  "swara",
  "shruti",
  "pallavi",
  "aria",
  "jenny",
  "samantha",
];

/**
 * Pick TTS locale from actual text script so Romanized Tenglish/Hinglish/Tanglish
 * uses an English-India voice instead of being garbled by a native Unicode voice.
 */
export function resolveTtsLocale(text: string, langHint: string): string {
  if (/[\u0C00-\u0C7F]/.test(text)) return "te-IN";
  if (/[\u0900-\u097F]/.test(text)) return "hi-IN";
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta-IN";
  if (/[\u0C80-\u0CFF]/.test(text)) return "kn-IN";
  if (/[\u0D00-\u0D7F]/.test(text)) return "ml-IN";
  // Latin-script reply (English, Tenglish, Hinglish, Tanglish)
  if (/[A-Za-z]/.test(text)) return "en-IN";
  return langHint || "en-IN";
}

export function pickBestBrowserVoice(
  voices: readonly SpeechSynthesisVoice[],
  locale: string,
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  const target = locale.toLowerCase();
  const prefix = target.split("-")[0] ?? target;

  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;

  for (const voice of voices) {
    const vLang = voice.lang.toLowerCase();
    let score = 0;
    if (vLang === target) {
      score += 50;
    } else if (vLang.startsWith(`${prefix}-`) || vLang === prefix) {
      score += 30;
    } else {
      continue;
    }
    const nameLow = voice.name.toLowerCase();
    for (const token of PREFERRED_VOICE_TOKENS) {
      if (nameLow.includes(token)) {
        score += 10;
      }
    }
    if (voice.default) {
      score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }
  return best;
}

let activeTtsAudio: HTMLAudioElement | null = null;
let activeTtsUrl: string | null = null;
let activeTtsAbort: AbortController | null = null;

export function speakWithBrowserTts(
  text: string,
  langHint: string,
  onStart?: () => void,
  onEnd?: () => void,
): boolean {
  if (!isSpeechSynthesisAvailable()) {
    onEnd?.();
    return false;
  }
  const cleanText = stripMarkdownForTts(text);
  if (cleanText.length === 0) {
    onEnd?.();
    return false;
  }
  window.speechSynthesis.cancel();
  const resolvedLocale = resolveTtsLocale(cleanText, langHint);
  const utterance = new SpeechSynthesisUtterance(cleanText);
  utterance.lang = resolvedLocale;
  const voices =
    typeof window.speechSynthesis.getVoices === "function"
      ? window.speechSynthesis.getVoices()
      : [];
  const bestVoice = pickBestBrowserVoice(voices, resolvedLocale);
  if (bestVoice) {
    utterance.voice = bestVoice;
  }
  utterance.rate = 0.94;
  utterance.onstart = () => onStart?.();
  utterance.onend = () => onEnd?.();
  utterance.onerror = () => onEnd?.();
  window.speechSynthesis.speak(utterance);
  return true;
}

export function stopBrowserTts(): void {
  if (isSpeechSynthesisAvailable()) {
    window.speechSynthesis.cancel();
  }
}

export function stopAllTts(): void {
  if (activeTtsAbort) {
    activeTtsAbort.abort();
    activeTtsAbort = null;
  }
  if (activeTtsAudio) {
    try {
      activeTtsAudio.pause();
      activeTtsAudio.currentTime = 0;
    } catch {
      // Ignore audio teardown errors.
    }
    activeTtsAudio = null;
  }
  if (activeTtsUrl) {
    URL.revokeObjectURL(activeTtsUrl);
    activeTtsUrl = null;
  }
  stopBrowserTts();
}

export async function speakWithGeminiOrBrowserTts(
  text: string,
  language: string,
  langHint: string,
  useServerTts: boolean,
  onStart?: () => void,
  onEnd?: () => void,
): Promise<void> {
  stopAllTts();
  const cleanText = stripMarkdownForTts(text).slice(0, 900);
  if (!cleanText) {
    onEnd?.();
    return;
  }

  if (useServerTts && typeof Audio !== "undefined" && typeof fetch === "function") {
    const controller = new AbortController();
    activeTtsAbort = controller;
    try {
      const resp = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: cleanText, language }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (resp.status === 200) {
        const blob = await resp.blob();
        if (controller.signal.aborted) return;
        if (blob.size > 0) {
          const objUrl = URL.createObjectURL(blob);
          const audio = new Audio(objUrl);
          activeTtsUrl = objUrl;
          activeTtsAudio = audio;
          activeTtsAbort = null;
          audio.onplay = () => onStart?.();
          const cleanup = () => {
            if (activeTtsUrl === objUrl) {
              URL.revokeObjectURL(objUrl);
              activeTtsUrl = null;
            }
            if (activeTtsAudio === audio) {
              activeTtsAudio = null;
            }
            onEnd?.();
          };
          audio.onended = cleanup;
          audio.onerror = () => {
            cleanup();
            speakWithBrowserTts(cleanText, langHint, onStart, onEnd);
          };
          await audio.play();
          return;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      // Fall through cleanly to script-aware browser TTS.
    } finally {
      if (activeTtsAbort === controller) {
        activeTtsAbort = null;
      }
    }
  }

  speakWithBrowserTts(cleanText, langHint, onStart, onEnd);
}

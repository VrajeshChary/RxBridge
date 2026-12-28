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

  enqueue(pcmBytes: ArrayBuffer): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const samples = int16PcmToFloat32(pcmBytes);
    if (samples.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, samples.length, this.sampleRate);
    audioBuffer.copyToChannel(samples, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now, this.nextStartTime);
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
    if (this.context !== null) {
      this.nextStartTime = this.context.currentTime;
    }
  }

  dispose(): void {
    this.interrupt();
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
  const utterance = new SpeechSynthesisUtterance(cleanText);
  utterance.lang = langHint;
  utterance.rate = 0.96;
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

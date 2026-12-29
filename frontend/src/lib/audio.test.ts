import { describe, expect, it } from "vitest";
import {
  int16PcmToFloat32,
  pickBestBrowserVoice,
  resolveTtsLocale,
  stripMarkdownForTts,
} from "./audio";

describe("audio utilities", () => {
  it("strips Markdown asterisks, bullets, headings, and links for natural TTS readout", () => {
    const raw = [
      "### Safety Summary",
      "* **Dolo 650** and **Calpol 500** both contain *Paracetamol*.",
      "- Total daily load: `3775 mg`.",
      "Read [OpenFDA](https://www.fda.gov/) for details.",
    ].join("\n");

    const clean = stripMarkdownForTts(raw);
    expect(clean).not.toContain("*");
    expect(clean).not.toContain("`");
    expect(clean).not.toContain("###");
    expect(clean).toContain("Dolo 650 and Calpol 500 both contain Paracetamol");
    expect(clean).toContain("Read OpenFDA for details");
  });

  it("routes script-matched TTS locales so Tenglish/Hinglish use en-IN", () => {
    expect(resolveTtsLocale("Ee tablets kalipi vesukovacha?", "te-IN")).toBe("en-IN");
    expect(resolveTtsLocale("Kya main yeh khali pet le sakta hoon?", "hi-IN")).toBe("en-IN");
    expect(resolveTtsLocale("మీ ప్రిస్క్రిప్షన్‌లో పారాసెటమాల్ ఉంది.", "te-IN")).toBe("te-IN");
    expect(resolveTtsLocale("आपके प्रिस्क्रिप्शन में पैरासिटामोल है।", "hi-IN")).toBe("hi-IN");
    expect(resolveTtsLocale("இந்த மாத்திரையில் பாராசிட்டமால் உள்ளது.", "ta-IN")).toBe("ta-IN");
  });

  it("prefers natural/Google voices matching the requested locale", () => {
    const voices = [
      { name: "Legacy SAPI", lang: "en-IN", default: true } as SpeechSynthesisVoice,
      { name: "Microsoft Neerja Online (Natural)", lang: "en-IN", default: false } as SpeechSynthesisVoice,
      { name: "Google हिन्दी", lang: "hi-IN", default: false } as SpeechSynthesisVoice,
    ];
    expect(pickBestBrowserVoice(voices, "en-IN")?.name).toContain("Neerja");
    expect(pickBestBrowserVoice(voices, "hi-IN")?.name).toContain("Google");
    expect(pickBestBrowserVoice(voices, "te-IN")).toBeNull();
  });

  it("handles odd-byte PCM buffers safely without crashing", () => {
    const oddBuf = new Uint8Array([0x00, 0x40, 0x01]).buffer;
    const samples = int16PcmToFloat32(oddBuf);
    expect(samples.length).toBe(1);
    expect(samples[0]).toBeCloseTo(0.5, 4);
  });
});

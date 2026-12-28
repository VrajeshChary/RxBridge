import { describe, expect, it } from "vitest";
import { stripMarkdownForTts } from "./audio";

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
});

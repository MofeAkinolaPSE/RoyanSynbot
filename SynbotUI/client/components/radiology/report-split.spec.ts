import { describe, expect, it } from "vitest";
import { joinReport, splitReport } from "./RadiologyWorkspacePanel";

describe("scan report sections", () => {
  it("splits at an inline FINDINGS: heading", () => {
    const t = "ABDOMINOPELVIC CT SCAN REPORT\nINDICATION:\n___\nTECHNIQUE: PRE & POST CONTRAST.\nFINDINGS: The liver is normal.\nThe spleen is normal.";
    const s = splitReport(t);
    expect(s.head).toBe("ABDOMINOPELVIC CT SCAN REPORT\nINDICATION:\n___\nTECHNIQUE: PRE & POST CONTRAST.");
    expect(s.body).toBe("The liver is normal.\nThe spleen is normal.");
  });
  it("splits at a FINDINGS heading on its own line", () => {
    const s = splitReport("INDICATION:\nPAIN\nFINDINGS:\nNORMAL BOWEL GAS.\nNO FREE AIR.");
    expect(s).toEqual({ head: "INDICATION:\nPAIN", body: "NORMAL BOWEL GAS.\nNO FREE AIR." });
  });
  it("without a FINDINGS heading keeps the indication block as the head", () => {
    const s = splitReport("INDICATION: COUGH\nTECHNIQUE: PA VIEW\nLUNGS: CLEAR.\nHEART: NORMAL SIZE.");
    expect(s).toEqual({ head: "INDICATION: COUGH\nTECHNIQUE: PA VIEW", body: "LUNGS: CLEAR.\nHEART: NORMAL SIZE." });
  });
  it("plain findings with no headings all go to findings", () => {
    expect(splitReport("The liver is normal.")).toEqual({ head: "", body: "The liver is normal." });
  });
  it("does not split on the word findings inside a sentence", () => {
    expect(splitReport("INDICATION: X\nFindings are consistent with Y").body).toBe("Findings are consistent with Y");
    expect(splitReport("The findings suggest Z.").head).toBe("");
  });
  it("round-trips", () => {
    const j = joinReport("INDICATION:\nPAIN", "NORMAL.");
    expect(j).toBe("INDICATION:\nPAIN\n\nFINDINGS:\nNORMAL.");
    expect(splitReport(j)).toEqual({ head: "INDICATION:\nPAIN", body: "NORMAL." });
  });
});

import { describe, expect, it } from "vitest";
import { getGuideById } from "./page-guides";
import { getWalkthroughById } from "./walkthroughs";
import { LATEST_UPDATE, WHATS_NEW, whatsNewFor } from "./whats-new";

describe("what's new", () => {
  it("every Show me opens a guide that exists", () => {
    const gone = WHATS_NEW.filter((n) => n.guide && !getGuideById(n.guide) && !getWalkthroughById(n.guide)).map((n) => n.guide);
    expect(gone).toEqual([]);
  });

  it("the newest update comes first", () => {
    const dates = WHATS_NEW.map((n) => n.date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(LATEST_UPDATE).toBe(dates[0]);
  });

  it("each person is told only what touches their work", () => {
    expect(whatsNewFor(["lab"]).map((n) => n.title)).toContain("Order several tests at once");
    expect(whatsNewFor(["cashier"]).map((n) => n.title)).not.toContain("The Enter key in the SOAP note");
    expect(whatsNewFor(["admin"])).toHaveLength(WHATS_NEW.length);
    for (const r of ["doctor", "nurse", "receptionist", "cashier", "finance", "hmo", "pharmacist", "lab", "radiology"]) {
      expect(whatsNewFor([r]).length, r).toBeGreaterThan(0);
    }
  });
});

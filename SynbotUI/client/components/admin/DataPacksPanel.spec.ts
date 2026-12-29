import { describe, expect, it } from "vitest";
import { packSummary } from "./DataPacksPanel";

const c = (added = 0, updated = 0, same = 0, kept = 0) => ({ added, updated, same, kept });

describe("Data packs", () => {
  it("says in words what an install did or would do, across the lists", () => {
    expect(packSummary({ lab_tests: c(3, 1, 10), diagnoses: c(0, 0, 5, 2) })).toBe("3 added, 1 updated, 15 already the same, 2 kept as the hospital has them");
    expect(packSummary({ lab_tests: c(0, 0, 20) })).toBe("20 already the same");
    expect(packSummary({})).toBe("nothing to do");
  });
});

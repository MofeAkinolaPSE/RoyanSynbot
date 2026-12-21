import { describe, expect, it } from "vitest";
import { computeDispenseQuantity, FREQUENCY_OPTIONS, dosesPerDay, joinDuration, splitDuration } from "./clinical-options";

describe("how long and how often a drug is taken", () => {
  it("takes any number of days", () => {
    expect(joinDuration("6", "day")).toBe("6 days");
    expect(joinDuration("1", "month")).toBe("1 month");
    expect(joinDuration("", "day")).toBe("");
    for (const d of ["6 days", "2 weeks", "1 month", "ongoing", "single dose"]) {
      const { n, unit } = splitDuration(d);
      expect(joinDuration(n, unit)).toBe(d);
    }
  });
  it("works out the quantity from both", () => {
    expect(computeDispenseQuantity("twice daily", "6 days", "tablet", "1")).toBe(12);
    expect(computeDispenseQuantity("at night", "6 days", "tablet", "2")).toBe(12);
    expect(computeDispenseQuantity("every other day", "6 days", "tablet", "1")).toBe(3);
    expect(computeDispenseQuantity("once weekly", "4 weeks", "tablet", "1")).toBe(4);
  });
  it("knows the doses a day of every choice but as needed", () => {
    expect(FREQUENCY_OPTIONS.filter((o) => !dosesPerDay(o.value)).map((o) => o.value)).toEqual(["as needed"]);
  });
});

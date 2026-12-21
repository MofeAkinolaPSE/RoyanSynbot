import { describe, expect, it } from "vitest";
import { vitalsAreOld, vitalsParts, vitalsText } from "./vitals";

describe("vitals in words", () => {
  const v = { bp_systolic: 120, bp_diastolic: 80, temperature: "36.80", pulse: 0, spo2: 98, pain_score: 0, recorded_at: new Date().toISOString() };
  it("shows only what was taken", () => {
    expect(vitalsParts(v).map((x) => x.label)).toEqual(["BP", "Temp", "SpO₂", "Pain"]);
    expect(vitalsText(null)).toBe("");
  });
  it("says when they were taken, and that another day's are old", () => {
    expect(vitalsText(v)).toMatch(/^Vitals \(today, \d\d:\d\d\): BP 120\/80, Temp 36.8°C/);
    expect(vitalsAreOld(v)).toBe(false);
    expect(vitalsAreOld({ recorded_at: "2025-01-02T10:00:00Z" })).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { ageSex, ageText, sexLetter } from "./age";

const now = new Date("2026-12-22T10:00:00");

describe("age and sex on queues", () => {
  it("adults in years, not yet a year older before the birthday", () => {
    expect(ageText("1992-12-22", now)).toBe("34 y");
    expect(ageText("1992-12-23", now)).toBe("33 y");
  });
  it("babies in months, then days", () => {
    expect(ageText("2026-04-10", now)).toBe("8 mo");
    expect(ageText("2026-12-10", now)).toBe("12 d");
    expect(ageText("2025-01-22", now)).toBe("23 mo");
  });
  it("nothing for a missing or wrong date", () => {
    expect(ageText(undefined, now)).toBe("");
    expect(ageText("not a date", now)).toBe("");
    expect(ageText("2027-01-01", now)).toBe("");
  });
  it("sex as one letter", () => {
    expect(sexLetter("Female")).toBe("F");
    expect(sexLetter("male")).toBe("M");
    expect(sexLetter(null)).toBe("");
    expect(ageSex("1992-12-22", "female", now)).toBe("34 y · F");
    expect(ageSex(null, "M", now)).toBe("M");
  });
});

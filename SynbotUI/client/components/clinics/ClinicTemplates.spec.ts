import { describe, expect, it } from "vitest";
import { outOfRange, sectionsOf, slugKey } from "./ClinicTemplates";

describe("Clinic templates", () => {
  it("groups fields under their section headings", () => {
    const f = (label: string, type: any = "text") => ({ key: slugKey(label), label, type });
    const s = sectionsOf([f("Before any heading"), f("History", "section"), f("Complaint", "textarea"), f("Empty", "section"), f("Plan", "section"), f("Diagnosis")]);
    expect(s.map((x) => [x.title, x.fields.map((y) => y.label)])).toEqual([["", ["Before any heading"]], ["History", ["Complaint"]], ["Plan", ["Diagnosis"]]]);
  });
  it("flags a number outside its normal range", () => {
    const psa = { key: "psa", label: "PSA", type: "number" as const, normal_low: 0, normal_high: 4 };
    expect(outOfRange(psa, 6.2)).toBe("high");
    expect(outOfRange(psa, 2)).toBeNull();
    expect(outOfRange({ ...psa, normal_low: 1 }, 0.5)).toBe("low");
    expect(outOfRange(psa, "")).toBeNull();
    expect(slugKey("Post-void residual (mL)")).toBe("post_void_residual_ml");
  });
});

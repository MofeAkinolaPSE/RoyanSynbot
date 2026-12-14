import { describe, expect, it } from "vitest";
import { bottleMl, doseGuide, doseKind, doseText, quantityToSend } from "./dose-guide";

const course = { frequency: "twice daily", duration: "5 days" };

describe("dose guide", () => {
  it("sends one bottle of a syrup, whatever the course", () => {
    const g = doseGuide({ generic_name: "AMOXICILLIN 125MG/5ML SYRUP", form: "syrup", unit: "bottle" });
    expect(g).toMatchObject({ kind: "liquid", unit: "bottle", route: "oral", dosage: "", perDoseLabel: null });
    expect(g.doses).toContain("5ml");
    expect(quantityToSend({ ...course, name: "AMOXICILLIN 125MG/5ML SYRUP", unit: "bottle", dosage: "10ml", per_dose: "2" })).toBe(1);
  });
  it("sends a second bottle only when the named size runs out", () => {
    expect(bottleMl("PARACETAMOL 120MG/5ML SYRUP 60ML")).toBe(60);
    expect(quantityToSend({ ...course, name: "PARACETAMOL SYRUP 60ML", unit: "bottle", dosage: "10ml" })).toBe(2);
  });
  it("counts tablets and vials", () => {
    expect(quantityToSend({ ...course, unit: "tablet", per_dose: "2" })).toBe(20);
    expect(quantityToSend({ ...course, unit: "vial", per_dose: "1" })).toBe(10);
    expect(quantityToSend({ frequency: "stat", duration: "5 days", unit: "vial", per_dose: "1" })).toBe(1);
    expect(quantityToSend({ frequency: "as needed", duration: "5 days", unit: "tablet" })).toBeNull();
  });
  it("reads what the product list does not say", () => {
    expect(doseGuide({ generic_name: "CEFTRIAXONE 1G INJ", form: "injection", unit: "vial" })).toMatchObject({ route: "", unit: "vial", dosage: "1g" });
    expect(doseGuide({ generic_name: "clexane 60mg Inj", form: "injection", unit: "vial" }).route).toBe("sc");
    expect(doseGuide({ generic_name: "AMLODIPINE 5MG", form: "other", unit: "unit" })).toMatchObject({ kind: "count", unit: "tablet", dosage: "5mg" });
    expect(doseGuide({ generic_name: "NORMAL SALINE 1LITRE", form: "other", unit: "Pack" })).toMatchObject({ kind: "bag", unit: "bag", dosage: "1L" });
    expect(doseKind({ generic_name: "CHLORAMPHENICOL EYE OINTMENT", form: "ointment", unit: "tube" })).toBe("skin");
    expect(doseGuide({ generic_name: "GENTAMICIN EYE/EAR DROP", form: "drops", unit: "bottle" })).toMatchObject({ kind: "drops", route: "topical" });
    expect(doseKind({ generic_name: "DISPOSABLE GLOVES", form: "other", unit: "Pack" })).toBe("other");
    expect(doseGuide({ generic_name: "PARACETAMOL 125MG SUPPOSITORY", form: "suppository", unit: "suppository" })).toMatchObject({ route: "rectal", unit: "suppository" });
  });
  it("writes the dose the way the label reads it", () => {
    expect(doseText({ unit: "tablet", dosage: "500mg", per_dose: "2" })).toBe("2 tablets (500mg)");
    expect(doseText({ unit: "bottle", dosage: "10ml", per_dose: "2" })).toBe("10ml");
  });
});

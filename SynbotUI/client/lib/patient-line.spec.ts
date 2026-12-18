import { describe, expect, it } from "vitest";
import { bornOn, findTerm, patientLine, typeBorn } from "./patient-line";

describe("telling patients of the same name apart", () => {
  it("writes the date of birth day first as it is typed", () => {
    expect(["1", "12", "1205", "12051990", "12/05/1990", "12/05/19901"].map(typeBorn)).toEqual(["1", "12", "12/05", "12/05/1990", "12/05/1990", "12/05/1990"]);
  });
  it("searches with the date only once it is complete", () => {
    expect(findTerm("ade bola", "12/05/19")).toBe("ade bola");
    expect(findTerm("ade bola", "12/05/1990")).toBe("ade bola 12/05/1990");
    expect(findTerm("a", "12/05/1990")).toBe("12/05/1990");
  });
  it("shows the date of birth on each match", () => {
    expect(bornOn("1990-05-12")).toBe("12/05/1990");
    expect(patientLine({ date_of_birth: "1990-05-12", gender: "female", phone: "080" })).toBe("Born 12/05/1990 · Female · 080");
    expect(patientLine({ date_of_birth: null })).toBe("No date of birth");
  });
});

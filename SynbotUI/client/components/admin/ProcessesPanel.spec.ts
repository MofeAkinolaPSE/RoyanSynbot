import { describe, expect, it } from "vitest";
import { gatesOf, problemOf } from "./ProcessesPanel";

const st = (type: string, label = type) => ({ id: `${type}_${label}`, type, label, who: "", note: "" });
const catalog = [
  { type: "register", label: "Registration", who: "", required: true, repeat: false, does: "" },
  { type: "consult", label: "Consultation", who: "", required: true, repeat: false, does: "" },
  { type: "services", label: "Services", who: "", required: true, repeat: false, does: "" },
  { type: "pay", label: "Payment", who: "", required: false, repeat: true, does: "" },
  { type: "pharmacy_check", label: "Pharmacy check", who: "", required: false, repeat: false, does: "" },
  { type: "checkout", label: "Visit closed", who: "", required: false, repeat: false, does: "" },
];

describe("Settings › Processes", () => {
  it("reads where payment is taken from where the steps stand", () => {
    expect(gatesOf([st("register"), st("pay", "a"), st("consult"), st("pay", "b"), st("services")]))
      .toEqual({ pay_before_consult: true, pay_before_services: true, pay_at_end: false, pharmacy_check: false });
    expect(gatesOf([st("register"), st("consult"), st("services"), st("pay")]))
      .toEqual({ pay_before_consult: false, pay_before_services: false, pay_at_end: true, pharmacy_check: false });
  });
  it("keeps the rules a process must follow", () => {
    expect(problemOf([st("register"), st("consult"), st("services")], catalog)).toBe("");
    expect(problemOf([st("consult"), st("register"), st("services")], catalog)).toMatch(/first step/);
    expect(problemOf([st("register"), st("services"), st("consult")], catalog)).toMatch(/after Consultation/);
    expect(problemOf([st("register"), st("consult"), st("pay", "a"), st("pay", "b"), st("services")], catalog)).toMatch(/in a row/);
    expect(problemOf([st("register"), st("consult"), st("services"), st("checkout"), st("pay")], catalog)).toMatch(/last step/);
    expect(problemOf([st("register"), st("pharmacy_check"), st("consult"), st("services")], catalog)).toMatch(/pharmacy check/);
  });
});

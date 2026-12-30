import { describe, expect, it } from "vitest";
import { gatesOf, placeFor, problemOf } from "./ProcessesPanel";

const st = (type: string, label = type) => ({ id: `${type}_${label}`, type, label, who: "", note: "" });
const kind = (type: string, label: string, repeat = false) => ({ type, label, who: "", required: false, repeat, does: "" });
const catalog = [
  kind("register", "Registration"), kind("consult", "Consultation"), kind("services", "Services"), kind("pay", "Payment", true),
  kind("pharmacy_check", "Pharmacy check"), kind("checkout", "Visit closed"),
];
const opd = {
  required: ["register", "consult", "services"], first: "register", last: "checkout",
  order: [["consult", "services", "Services come after Consultation: the doctor orders them."],
          ["consult", "pharmacy_check", "The pharmacy check comes after Consultation and before Services."],
          ["pharmacy_check", "services", "The pharmacy check comes after Consultation and before Services."]] as [string, string, string][],
};
const free = { required: [], first: null, last: null, order: [] as [string, string, string][] };

describe("Workflow page", () => {
  it("reads where payment is taken from where the steps stand", () => {
    expect(gatesOf("outpatient_visit", [st("register"), st("pay", "a"), st("consult"), st("pay", "b"), st("services")]))
      .toEqual({ pay_before_consult: true, pay_before_services: true, pay_at_end: false, pharmacy_check: false });
    expect(gatesOf("outpatient_visit", [st("register"), st("consult"), st("services"), st("pay")]))
      .toEqual({ pay_before_consult: false, pay_before_services: false, pay_at_end: true, pharmacy_check: false });
    expect(gatesOf("walk_in_test", [st("register"), st("services"), st("pay")])).toEqual({ pay_before_services: false, pay_at_end: true });
    expect(gatesOf("admission", [st("pay")])).toEqual({});
  });
  it("keeps the rules a workflow must follow, as the server sends them", () => {
    expect(problemOf([st("register"), st("consult"), st("services")], catalog, opd)).toBe("");
    expect(problemOf([st("consult"), st("register"), st("services")], catalog, opd)).toMatch(/first step/);
    expect(problemOf([st("register"), st("services"), st("consult")], catalog, opd)).toMatch(/after Consultation/);
    expect(problemOf([st("register"), st("consult"), st("pay", "a"), st("pay", "b"), st("services")], catalog, opd)).toMatch(/in a row/);
    expect(problemOf([st("register"), st("consult"), st("services"), st("checkout"), st("pay")], catalog, opd)).toMatch(/last step/);
    expect(problemOf([st("register"), st("pharmacy_check"), st("consult"), st("services")], catalog, opd)).toMatch(/pharmacy check/);
    expect(problemOf([st("register"), st("consult")], catalog, opd)).toMatch(/needs the step Services/);
    expect(problemOf([st("services"), st("register")], catalog, free)).toBe("");
  });
  it("puts a new step where it can stand", () => {
    const d = [st("register"), st("consult"), st("services"), st("checkout")];
    expect(placeFor(d, st("pharmacy_check"), catalog, opd)).toBe(2);
    expect(placeFor(d, st("pay"), catalog, opd)).toBe(3);
    expect(placeFor([st("custom", "a")], st("custom", "b"), catalog, free)).toBe(1);
  });
});

describe("Steps from every workflow", () => {
  it("gives each workflow its own view of the steps and the hospital's own steps to reuse", async () => {
    const { kindsFor, ownSteps } = await import("./ProcessesPanel");
    const proc: any = { does: { pay: "Guidance only" }, rules: { required: ["register"] }, enforced_types: [] };
    const k = kindsFor(proc, catalog);
    expect(k.find((c) => c.type === "pay")?.does).toBe("Guidance only");
    expect(k.find((c) => c.type === "register")?.required).toBe(true);
    const mine = ownSteps([{ steps: [st("custom", "Counselling"), st("custom", "counselling"), st("pay")] }, { steps: [st("custom", "Booking bloods")] }] as any);
    expect(mine.map((s) => s.label)).toEqual(["Booking bloods", "Counselling"]);
  });
});

describe("Parts of a workflow", () => {
  it("reads the parts from the steps, and adds a step at the end of a part but before the last step", async () => {
    const { partsOf, addToPart } = await import("./ProcessesPanel");
    const p = (type: string, part?: string) => ({ ...st(type), part });
    const d = [p("register", "Arrival"), p("pay", "Arrival"), p("consult", "Doctor"), { ...st("link"), link: "x", label: "Our triage" }, p("checkout", "Doctor")];
    expect(partsOf(d).map((x) => [x.name, x.steps.length, x.link ?? ""])).toEqual([["Arrival", 2, ""], ["Doctor", 1, ""], ["Our triage", 1, "x"], ["Doctor", 1, ""]]);
    const n = addToPart([p("register", "A"), p("consult", "B"), p("checkout", "B")], st("services"), "B", "checkout");
    expect(n.map((x) => x.type)).toEqual(["register", "consult", "services", "checkout"]);
    expect(n[2].part).toBe("B");
    expect(addToPart([p("register", "A")], st("custom"), "New", null).map((x) => x.part)).toEqual(["A", "New"]);
  });
});

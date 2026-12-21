import { describe, expect, it } from "vitest";
import { groupDrugs } from "./group-drugs";

const d = (id: number, drug_name: string, quantity: number, status = "dispensed", x: any = {}) => ({ id, drug_name, quantity, status, given: status === "dispensed" ? quantity : 0, ...x });

describe("groupDrugs", () => {
  it("adds up the same drug, typed or picked, and keeps other products apart", () => {
    const g = groupDrugs([d(1, "NORMAL SALINE 0.9% INFU", 2, "dispensed", { formulary_id: 7 }), d(2, "Normal saline  0.9% infu", 1), d(3, "PARACETAMOL 500MG TAB", 18), d(4, "PARACETAMOL 1G INFUS", 1)]);
    expect(g.map((x) => [x.name, x.drugs.length, x.given])).toEqual([["NORMAL SALINE 0.9% INFU", 2, 3], ["PARACETAMOL 1G INFUS", 1, 1], ["PARACETAMOL 500MG TAB", 1, 18]]);
  });
  it("leaves out what was cancelled and what came back, and puts what waits first", () => {
    const g = groupDrugs([d(1, "A", 5), d(2, "B", 4, "dispensed", { issues: [{ quantity: 3 }] }), d(3, "B", 2, "cancelled"), d(4, "B", 6, "pending", { issues: [] })]);
    expect(g.map((x) => x.name)).toEqual(["B", "A"]);
    expect([g[0].ordered, g[0].given, g[0].drugs[0].id]).toEqual([10, 3, 4]);
  });
});

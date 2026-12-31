import { describe, expect, it } from "vitest";
import { chargeLines, chargeOf } from "./ChargeBreakdown";

describe("a charge opens to its lines", () => {
  it("puts each line under its charge, others under Other services", () => {
    expect(chargeOf("lab")).toBe("lab");
    expect(chargeOf("nursing")).toBe("other");
    expect(chargeOf(undefined)).toBe("other");
  });
  it("says what of the stay's other bills was paid at OPD before admission, paid or still owed", () => {
    const items = [{ id: 1, category: "lab", description: "FBC", quantity: 1, unit_price: 5000, patient_amount: 5000, covered_amount: 0 }];
    const stay = [
      { id: 2, category: "lab", description: "2 pints of blood", quantity: 2, unit_price: 95000, patient_amount: 190000, covered_amount: 0, paid: true, paid_before_admission: true },
      { id: 3, category: "lab", description: "PCV", quantity: 1, unit_price: 3000, patient_amount: 3000, covered_amount: 0, paid: true, paid_before_admission: true },
      { id: 4, category: "pharmacy", description: "Diazepam", quantity: 1, unit_price: 700, patient_amount: 700, covered_amount: 0, paid: false, bill_owed: 700 },
    ];
    const lab = chargeLines("lab", items, stay);
    expect(lab.mine).toHaveLength(1);
    expect(lab.beforeAdmission).toBe(193000);
    expect(lab.owedElsewhere).toBe(0);
    expect(chargeLines("pharmacy", items, stay).owedElsewhere).toBe(700);
  });
});

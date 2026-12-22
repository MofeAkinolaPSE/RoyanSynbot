import { describe, expect, it } from "vitest";
import { payerSwitchTo } from "./VisitPayer";

describe("which way a visit's payer can switch", () => {
  it("HMO or staff scheme to the patient paying", () => {
    expect(payerSwitchTo("hmo", true)).toBe("private");
    expect(payerSwitchTo("staff", false)).toBe("private");
  });
  it("back to the HMO only when one is on file", () => {
    expect(payerSwitchTo("private", true)).toBe("hmo");
    expect(payerSwitchTo(null, true)).toBe("hmo");
    expect(payerSwitchTo("private", false)).toBeNull();
  });
});

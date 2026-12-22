import { describe, expect, it } from "vitest";
import { canChangeAllPrices, canChangeOwnPrices, ownPriceLists, pricesWord, switchPrices } from "./price-access";

describe("who may change prices", () => {
  it("an admin can, until switched off", () => {
    expect(canChangeAllPrices(["admin"], [])).toBe(true);
    const off = switchPrices(["admin"], [], "all", false);
    expect(off).toEqual(["no_prices"]);
    expect(canChangeAllPrices(["admin"], off)).toBe(false);
    expect(switchPrices(["admin"], off, "all", true)).toEqual([]);
  });
  it("a cashier cannot, until given it, and it can be taken away", () => {
    expect(canChangeAllPrices(["cashier"], [])).toBe(false);
    const on = switchPrices(["cashier"], [], "all", true);
    expect(on).toEqual(["prices"]);
    expect(pricesWord(["cashier"], on)).toBe("All prices");
    expect(switchPrices(["cashier"], on, "all", false)).toEqual([]);
    expect(pricesWord(["cashier"], [])).toBe("No");
  });
  it("the laboratory keeps its own list unless switched off", () => {
    expect(ownPriceLists(["lab"])).toContain("laboratory test prices");
    expect(canChangeOwnPrices(["lab"], [])).toBe(true);
    expect(pricesWord(["lab"], [])).toBe("Own list");
    const off = switchPrices(["lab"], [], "own", false);
    expect(canChangeOwnPrices(["lab"], off)).toBe(false);
    expect(pricesWord(["lab"], off)).toBe("No");
    expect(ownPriceLists(["cashier", "receptionist"])).toEqual([]);
  });
});

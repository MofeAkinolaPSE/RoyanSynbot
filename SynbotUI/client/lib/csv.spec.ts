import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv";

describe("parseCsv", () => {
  it("reads quotes, commas and breaks inside a cell, a leading mark and empty lines", () => {
    const t = '\uFEFFmrn,Card Number\r\nRH1,"REL 1276, G504/26"\r\n\r\nRH2,"say ""A"""\r\nRH3,"two\nlines"';
    expect(parseCsv(t)).toEqual([
      { mrn: "RH1", card_number: "REL 1276, G504/26" }, { mrn: "RH2", card_number: 'say "A"' }, { mrn: "RH3", card_number: "two\nlines" }]);
  });
  it("keeps the zeros an account number starts with", () => expect(parseCsv("account_number\n0012345678\n")[0].account_number).toBe("0012345678"));
});

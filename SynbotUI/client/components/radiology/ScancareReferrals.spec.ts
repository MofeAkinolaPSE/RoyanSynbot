import { describe, expect, it } from "vitest";
import { filterDues, sumDues } from "./ScancareReferrals";

const rows = [
  { referrer_id: 1, name: "CHIDERA", facility: "OJODU PHC", bank_name: "Wema Bank PLC", account_number: "0254843996", clients: 31, amount: 519000, paid: 519000, total_rebate: 103800, rebate_to_pay: 103800, expected: 0, lines: [{ patient_name: "Ada Obi" }] },
  { referrer_id: 2, name: "DELTA CROWN", facility: "HOSPITAL AND MATERNITY HOME", bank_name: null, clients: 2, amount: 100000, paid: 90000, total_rebate: 20000, rebate_to_pay: 18000, expected: 2000, lines: [] },
  { referrer_id: 3, name: "ADEYEMI", facility: "SOLID ROCK HOSPITAL", bank_name: "FIRST BANK", clients: 2, amount: 90000, paid: 90000, total_rebate: 18000, rebate_to_pay: 0, rebate_paid: 18000, expected: 0, lines: [] },
];

describe("finding a referring doctor in the dues", () => {
  it("finds by the doctor's name with or without Dr, the clinic, the bank, the account number or a client sent", () => {
    expect(filterDues(rows, "Dr chidera", "", "").map((d) => d.referrer_id)).toEqual([1]);
    expect(filterDues(rows, "solid rock", "", "").map((d) => d.referrer_id)).toEqual([3]);
    expect(filterDues(rows, "0254843996", "", "").map((d) => d.referrer_id)).toEqual([1]);
    expect(filterDues(rows, "ada obi", "", "").map((d) => d.referrer_id)).toEqual([1]);
    expect(filterDues(rows, "", "", "")).toHaveLength(3);
  });
  it("narrows to who is owed or has no bank details, and sorts", () => {
    expect(filterDues(rows, "", "no_bank", "").map((d) => d.referrer_id)).toEqual([2]);
    expect(filterDues(rows, "", "to_pay", "").map((d) => d.referrer_id)).toEqual([1, 2]);
    expect(filterDues(rows, "", "paid", "").map((d) => d.referrer_id)).toEqual([3]);
    expect(filterDues(rows, "", "", "name").map((d) => d.referrer_id)).toEqual([3, 1, 2]);
  });
  it("totals the doctors shown", () => {
    expect(sumDues(filterDues(rows, "", "to_pay", ""))).toMatchObject({ clients: 33, rebate_to_pay: 121800, expected: 2000 });
  });
});

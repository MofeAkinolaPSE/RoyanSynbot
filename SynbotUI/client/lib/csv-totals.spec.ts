import { describe, expect, it } from "vitest";
import { totalsRow } from "./csv-totals";

describe("the Total line at the end of a CSV report", () => {
  it("adds up amounts and counts, and leaves account numbers, rates and dates alone", () => {
    const labels = ["Doctor", "Facility", "Account number", "Clients", "Rate", "Date", "Total rebate", "To pay now"];
    const rows = [
      ["A", "X", "0254843996", 31, 20, "2026-12-01", 103800, "₦1,000"],
      ["B", "Y", "2054060353", 2, 20, "2026-12-02", 20800.5, ""],
    ];
    expect(totalsRow(labels, rows)).toEqual(["Total", "", "", 33, "", "", 124600.5, 1000]);
  });

  it("gives no second total to a table that ends in its own", () => {
    expect(totalsRow(["Item", "Amount"], [["a", 1], ["b", 2], ["Total", 3]])).toBeNull();
  });

  it("gives none when nothing can be added up", () => {
    expect(totalsRow(["Name", "Status"], [["a", "paid"], ["b", "due"]])).toBeNull();
  });

  it("does not add a column that mixes words and numbers", () => {
    expect(totalsRow(["Name", "Note", "Amount"], [["a", "5", 1], ["b", "later", 2]])).toEqual(["Total", "", 3]);
  });
});

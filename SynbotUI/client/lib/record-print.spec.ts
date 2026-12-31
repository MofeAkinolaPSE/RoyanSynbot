import { describe, expect, it } from "vitest";
import { noteBlocks, vitalColumns, vitalsFor } from "./record-print";

describe("noteBlocks", () => {
  it("prints results pasted from a screen as a table, the label before the paste above it", () => {
    const text = "Chief complaint: Fever x1/52\nReview of systems: Test\tResult\tUnit\tRange / comment\n"
      + "White blood cells (WBC)\t21.8\tx10^9/L\t4.0 - 10.0\nMalaria parasite (MP)\tSeen +\t\t\nNo cough";
    const b = noteBlocks(text);
    expect(b[0]).toEqual({ kind: "field", label: "Chief complaint", text: "Fever x1/52" });
    expect(b[1]).toEqual({ kind: "field", label: "Review of systems", text: "" });
    expect(b[2]).toEqual({ kind: "table", head: ["Test", "Result", "Unit", "Range / comment"],
      rows: [["White blood cells (WBC)", "21.8", "x10^9/L", "4.0 - 10.0"], ["Malaria parasite (MP)", "Seen +", "", ""]] });
    expect(b[3]).toEqual({ kind: "line", text: "No cough" });
  });
  it("keeps ordinary text as lines and one tabbed line as a line", () => {
    expect(noteBlocks("IV PCM 870mg tds\nA\tB")).toEqual([{ kind: "line", text: "IV PCM 870mg tds" }, { kind: "line", text: "A  B" }]);
  });
});

describe("vitals on the print", () => {
  const rows = [
    { id: 1, recorded_at: "2026-12-28T15:40:00Z", temperature: "38.60", pulse: 112, bp_systolic: 100, bp_diastolic: 60 },
    { id: 2, recorded_at: "2026-12-28T20:00:00Z", temperature: "37.20", pulse: 96 },
  ];
  it("one note printed alone takes the readings taken up to the note", () => {
    expect(vitalsFor(rows, { noteAt: "2026-12-28T16:43:00Z", max: 3 }).rows.map((r) => r.id)).toEqual([1]);
    expect(vitalsFor(rows, { noteAt: "2026-12-28T10:00:00Z", max: 3 }).rows.map((r) => r.id)).toEqual([1]);
  });
  it("shows only the columns something was recorded in, and counts what it leaves off", () => {
    expect(vitalColumns(rows).map((c) => c.key)).toEqual(["temperature", "pulse", "bp"]);
    expect(vitalColumns(rows)[0].get(rows[0])).toBe("38.6");
    expect(vitalColumns(rows)[2].get(rows[0])).toBe("100/60");
    expect(vitalsFor(rows, { max: 1 })).toEqual({ rows: [rows[1]], more: 1 });
  });
});

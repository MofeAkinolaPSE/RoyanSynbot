import { describe, it, expect } from "vitest";
import { cleanNoteText, isNursingNote } from "./note-text";

describe("cleanNoteText", () => {
  it("turns migrated escaping back into what was written", () => {
    expect(cleanNoteText("had his i\\\\v Amoxyl at 6am n\\\\d 2pm")).toBe("had his i/v Amoxyl at 6am n/d 2pm");
    expect(cleanNoteText("?? PNEUMONIA<br />\\r\\n?? BRONCHIOLITIS<br />\\r\\nMALARIA"))
      .toBe("?? PNEUMONIA\n\n?? BRONCHIOLITIS\n\nMALARIA");
  });
  it("leaves ordinary text alone", () => {
    expect(cleanNoteText("BP 120/80, stable.\nCont mgt")).toBe("BP 120/80, stable.\nCont mgt");
    expect(cleanNoteText(null)).toBe("");
  });
});

describe("isNursingNote", () => {
  it("splits nurses' from doctors' notes", () => {
    expect(isNursingNote({ note_type: "nursing" })).toBe(true);
    expect(isNursingNote({ note_type: "soap" })).toBe(false);
    expect(isNursingNote({ note_type: "progress" })).toBe(false);
  });
});

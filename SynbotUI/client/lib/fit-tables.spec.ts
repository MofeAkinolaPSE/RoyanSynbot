import { describe, expect, it } from "vitest";
import { chooseFit, settle } from "./fit-tables";

describe("chooseFit", () => {
  it("leaves a table that fits alone", () => expect(chooseFit(1000, 1000, () => 0, () => 0, 8)).toBe(""));
  it("tightens first", () => expect(chooseFit(700, 760, () => 690, () => 690, 6)).toBe("snug"));
  it("wraps every cell on a laptop rather than turning rows into cards", () => expect(chooseFit(700, 1200, () => 900, () => 690, 6)).toBe("tight"));
  it("keeps the nurses' queue a table between 600 and 900px, whatever the rows hold", () => {
    expect(chooseFit(880, 1300, () => 1000, () => 860, 8)).toBe("tight");
    expect(chooseFit(860, 1300, () => 1000, () => 900, 8)).toBe("tight");
  });
  it("turns rows into cards on a phone when wrapping is not enough", () => expect(chooseFit(500, 1200, () => 900, () => 690, 6)).toBe("stack"));
  it("turns rows into cards when columns would be a word wide, even if they fit", () => expect(chooseFit(340, 340, () => 340, () => 340, 7)).toBe("stack"));
  it("keeps a big screen's wide table a table", () => expect(chooseFit(1080, 1500, () => 1300, () => 1070, 14)).toBe("tight"));
  it("keeps a very wide table a table on a computer screen (it slides in its own box)", () => expect(chooseFit(1080, 1900, () => 1600, () => 1300, 14)).toBe("tight"));
  it("ignores a table that is not on screen", () => expect(chooseFit(0, 0, () => 0, () => 0, 5)).toBe(""));
});

describe("settle (a table does not flip as its rows change)", () => {
  it("keeps the wrapped look when the normal one only just fits", () => expect(settle("tight", "", "tight", false)).toBe("tight"));
  it("takes a looser look that fits with room to spare", () => expect(settle("tight", "", "snug", false)).toBe("snug"));
  it("tightens at once when the rows need it", () => expect(settle("", "tight", "tight", false)).toBe("tight"));
  it("decides afresh when the space itself changes", () => expect(settle("tight", "", "tight", true)).toBe(""));
});

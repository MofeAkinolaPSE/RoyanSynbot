import { describe, expect, it } from "vitest";
import { chooseFit } from "./fit-tables";

describe("chooseFit", () => {
  it("leaves a table that fits alone", () => expect(chooseFit(1000, 1000, () => 0, () => 0, 8)).toBe(""));
  it("tightens first", () => expect(chooseFit(700, 760, () => 690, () => 690, 6)).toBe("snug"));
  it("turns rows into cards when tightening is not enough", () => expect(chooseFit(700, 1200, () => 900, () => 690, 6)).toBe("stack"));
  it("turns rows into cards when columns would be a word wide, even if they fit", () => expect(chooseFit(340, 340, () => 340, () => 340, 7)).toBe("stack"));
  it("keeps a big screen's wide table a table", () => expect(chooseFit(1080, 1500, () => 1300, () => 1070, 14)).toBe("tight"));
  it("never leaves a table wider than its space, on a big screen too", () => expect(chooseFit(1080, 1900, () => 1600, () => 1300, 14)).toBe("stack"));
  it("ignores a table that is not on screen", () => expect(chooseFit(0, 0, () => 0, () => 0, 5)).toBe(""));
});

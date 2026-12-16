import { describe, expect, it } from "vitest";
import { idleState } from "./idle";

const T = 1_000_000_000;
describe("idle sign-out", () => {
  it("leaves a person in while they work", () => {
    expect(idleState(T + 5 * 60_000, T, 20)).toEqual({ out: false, secondsLeft: null });
  });
  it("warns in the last minute and then signs out", () => {
    expect(idleState(T + 19 * 60_000 + 15_000, T, 20)).toEqual({ out: false, secondsLeft: 45 });
    expect(idleState(T + 20 * 60_000, T, 20).out).toBe(true);
    expect(idleState(T + 9 * 3_600_000, T, 20).out).toBe(true); // the computer was left overnight
  });
  it("never signs out when it is turned off (the signing tablet) or nothing is known yet", () => {
    expect(idleState(T + 9 * 3_600_000, T, 0).out).toBe(false);
    expect(idleState(T, null, 20).out).toBe(false);
  });
});

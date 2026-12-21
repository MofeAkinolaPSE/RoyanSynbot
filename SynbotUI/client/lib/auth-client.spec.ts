import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthClient, RENEW_LIMIT_MS } from "./auth-client";

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "");
const token = (left: number) => `${b64({ alg: "HS256" })}.${b64({ sub: "u1", exp: Math.floor(Date.now() / 1000) + left })}.x`;
const answer = (left: number) => new Response(JSON.stringify({
  access_token: token(left), token_type: "bearer", expires_in: left, roles: ["cashier"], hidden_pages: ["/reports"], must_change_password: false,
}), { status: 200 });
const wait = (ms: number) => new Promise<false>((r) => setTimeout(() => r(false), ms));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// Receipts stuck on "Loading…" (client, 21 Dec 2026)
describe("a receipt's new tab", () => {
  it("gets the session from the open Roy tab without asking the server", async () => {
    const ask = vi.fn(async () => answer(900));
    vi.stubGlobal("fetch", ask);
    const open = new AuthClient(), fresh = new AuthClient();
    open.shareSession(); fresh.shareSession();
    await open.refresh();
    const stop = new AbortController();
    expect(await Promise.race([fresh.sessionFromAnotherTab(stop.signal), wait(2000)])).toBe(true);
    expect(fresh.getRoles()).toEqual(["cashier"]);
    expect(fresh.getHiddenPages()).toEqual(["/reports"]);
    expect(ask).toHaveBeenCalledTimes(1);
    open.clear(); fresh.clear();
    stop.abort();
  });
  it("is not given a session that has ended", async () => {
    vi.stubGlobal("window", { dispatchEvent: () => true });
    vi.stubGlobal("fetch", async () => answer(20));
    const open = new AuthClient(), fresh = new AuthClient();
    open.shareSession(); fresh.shareSession();
    await open.refresh();
    const stop = new AbortController();
    expect(await Promise.race([fresh.sessionFromAnotherTab(stop.signal), wait(300)])).toBe(false);
    stop.abort();
  });
  it("gives up on a renewal the server never answers, so it can be tried again", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => new Promise((_ok, no) =>
      init.signal!.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")))));
    const out = new AuthClient().refresh().then(() => "answered", (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(RENEW_LIMIT_MS + 10);
    expect(await out).toMatch(/did not answer/);
  });
});

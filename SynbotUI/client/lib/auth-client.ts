import { apiUrl } from "@/lib/api-base";
import { announceSignOut, setIdleMinutes } from "@/lib/idle";

type TokenResponse = {
  access_token: string;
  token_type: string;
  expires_in: number;
  roles: string[];
  must_change_password?: boolean;
  idle_minutes?: number;     // signed out after this long without touching Roy (0 = never)
  hidden_pages?: string[];   // pages unticked from their roles' template on User Access
};

/** Renewing the sign-in never waits on one request for longer than this: it is given up and sent again. */
export const RENEW_LIMIT_MS = 12_000;
const LOGOUT_LIMIT_MS = 5_000;
const CHANNEL = "roy-session";
const SIGNED_IN_AS = "roy-signed-in-as";

/** fetch with a time limit. A request that hangs used to leave a new tab at "Loading…" for ever (client, 21 Dec 2026). */
async function fetchWithin(ms: number, url: string, init: RequestInit): Promise<Response> {
  const own = new AbortController();
  const outer = init.signal;
  const stop = () => own.abort();
  if (outer?.aborted) own.abort();
  outer?.addEventListener("abort", stop);
  let late = false;
  const timer = setTimeout(() => { late = true; own.abort(); }, ms);
  try {
    return await fetch(url, { ...init, signal: own.signal });
  } catch (err) {
    if (late) throw new Error(`The server did not answer in ${Math.round(ms / 1000)} seconds.`);
    throw err;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", stop);
  }
}

const tokenPart = (token: string | null, key: string): any => {
  try { return JSON.parse(atob(token!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))[key]; } catch { return null; }
};

export class AuthClient {
  private accessToken: string | null = null;
  private roles: string[] = [];
  private mustChange = false;   // item 5.2: signed in with a temporary password
  private hiddenPages: string[] = [];
  private refreshPromise: Promise<boolean> | null = null;
  private lastAuthError: string | null = null;
  private channel: BroadcastChannel | null = null;

  /**
   * Receipts, invoices and forms open in a new tab, which starts with no session in memory. The Roy tab it was opened
   * from (or any other open one) hands it over at once, so printing does not wait on the server renewing the sign-in.
   * It passes between this browser's own Roy tabs only and is never written down.
   */
  shareSession(): void {
    if (this.channel || typeof BroadcastChannel === "undefined") return;
    this.channel = new BroadcastChannel(CHANNEL);
    this.channel.addEventListener("message", (e: MessageEvent) => {
      const { ask, to, session } = (e.data ?? {}) as { ask?: string; to?: string; session?: TokenResponse };
      if (ask) {
        const left = Number(tokenPart(this.accessToken, "exp") ?? 0) - Date.now() / 1000;
        if (!this.accessToken || left < 60) return;
        // someone else signed in since, in another tab: that one answers
        let latest: string | null = null;
        try { latest = localStorage.getItem(SIGNED_IN_AS); } catch { /* private window */ }
        if (latest && latest !== this.getSubject()) return;
        this.channel?.postMessage({ to: ask, session: {
          access_token: this.accessToken, token_type: "bearer", expires_in: Math.floor(left), roles: this.roles,
          must_change_password: this.mustChange, hidden_pages: this.hiddenPages,
        } satisfies TokenResponse });
      } else if (to && session) this.waiting.get(to)?.(session);
    });
  }
  private waiting = new Map<string, (s: TokenResponse) => void>();

  /** The session of another open Roy tab. Settles only when one answers; asks again every second until `stop`. */
  sessionFromAnotherTab(stop: AbortSignal): Promise<true> {
    return new Promise((resolve) => {
      if (!this.channel || stop.aborted) return;
      const me = `${Date.now()}-${Math.random()}`;
      const ask = () => this.channel?.postMessage({ ask: me });
      const again = setInterval(ask, 1000);
      const end = () => { clearInterval(again); this.waiting.delete(me); };
      stop.addEventListener("abort", end);
      this.waiting.set(me, (session) => {
        end();
        if (!this.accessToken) this.applyTokenResponse(session);
        resolve(true);
      });
      ask();
    });
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  getToken(): string | null {
    return this.getAccessToken();
  }

  isAuthenticated(): boolean {
    return !!this.accessToken;
  }

  getRoles(): string[] {
    return this.roles;
  }

  /** Pages unticked for this person on User Access: kept out of their menu and their routes. */
  getHiddenPages(): string[] {
    return this.hiddenPages;
  }

  /** Signed in with a temporary password: the only thing allowed is choosing their own (the server enforces it). */
  mustChangePassword(): boolean {
    return this.mustChange;
  }

  getLastAuthError(): string | null {
    return this.lastAuthError;
  }

  getSubject(): string | null {
    if (!this.accessToken) return null;
    try {
      const parts = this.accessToken.split(".");
      if (parts.length < 2) return null;
      const payloadJson = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
      const payload = JSON.parse(payloadJson) as { sub?: string; user_id?: string };
      return payload.sub || payload.user_id || null;
    } catch {
      return null;
    }
  }

  async login(email: string, password: string): Promise<void> {
    const body = new URLSearchParams();
    body.set("username", email);
    body.set("password", password);

    const res = await fetch(apiUrl("/token"), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      credentials: "include", // required to receive/store the httpOnly refresh-token cookie
    });
    if (!res.ok) {
      this.lastAuthError = `login_failed:${res.status}`;
      let detail = "";
      try { detail = ((await res.json()) as { detail?: string })?.detail ?? ""; } catch { /* keep the generic message */ }
      // Only a few messages are worth showing as they are (an expired temporary password); the rest stay generic.
      throw new Error(/temporary password/i.test(detail) ? detail : "Invalid credentials");
    }
    const data = (await res.json()) as TokenResponse;
    this.applyTokenResponse(data);
    this.lastAuthError = null;
  }

  async refresh(signal?: AbortSignal): Promise<boolean> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.refreshInternal(signal);
    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async refreshInternal(signal?: AbortSignal): Promise<boolean> {
    // The refresh token lives in an httpOnly cookie now — the browser sends it
    // automatically (credentials: "include"), and JS can't read it to pre-check
    // presence, so we always attempt the call and let the server say no.
    try {
      let res: Response;
      // Only the server saying "no such session" signs a person out. Busy or restarting (429, 5xx) is waited out.
      for (let wait = 500; ; wait *= 2) {
        res = await fetchWithin(RENEW_LIMIT_MS, apiUrl("/refresh"), { method: "POST", credentials: "include", signal });
        if (res.status !== 429 && res.status < 500) break;
        if (wait > 8000) throw new Error(`The server is busy (${res.status}).`);
        await new Promise((r) => setTimeout(r, wait + Math.random() * 300));
      }
      if (!res.ok) {
        let detail = `${res.status}`;
        try {
          const payload = (await res.json()) as { detail?: string; error?: string };
          detail = payload?.detail || payload?.error || detail;
        } catch {
          // Ignore parse errors; keep status-only detail
        }
        this.lastAuthError = `refresh_failed:${detail}`;
        this.clear();
        return false;
      }
      const data = (await res.json()) as TokenResponse;
      this.applyTokenResponse(data);
      this.lastAuthError = null;
      return true;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // Request was intentionally cancelled (e.g. StrictMode cleanup). Not an error.
        return false;
      }
      throw err;
    }
  }

  async logout(): Promise<void> {
    try {
      await fetchWithin(LOGOUT_LIMIT_MS, apiUrl("/logout"), {
        method: "POST",
        credentials: "include", // sends the refresh cookie so the server can revoke it and clear it
      });
    } catch {
      // Ignore network failures during local logout.
    }
    this.clear();
    announceSignOut();
  }

  private applyTokenResponse(data: TokenResponse): void {
    this.accessToken = data.access_token;
    this.roles = Array.isArray(data.roles) ? data.roles : [];
    this.mustChange = !!data.must_change_password;
    this.hiddenPages = Array.isArray(data.hidden_pages) ? data.hidden_pages : [];
    try { const me = this.getSubject(); if (me) localStorage.setItem(SIGNED_IN_AS, me); } catch { /* private window */ }
    if (typeof data.idle_minutes === "number") setIdleMinutes(data.idle_minutes);
    this.lastAuthError = null;
  }

  clear(): void {
    this.accessToken = null;
    this.roles = [];
    this.mustChange = false;
    this.hiddenPages = [];
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("auth:expired"));
    }
  }
}

export const authClient = new AuthClient();

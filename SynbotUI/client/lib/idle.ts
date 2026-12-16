/**
 * Signing out a person who has left the computer (client, 16 Dec 2026). How long is set on User Access; the server
 * sends it with every sign-in. "Last touched" is shared between this browser's tabs: working in one keeps them all in.
 */
const TOUCHED = "roy-last-touched";
const LIMIT = "roy-idle-minutes";
export const SIGNED_OUT = "roy-signed-out";
export const WARN_SECONDS = 60;

/** Where the person stands: still in, about to be signed out (with the seconds left), or out. */
export function idleState(now: number, touched: number | null, minutes: number): { out: boolean; secondsLeft: number | null } {
  if (!minutes || touched === null || !Number.isFinite(touched)) return { out: false, secondsLeft: null };
  const left = Math.ceil((touched + minutes * 60_000 - now) / 1000);
  return { out: left <= 0, secondsLeft: left > 0 && left <= WARN_SECONDS ? left : null };
}

const read = (k: string): number | null => {
  try { const v = localStorage.getItem(k); return v === null ? null : Number(v); } catch { return null; }
};
const write = (k: string, v: number) => { try { localStorage.setItem(k, String(v)); } catch { /* private window: this tab only */ } };

export const idleMinutes = () => read(LIMIT) || 0;
export const setIdleMinutes = (m: number) => write(LIMIT, m);
export const touch = () => write(TOUCHED, Date.now());
export const idleNow = () => idleState(Date.now(), read(TOUCHED), idleMinutes());
/** Tell this browser's other tabs that the person has signed out. */
export const announceSignOut = () => write(SIGNED_OUT, Date.now());

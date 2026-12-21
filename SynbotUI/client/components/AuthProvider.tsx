import { PropsWithChildren, createContext, useContext, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { authClient } from "@/lib/auth-client";
import { IdleSignOut } from "@/components/IdleSignOut";
import { SIGNED_OUT, idleNow, touch } from "@/lib/idle";
import { withImplied } from "@/lib/nav-access";
import { usePresenceHeartbeat } from "@/hooks/use-presence-heartbeat";

type AuthContextValue = {
  isAuthenticated: boolean;
  isLoading: boolean;
  /** While opening: what went wrong on the last try, shown on the waiting page (null = nothing yet). */
  waitingFor: string | null;
  roles: string[];
  /** A pharmacy technician (pharmacy meeting, Dec 2026): works the pharmacy as a pharmacist - "pharmacist" is in roles
   *  for the pages - but does not set prices, edit drugs or the brand lists. */
  isPharmTech: boolean;
  /** Signed in with a temporary password (item 5.2): show only "choose your password". */
  mustChangePassword: boolean;
  /** Pages unticked for this person on User Access (their roles' template minus these is what they open). */
  hiddenPages: string[];
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<boolean>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
};

const AuthProvider = ({ children }: PropsWithChildren) => {
  // Optimistic auth: if an access token is already in memory (e.g. navigated here
  // right after login), trust it immediately. Otherwise we can't know client-side
  // whether a session exists — the refresh token lives in an httpOnly cookie that
  // JS can't read — so show a brief loading state and always attempt a background
  // refresh() to find out; the server will say no quickly if there's no cookie.
  const [isLoading, setIsLoading] = useState(!authClient.isAuthenticated());
  const [isAuthenticated, setIsAuthenticated] = useState(authClient.isAuthenticated());
  const [roles, setRoles] = useState<string[]>(authClient.getRoles());
  const [mustChangePassword, setMustChange] = useState(authClient.mustChangePassword());

  const [waitingFor, setWaitingFor] = useState<string | null>(null);   // why opening is taking long, in words

  const queryClient = useQueryClient();
  usePresenceHeartbeat(isAuthenticated && !roles.includes("signing_tablet"));

  useEffect(() => {
    let active = true;
    authClient.shareSession();
    const controller = new AbortController();

    const onAuthExpired = () => {
      if (!active) return;
      setIsAuthenticated(false);
      setRoles([]);
      setMustChange(false);
    };
    window.addEventListener("auth:expired", onAuthExpired as EventListener);
    // Signed out in another tab: this one goes too.
    const onStorage = (e: StorageEvent) => { if (e.key === SIGNED_OUT && e.newValue) authClient.clear(); };
    window.addEventListener("storage", onStorage);

    if (authClient.isAuthenticated()) {
      // Access token already in memory (e.g. navigated here right after login) — nothing to do.
      setIsLoading(false);
    } else {
      // Cold page load — attempt to restore the session via the httpOnly refresh cookie.
      (async () => {
        // No network on opening (a tablet or laptop woken before its Wi-Fi): keep trying instead of stopping at "Loading".
        let ok = false;
        // Roy was closed without signing out and the computer left: the next person to open it signs in as themselves.
        if (idleNow().out) await authClient.logout();
        // A receipt, an invoice or a form opened from Roy: the tab it came from hands over the session (client, 21 Dec 2026).
        const given = authClient.sessionFromAnotherTab(controller.signal);
        const pause = (ms: number) => new Promise<false>((r) => setTimeout(() => r(false), ms));
        ok = await Promise.race([given, pause(400)]);
        for (let wait = 1000; active && !ok; wait = Math.min(wait * 2, 5_000)) {
          try { ok = await Promise.race([given, authClient.refresh(controller.signal)]); break; }
          catch (err) {
            if (active) setWaitingFor(err instanceof Error && !/fetch/i.test(err.message) ? err.message : "The server cannot be reached.");
            ok = await Promise.race([given, pause(wait)]);
          }
        }
        ok = ok || authClient.isAuthenticated();
        if (!active) return;
        const roleList = authClient.getRoles();
        setIsAuthenticated(ok || authClient.isAuthenticated());
        setRoles(roleList);
        setMustChange(authClient.mustChangePassword());
        if (ok) {
          localStorage.setItem("synbot_config", JSON.stringify({
            apiBaseUrl: (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || "",
            role: roleList[0] ?? "staff",
          }));
        }
        setIsLoading(false);
      })();
    }

    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("auth:expired", onAuthExpired as EventListener);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      isAuthenticated,
      isLoading,
      waitingFor,
      login: async (email: string, password: string) => {
        await authClient.login(email, password);
        touch();
        queryClient.clear();   // never show what a previous login fetched in this browser
        setIsAuthenticated(true);
        setIsLoading(false);   // signed in by hand while the page was still trying to renew
        const roleList = authClient.getRoles();
        setRoles(roleList);
        setMustChange(authClient.mustChangePassword());
        localStorage.setItem("synbot_config", JSON.stringify({
          apiBaseUrl: (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || "",
          role: roleList[0] ?? "staff",
        }));
      },
      logout: async () => {
        await authClient.logout();
        queryClient.clear();
        localStorage.removeItem("synbot_config");
        setIsAuthenticated(false);
        setRoles([]);
        setMustChange(false);
      },
      refresh: async () => {
        const ok = await authClient.refresh();
        const roleList = authClient.getRoles();
        setIsAuthenticated(ok || authClient.isAuthenticated());
        setRoles(roleList);
        setMustChange(authClient.mustChangePassword());
        if (ok) {
          localStorage.setItem("synbot_config", JSON.stringify({
            apiBaseUrl: (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || "",
            role: roleList[0] ?? "staff",
          }));
        }
        return ok;
      },
      // a pharmacy technician opens the pharmacist's pages (the server checks the same way: middleware IMPLIED_ROLES)
      roles: withImplied(roles.includes("pharm_tech") && !roles.includes("pharmacist") ? [...roles, "pharmacist"] : roles),
      isPharmTech: roles.includes("pharm_tech") && !roles.includes("pharmacist") && !roles.includes("admin"),
      mustChangePassword,
      // read with the roles: both come from the same sign-in / refresh response
      hiddenPages: isAuthenticated ? authClient.getHiddenPages() : [],
    }),
    [isAuthenticated, isLoading, waitingFor, roles, mustChangePassword, queryClient],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {isAuthenticated && (
        <IdleSignOut onIdle={(minutes) => {
          sessionStorage.setItem("roy-idle-note", `You were signed out after ${minutes} minutes without using Roy.`);
          void value.logout();
        }} />
      )}
    </AuthContext.Provider>
  );
};

export default AuthProvider;

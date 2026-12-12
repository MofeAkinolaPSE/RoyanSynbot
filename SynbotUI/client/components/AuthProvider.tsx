import { PropsWithChildren, createContext, useContext, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { authClient } from "@/lib/auth-client";
import { usePresenceHeartbeat } from "@/hooks/use-presence-heartbeat";

type AuthContextValue = {
  isAuthenticated: boolean;
  isLoading: boolean;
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

  const queryClient = useQueryClient();
  usePresenceHeartbeat(isAuthenticated);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    const onAuthExpired = () => {
      if (!active) return;
      setIsAuthenticated(false);
      setRoles([]);
      setMustChange(false);
    };
    window.addEventListener("auth:expired", onAuthExpired as EventListener);

    if (authClient.isAuthenticated()) {
      // Access token already in memory (e.g. navigated here right after login) — nothing to do.
      setIsLoading(false);
    } else {
      // Cold page load — attempt to restore the session via the httpOnly refresh cookie.
      (async () => {
        const ok = await authClient.refresh(controller.signal);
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
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      isAuthenticated,
      isLoading,
      login: async (email: string, password: string) => {
        await authClient.login(email, password);
        queryClient.clear();   // never show what a previous login fetched in this browser
        setIsAuthenticated(true);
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
      roles: roles.includes("pharm_tech") && !roles.includes("pharmacist") ? [...roles, "pharmacist"] : roles,
      isPharmTech: roles.includes("pharm_tech") && !roles.includes("pharmacist") && !roles.includes("admin"),
      mustChangePassword,
      // read with the roles: both come from the same sign-in / refresh response
      hiddenPages: isAuthenticated ? authClient.getHiddenPages() : [],
    }),
    [isAuthenticated, isLoading, roles, mustChangePassword, queryClient],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export default AuthProvider;

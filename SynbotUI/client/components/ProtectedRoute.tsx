import { PropsWithChildren } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthProvider";
import { canViewByRoles, isPageHidden, resolveRouteRoles } from "@/lib/nav-access";
import { ChooseOwnPassword } from "./ChooseOwnPassword";

const ProtectedRoute = ({ children }: PropsWithChildren) => {
  const { isAuthenticated, isLoading, roles, mustChangePassword, hiddenPages } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="pw-page-surface min-h-screen flex items-center justify-center text-muted-foreground">
        Loading…
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  // Item 5.2: signed in with a temporary password - nothing else opens until they choose their own.
  if (mustChangePassword) {
    return <ChooseOwnPassword />;
  }

  // The tablet patients sign on (client, 16 Dec 2026): its account opens the signing page and nothing else.
  if (roles.includes("signing_tablet") && location.pathname !== "/signing-tablet") {
    return <Navigate to="/signing-tablet" replace />;
  }

  // Access rules are derived from nav-items.ts (the sidebar's own source of
  // truth) rather than a second hand-maintained list — the two used to be
  // separate and had already drifted (a receptionist could see "Front Desk"
  // in the sidebar but get bounced out on click; a management user could see
  // "Compliance" but not open it). Deriving both from one place makes that
  // class of bug structurally impossible.
  const requiredRoles = resolveRouteRoles(location.pathname);
  if (requiredRoles && !canViewByRoles(roles, requiredRoles)) {
    return <Navigate to="/" replace />;
  }
  // A page unticked for this person on User Access (their role's template minus that page).
  if (isPageHidden(location.pathname, hiddenPages)) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
};

export default ProtectedRoute;

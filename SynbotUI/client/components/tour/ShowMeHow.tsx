import { GraduationCap, ChevronDown } from "lucide-react";
import { useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/components/AuthProvider";
import { getWalkthroughsForRoles, type Walkthrough } from "@/lib/walkthroughs";
import { useWalkthrough } from "./WalkthroughProvider";

/**
 * "Show me how" — the on-demand entry point to a task walkthrough.
 *
 * Placed on the page it teaches rather than fired on first login: the moment
 * someone actually needs to know how the SOAP note works is when they are
 * looking at one, not on their first morning while a patient waits.
 *
 * `only` narrows to specific walkthroughs for a given screen; omit it to offer
 * everything available to that role.
 */
export function ShowMeHow({
  only,
  label = "Show me how",
  className,
  global = false,
}: {
  only?: string[];
  label?: string;
  className?: string;
  /** The app-wide button in the top bar: offers every walkthrough for the person's roles, the ones that teach
   *  the page they are on first, so a Show me how is on every page even when the page has no contextual one. */
  global?: boolean;
}) {
  const { roles } = useAuth();
  const { pathname } = useLocation();
  const { start: startWalkthrough } = useWalkthrough();

  // every walkthrough any of the person's roles may use (a chief with every role sees them all)
  let available = getWalkthroughsForRoles(roles?.length ? roles : ["admin"]);
  if (only?.length) available = available.filter((w) => only.includes(w.id));

  // The top-bar button must be on EVERY page for EVERY role (P16). A role whose
  // own walkthroughs are none (or none match this page) still gets the general
  // set, so the control is never absent — better a relevant-first list than no
  // "Show me how" at all. A contextual (`only`) button still hides when empty.
  if (global && available.length === 0) {
    available = getWalkthroughsForRoles(["admin", "management"]);
  }

  // Global button: put whatever teaches this exact page at the top, then the rest.
  if (global && available.length > 1) {
    const here = (w: Walkthrough) => (w.homeRoute && pathname.startsWith(w.homeRoute) ? 0 : 1);
    available = [...available].sort((a, b) => here(a) - here(b));
  }

  if (available.length === 0) return null;

  const start = (w: Walkthrough) => startWalkthrough(w.id);

  return (
    <>
      {available.length === 1 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={className ?? "h-7 gap-1.5 px-2 text-xs text-muted-foreground"}
          onClick={() => start(available[0])}
        >
          <GraduationCap className="h-3.5 w-3.5" />
          {label}
        </Button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={className ?? "h-7 gap-1.5 px-2 text-xs text-muted-foreground"}
            >
              <GraduationCap className="h-3.5 w-3.5" />
              {label}
              <ChevronDown className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            {available.map((w) => (
              <DropdownMenuItem
                key={w.id}
                onClick={() => start(w)}
                className="flex flex-col items-start gap-0.5 py-2"
              >
                <span className="text-xs font-medium">{w.title}</span>
                <span className="text-xs text-muted-foreground">{w.summary}</span>
                <span className="text-xs text-muted-foreground">
                  {w.estMinutes} min · {w.steps.length} steps
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

    </>
  );
}

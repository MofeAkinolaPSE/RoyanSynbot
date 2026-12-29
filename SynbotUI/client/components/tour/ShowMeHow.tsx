import { GraduationCap, ChevronDown, MapPin } from "lucide-react";
import { useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/components/AuthProvider";
import { cn } from "@/lib/utils";
import { getGuideById, getGuideForPage } from "@/lib/page-guides";
import { getWalkthroughsForRoles, type Walkthrough } from "@/lib/walkthroughs";
import { useWalkthrough } from "./WalkthroughProvider";
import { useBrandWords } from "@/lib/identity";

/**
 * "Show me how" - the guide of the page you are on.
 *
 * Pressing it starts that page's guide at once: every part is lit up and explained in turn (client, 17 Dec 2026). The
 * arrow beside it lists the tasks that can be walked through (`only` narrows them to this screen; `global`, the button
 * in the top bar, offers all of the person's). A side panel names its own guide (`guide="panel:lab"`); `guide=""` is for
 * a part of a page with no guide of its own.
 */
export function ShowMeHow({
  only,
  guide,
  label = "Show me how",
  className,
  global = false,
}: {
  only?: string[];
  guide?: string;
  label?: string;
  className?: string;
  global?: boolean;
}) {
  const { roles } = useAuth();
  const { pathname, search } = useLocation();
  const { start } = useWalkthrough();

  // every walkthrough any of the person's roles may use (a chief with every role sees them all)
  let tasks = getWalkthroughsForRoles(roles?.length ? roles : ["admin"]);
  if (only?.length) tasks = tasks.filter((w) => only.includes(w.id));
  else if (!global) tasks = [];
  // the button in the top bar is never without something to show (P16)
  if (global && tasks.length === 0) tasks = getWalkthroughsForRoles(["admin", "management"]);
  const here = (w: Walkthrough) => !!w.homeRoute && pathname.startsWith(w.homeRoute);
  if (global) tasks = [...tasks].sort((a, b) => Number(here(b)) - Number(here(a)));

  const page = guide === undefined ? getGuideForPage(pathname, search) : guide ? getGuideById(`guide:${guide}`) : undefined;
  // no guide written for the page: the walkthrough that teaches it is its guide
  const first = page ?? (global ? tasks.find(here) : tasks[0]);
  const rest = tasks.filter((w) => w.id !== first?.id);
  if (!first && rest.length === 0) return null;

  const look = className ?? "h-7 gap-1.5 px-2 text-xs text-muted-foreground";
  return (
    <span className="inline-flex items-center">
      {first && (
        <Button type="button" variant="ghost" size="sm" className={cn(look, rest.length > 0 && "rounded-r-none")}
          title={`${first.title}: every part explained, ${first.steps.length} steps`} onClick={() => start(first.id)}>
          <GraduationCap className="h-3.5 w-3.5" />
          {label}
        </Button>
      )}
      {rest.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="sm" aria-label="More guides" title="More guides"
              className={cn(look, first && "rounded-l-none border-l-0 px-1")}>
              {!first && <><GraduationCap className="h-3.5 w-3.5" />{label}</>}
              <ChevronDown className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-[70vh] w-80 overflow-y-auto">
            {first && (
              <>
                <DropdownMenuLabel className="text-xs">This page</DropdownMenuLabel>
                <Item w={first} onPick={start} here />
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs">A job, step by step</DropdownMenuLabel>
              </>
            )}
            {rest.map((w) => <Item key={w.id} w={w} onPick={start} />)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </span>
  );
}

function Item({ w, onPick, here }: { w: Walkthrough; onPick: (id: string) => void; here?: boolean }) {
  const bw = useBrandWords();
  return (
    <DropdownMenuItem onClick={() => onPick(w.id)} className={cn("flex flex-col items-start gap-0.5 py-2", here && "bg-primary/10")}>
      <span className="flex items-center gap-1 text-xs font-medium">{here && <MapPin className="h-3 w-3 text-primary" />}{bw(w.title)}</span>
      <span className="text-xs text-muted-foreground">{bw(w.summary)}</span>
      <span className="text-xs text-muted-foreground">{w.estMinutes} min · {w.steps.length} steps</span>
    </DropdownMenuItem>
  );
}

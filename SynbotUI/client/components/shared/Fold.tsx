import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A named folder in a side panel: shut, it is one line (its name, a count and the gist); open, it shows everything
 * (urology head, 22 Dec 2026: "too much information at once... more foldable, like folders").
 */
export function Fold({ title, icon, count, gist, open: startOpen = false, tone, "data-tour-id": tour, className, children }: {
  title: string;
  icon?: ReactNode;
  count?: number;
  /** One line said beside the name, so a shut folder still tells the doctor something (the latest vitals, the last note). */
  gist?: ReactNode;
  open?: boolean;
  /** A coloured edge for a folder that matters most (blue for the doctor's own). */
  tone?: "blue" | "rose" | "teal" | "amber";
  "data-tour-id"?: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const edge = tone && { blue: "border-l-blue-600", rose: "border-l-rose-500", teal: "border-l-teal-600", amber: "border-l-amber-500" }[tone];
  return (
    <section className={cn("rounded-lg border bg-card shadow-sm", edge && `border-l-4 ${edge}`, className)} data-tour-id={tour}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left hover:bg-muted/50">
        {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
        {icon}
        <span className="shrink-0 text-sm font-semibold">{title}</span>
        {count != null && (
          <span className="shrink-0 rounded-full bg-muted px-2 text-xs font-semibold tabular-nums">{count}</span>
        )}
        {gist && !open && <span className="ml-auto min-w-0 truncate text-xs text-foreground/75">{gist}</span>}
      </button>
      {open && <div className="space-y-2 border-t px-3 py-3">{children}</div>}
    </section>
  );
}

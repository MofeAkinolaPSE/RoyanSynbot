import { type LucideIcon, Plus, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { HelpHint } from "@/components/help/HelpHint";

interface CoverSheetWidgetProps {
  title: string;
  icon: LucideIcon;
  count?: number;
  isLoading?: boolean;
  isEmpty?: boolean;
  emptyLabel?: string;
  onAdd?: () => void;
  addLabel?: string;
  onViewAll?: () => void;
  viewAllLabel?: string;
  /** Id from lib/help-hints — renders a "?" beside the title explaining this card. */
  helpHintId?: string;
  children?: React.ReactNode;
  className?: string;
  /** Accent colour; by default chosen from the title so each kind of card is recognisable at a glance. */
  tone?: Tone;
}

type Tone = "red" | "amber" | "violet" | "teal" | "blue" | "sky" | "emerald" | "slate" | "rose" | "indigo";

// Each tone: card accent bar, icon chip, count badge (when there is something to count).
const TONES: Record<Tone, { bar: string; chip: string; count: string }> = {
  red:     { bar: "before:bg-red-500",     chip: "bg-red-500/12 text-red-700 dark:text-red-300",         count: "border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-300" },
  amber:   { bar: "before:bg-amber-500",   chip: "bg-amber-500/15 text-amber-800 dark:text-amber-300",   count: "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-300" },
  violet:  { bar: "before:bg-violet-500",  chip: "bg-violet-500/12 text-violet-700 dark:text-violet-300", count: "border-violet-500/40 bg-violet-500/10 text-violet-800 dark:text-violet-300" },
  teal:    { bar: "before:bg-teal-500",    chip: "bg-teal-500/12 text-teal-700 dark:text-teal-300",       count: "border-teal-500/40 bg-teal-500/10 text-teal-800 dark:text-teal-300" },
  blue:    { bar: "before:bg-blue-500",    chip: "bg-blue-500/12 text-blue-700 dark:text-blue-300",       count: "border-blue-500/40 bg-blue-500/10 text-blue-800 dark:text-blue-300" },
  sky:     { bar: "before:bg-sky-500",     chip: "bg-sky-500/12 text-sky-700 dark:text-sky-300",          count: "border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-300" },
  emerald: { bar: "before:bg-emerald-500", chip: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300", count: "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" },
  slate:   { bar: "before:bg-slate-400",   chip: "bg-slate-500/12 text-slate-700 dark:text-slate-300",    count: "border-slate-500/40 bg-slate-500/10 text-slate-800 dark:text-slate-200" },
  rose:    { bar: "before:bg-rose-500",    chip: "bg-rose-500/12 text-rose-700 dark:text-rose-300",       count: "border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-300" },
  indigo:  { bar: "before:bg-indigo-500",  chip: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300", count: "border-indigo-500/40 bg-indigo-500/10 text-indigo-800 dark:text-indigo-300" },
};

function toneFor(title: string): Tone {
  const t = title.toLowerCase();
  if (t.includes("allerg")) return "red";
  if (t.includes("problem") || t.includes("posting") || t.includes("reminder")) return "amber";
  if (t.includes("medication") || t.includes("prescri")) return "violet";
  if (t.includes("vital") || t.includes("observation")) return "teal";
  if (t.includes("lab")) return "emerald";
  if (t.includes("radiology") || t.includes("image") || t.includes("x-ray")) return "sky";
  if (t.includes("visit") || t.includes("appointment") || t.includes("ward")) return "blue";
  if (t.includes("immuni") || t.includes("bab")) return "rose";
  if (t.includes("document")) return "indigo";
  return "slate";
}

/**
 * One CPRS cover-sheet card shell — a compact, independently-scrollable
 * widget with a header (icon, title, count badge, optional add action) and
 * a bounded-height body. Shared across all 9 cover-sheet widgets so the page
 * doesn't repeat the same wrapper markup 9 times, and so future cover-sheet
 * work (more widgets are coming) has one place to adjust the shell.
 */
export function CoverSheetWidget({
  title,
  icon: Icon,
  count,
  isLoading,
  isEmpty,
  emptyLabel = "Nothing to show",
  onAdd,
  addLabel = "Add",
  onViewAll,
  viewAllLabel = "View all",
  helpHintId,
  children,
  className,
  tone,
}: CoverSheetWidgetProps) {
  const T = TONES[tone ?? toneFor(title)];
  return (
    // A coloured bar along the top and a lift on hover, so the cards read as
    // distinct, live things rather than one grey wall.
    <Card className={cn(
      "group relative flex flex-col overflow-hidden border-border/80 shadow-sm transition-all duration-150",
      "before:absolute before:inset-x-0 before:top-0 before:h-1 before:content-['']", T.bar,
      "hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md",
      className)}>
      <CardHeader className="flex-row items-center gap-2 space-y-0 border-b border-border/60 bg-muted/30 px-3 pb-2 pt-3.5">
        <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md", T.chip)}>
          <Icon className="h-4 w-4" />
        </span>
        <CardTitle
          className={cn("text-[13px] font-semibold tracking-tight text-foreground", onViewAll && "cursor-pointer hover:text-primary")}
          onClick={onViewAll}
        >
          {title}
        </CardTitle>
        {helpHintId && <HelpHint id={helpHintId} />}
        {typeof count === "number" && (
          <Badge variant="outline" className={cn("h-5 px-1.5 py-0 text-xs font-semibold tabular-nums",
            count > 0 ? T.count : "text-muted-foreground")}>
            {count}
          </Badge>
        )}
        {onAdd && (
          <Button
            size="icon"
            variant="ghost"
            className="ml-auto h-7 w-7 shrink-0 rounded-md border border-transparent hover:border-border hover:bg-background"
            onClick={onAdd}
            aria-label={addLabel}
            title={addLabel}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col px-3 pb-2.5 pt-2">
        {/* Raised alongside the type-scale bump: at 14px, max-h-44 showed only
            about four of the six preview rows, so a third of each widget sat
            behind a scrollbar nobody would notice. */}
        {/* Rows inside a card get a hover highlight and full-strength text, whatever markup the card uses. */}
        <div className={cn("max-h-56 flex-1 overflow-y-auto pr-0.5 text-foreground",
          "[&>div>*]:-mx-1.5 [&>div>*]:rounded-md [&>div>*]:px-1.5 [&>div>*]:py-1 [&>div>*]:transition-colors",
          "[&>div>*:hover]:bg-muted/80 [&>div>*:nth-child(even)]:bg-muted/25")}>
          {isLoading ? (
            <div className="flex items-center justify-center py-6 text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            </div>
          ) : isEmpty ? (
            <p className="my-1 rounded-md border border-dashed py-3 text-center text-xs italic text-muted-foreground">{emptyLabel}</p>
          ) : (
            children
          )}
        </div>
        {onViewAll && !isEmpty && !isLoading && (
          <button
            type="button"
            onClick={onViewAll}
            className="mt-2 shrink-0 self-start rounded px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-primary/10"
          >
            {viewAllLabel} →
          </button>
        )}
      </CardContent>
    </Card>
  );
}

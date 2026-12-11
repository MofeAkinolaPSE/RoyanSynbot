import { type LucideIcon, Plus, Loader2, ChevronRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
}

/**
 * One CPRS cover-sheet card.
 *
 * Look (Dec 2026, after the walkthrough): the hospital's own blue and grey only.
 * Per-card rainbow accents read as busy, so every card shares one restrained
 * style: a white card lifted off the page by a border and shadow, a lightly
 * tinted header band, and rows that clearly light up (blue tint plus a blue
 * edge) under the pointer so it is obvious what a click will open.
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
}: CoverSheetWidgetProps) {
  return (
    <Card className={cn(
      "flex flex-col overflow-hidden rounded-xl border border-slate-300/70 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.08)] transition-shadow duration-150",
      "hover:shadow-[0_4px_14px_rgba(15,23,42,0.10)] dark:border-border dark:bg-card",
      className)}>
      <CardHeader className="flex-row items-center gap-2 space-y-0 border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-border dark:bg-muted/40">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <Icon className="h-4 w-4" />
        </span>
        <CardTitle
          className={cn("text-[13px] font-semibold tracking-tight text-slate-800 dark:text-foreground", onViewAll && "cursor-pointer hover:text-primary")}
          onClick={onViewAll}
        >
          {title}
        </CardTitle>
        {helpHintId && <HelpHint id={helpHintId} />}
        {typeof count === "number" && (
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums",
            count > 0 ? "bg-primary/10 text-primary" : "bg-slate-200/70 text-slate-500 dark:bg-muted dark:text-muted-foreground")}>
            {count}
          </span>
        )}
        {onAdd && (
          <Button size="icon" variant="ghost"
            className="ml-auto h-7 w-7 shrink-0 rounded-md text-slate-500 hover:bg-primary/10 hover:text-primary"
            onClick={onAdd} aria-label={addLabel} title={addLabel}>
            <Plus className="h-4 w-4" />
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col px-2 pb-2 pt-1.5">
        {/* Rows: whatever markup a card uses, each row is a block that tints blue with a blue
            left edge on hover. No negative margins: rows stay inside the card (no sideways scroll). */}
        <div className={cn(
          "max-h-60 flex-1 overflow-y-auto overflow-x-hidden text-[13px] text-slate-800 dark:text-foreground",
          "[&>div]:space-y-0.5 [&>div>*]:rounded-md [&>div>*]:px-2 [&>div>*]:py-1.5 [&>div>*]:transition-colors",
          "[&>div>button]:w-full [&>div>button]:cursor-pointer",
          "[&>div>*:hover]:bg-primary/[0.07] [&>div>*:hover]:shadow-[inset_3px_0_0_hsl(var(--primary))]",
          "[&>div>button:focus-visible]:outline-none [&>div>button:focus-visible]:ring-2 [&>div>button:focus-visible]:ring-primary/40",
          "[&>div.grid>*]:rounded-none [&>div.grid>*]:px-1 [&>div.grid>*:hover]:bg-transparent [&>div.grid>*:hover]:shadow-none")}>
          {isLoading ? (
            <div className="flex items-center justify-center py-6 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          ) : isEmpty ? (
            <p className="m-1.5 rounded-md bg-slate-50 py-4 text-center text-xs text-slate-500 dark:bg-muted/30 dark:text-muted-foreground">{emptyLabel}</p>
          ) : (
            children
          )}
        </div>
        {onViewAll && !isEmpty && !isLoading && (
          <button type="button" onClick={onViewAll}
            className="mx-1 mt-1.5 flex shrink-0 items-center gap-0.5 self-start rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10">
            {viewAllLabel} <ChevronRight className="h-3.5 w-3.5" />
          </button>
        )}
      </CardContent>
    </Card>
  );
}

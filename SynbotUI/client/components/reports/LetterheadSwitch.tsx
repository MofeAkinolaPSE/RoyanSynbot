import { Printer } from "lucide-react";
import { cn } from "@/lib/utils";
import { useIdentity } from "@/lib/identity";

/**
 * Manual letterhead picker for the print workflow.
 *
 * Every printed document (invoice, receipt, claims form, lab / scan / follow-up result) defaults to the letterhead of
 * the company that owns it, but the front desk sometimes needs to print the SAME document on a different brand's
 * paper. This sits beside the Print button and only changes which letterhead is drawn — never the data, the books, or
 * which company the document actually belongs to. It is hidden in the printout itself (`print:hidden`).
 */
/** A company code (or its books code). Its letterhead comes from the companies list (Settings › Hospital identity). */
export type Brand = string;

export function normaliseBrand(v: unknown): Brand {
  return String(v ?? "").trim().toUpperCase();
}

export function LetterheadSwitch({ value, onChange, className }: {
  value: Brand;
  onChange: (b: Brand) => void;
  className?: string;
}) {
  // the companies with a letterhead of their own; a company printing on another's paper shows that one chosen
  const { letterheads, letterheadOf } = useIdentity();
  const chosen = letterheadOf(value).code;
  if (letterheads.length < 2) return null;
  const LETTERHEADS = letterheads.map((c) => ({ value: c.code, label: c.short_name }));
  // The same height and weight as the buttons beside it (Print, Email, View images), so the toolbar reads as one
  // row (walkthrough, 10 Dec 2026: the small pill looked out of place next to them).
  return (
    <span className={cn("print:hidden inline-flex items-center gap-2", className)}>
      <span className="flex items-center gap-1 text-sm font-medium text-muted-foreground">
        <Printer className="h-4 w-4" /> Letterhead
      </span>
      <span role="radiogroup" aria-label="Letterhead" className="inline-flex h-9 items-stretch rounded-md border bg-background p-0.5">
        {LETTERHEADS.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={chosen === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "min-w-[84px] rounded-[5px] px-3 text-sm font-medium transition-colors",
              chosen === o.value ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </span>
    </span>
  );
}

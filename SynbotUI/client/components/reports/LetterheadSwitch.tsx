import { Printer } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Manual letterhead picker for the print workflow.
 *
 * Every printed document (invoice, receipt, claims form, lab / scan / follow-up result) defaults to the letterhead of
 * the company that owns it, but the front desk sometimes needs to print the SAME document on a different brand's
 * paper. This sits beside the Print button and only changes which letterhead is drawn — never the data, the books, or
 * which company the document actually belongs to. It is hidden in the printout itself (`print:hidden`).
 */
export type Brand = "ROYAN" | "SCANCARE";

export const LETTERHEADS: { value: Brand; label: string }[] = [
  { value: "ROYAN", label: "Royan" },
  { value: "SCANCARE", label: "Scancare" },
];

export function normaliseBrand(v: unknown): Brand {
  const c = String(v ?? "").trim().toUpperCase();
  return c === "SCANCARE" || c === "SCN" ? "SCANCARE" : "ROYAN";
}

export function LetterheadSwitch({ value, onChange, className }: {
  value: Brand;
  onChange: (b: Brand) => void;
  className?: string;
}) {
  return (
    <span className={cn("print:hidden inline-flex items-center gap-1.5 text-xs text-muted-foreground", className)}>
      <Printer className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Letterhead</span>
      <span className="inline-flex rounded-full border p-0.5">
        {LETTERHEADS.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            className={cn(
              "rounded-full px-2.5 py-0.5 transition-colors",
              value === o.value ? "bg-primary text-primary-foreground" : "hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </span>
    </span>
  );
}

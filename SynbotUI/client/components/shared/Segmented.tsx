import type { ElementType, ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Pick one of a few, where the choice made is unmistakable: a filled button with a tick, the rest outlined
 * (client, 14 Dec 2026: "Who pays should have a colour when it is selected"). Modelled on the Stock page's departments.
 */
export function Segmented<T extends string>({ value, onChange, options, label, size = "md", className }: {
  value: T; onChange: (v: NoInfer<T>) => void; label?: string; size?: "sm" | "md" | "lg"; className?: string;
  options: readonly { value: NoInfer<T>; label: ReactNode; icon?: ElementType; count?: number }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex flex-wrap gap-1.5", className)}>
      {options.map((o) => {
        const on = o.value === value;
        const Icon = on ? Check : o.icon;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
            className={cn("inline-flex items-center gap-1.5 rounded-md border font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              size === "sm" ? "px-2.5 py-1 text-xs" : size === "lg" ? "gap-2 px-5 py-2.5 text-base" : "px-3 py-1.5 text-sm",
              on ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card text-foreground hover:bg-muted")}>
            {Icon && <Icon className={size === "lg" ? "h-5 w-5" : "h-3.5 w-3.5"} />}{o.label}{!!o.count && <span className="tabular-nums opacity-80">({o.count})</span>}
          </button>
        );
      })}
    </div>
  );
}

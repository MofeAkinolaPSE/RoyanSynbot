import { cn } from "@/lib/utils";

/** The usual amounts for the form of the drug picked (5ml, 2 drops...): one tap, then changed if needed. */
export function DoseChips({ doses, value, onPick }: { doses: string[]; value: string; onPick: (v: string) => void }) {
  if (!doses.length) return null;
  return (
    <div className="flex flex-wrap gap-1 pt-1" role="group" aria-label="Usual doses">
      {doses.map((d) => (
        <button key={d} type="button" aria-pressed={value === d} onClick={() => onPick(d)}
          className={cn("rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
            value === d ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>{d}</button>
      ))}
    </div>
  );
}

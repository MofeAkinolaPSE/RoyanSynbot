import { HeartPulse } from "lucide-react";
import { cn } from "@/lib/utils";
import { vitalsAreOld, vitalsParts, vitalsWhen, type Vitals } from "@/lib/vitals";

/** The latest vitals on one line, seen before anything else (doctors, 21 Dec 2026). Pressing it opens the rest. */
export function VitalsStrip({ vitals, onOpen, className }: { vitals?: Vitals | null; onOpen?: () => void; className?: string }) {
  const parts = vitalsParts(vitals);
  const old = vitalsAreOld(vitals);
  const body = (
    <>
      <span className="flex items-center gap-1 text-xs font-semibold"><HeartPulse className="h-3.5 w-3.5 text-rose-600" /> Vitals</span>
      {parts.length === 0 ? <span className="text-xs text-muted-foreground">None taken yet</span> : (
        <>
          {parts.map((p) => <span key={p.label} className="whitespace-nowrap text-sm"><span className="text-xs text-muted-foreground">{p.label}</span> <b className="tabular-nums">{p.value}</b></span>)}
          <span className={cn("text-xs", old ? "font-medium text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
            {old ? `Taken ${vitalsWhen(vitals)}, not today` : `Taken ${vitalsWhen(vitals)}`}{vitals?.recorded_by_name ? ` · ${vitals.recorded_by_name}` : ""}
          </span>
        </>
      )}
    </>
  );
  const box = cn("flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-left", className);
  return onOpen
    ? <button type="button" title="Open all vitals" data-tour-id="vitals-strip" className={cn(box, "hover:bg-rose-500/10")} onClick={onOpen}>{body}</button>
    : <div data-tour-id="vitals-strip" className={box}>{body}</div>;
}

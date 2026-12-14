import { useState } from "react";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";
import { Badge } from "@/components/ui/badge";
import { TrendingUp, TrendingDown, Minus } from "lucide-react";
import { cn } from "@/lib/utils";

const ACCENT = "#14AAF5";

interface DispensingEvent {
  dispensed_at?: string | null;
  quantity_dispensed?: number | null;
}

interface Demand {
  current_window_qty: number;
  prior_window_qty: number;
  direction: "rising" | "falling" | "stable";
  confidence: "estimated" | "no_recent_demand";
}

const RANGES: { value: number; label: string; bucket: "day" | "week" }[] = [
  { value: 30,  label: "30 days", bucket: "day" },
  { value: 90,  label: "90 days", bucket: "day" },
  { value: 365, label: "1 year",  bucket: "week" },
];

// Bucket events over `days`, by calendar day (short ranges) or by week (a year,
// so ~52 points instead of 365). Empty buckets are kept so gaps read as zero use.
function bucketEvents(events: DispensingEvent[], days: number, bucket: "day" | "week") {
  const buckets = new Map<string, number>();
  const now = new Date();
  const step = bucket === "week" ? 7 : 1;
  for (let i = days - 1; i >= 0; i -= step) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    buckets.set(d.toISOString().slice(0, 10), 0);
  }
  const keys = Array.from(buckets.keys()); // ascending
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - days);
  for (const e of events) {
    if (!e.dispensed_at) continue;
    const when = new Date(e.dispensed_at);
    if (when < cutoff) continue;
    const day = e.dispensed_at.slice(0, 10);
    // snap to the bucket at or before this day
    let key = keys[0];
    for (const k of keys) { if (k <= day) key = k; else break; }
    buckets.set(key, (buckets.get(key) ?? 0) + Number(e.quantity_dispensed ?? 0));
  }
  return Array.from(buckets.entries()).map(([date, qty]) => ({ date: date.slice(5), qty }));
}

export function DispensingTrendChart({ events, demand }: { events: DispensingEvent[]; demand: Demand }) {
  const [range, setRange] = useState(90);
  const cfg = RANGES.find(r => r.value === range) ?? RANGES[1];
  const data = bucketEvents(events, cfg.value, cfg.bucket);
  const windowQty = data.reduce((s, d) => s + d.qty, 0);
  const hasSignal = demand.confidence === "estimated" || windowQty > 0;

  const DirIcon = demand.direction === "rising" ? TrendingUp : demand.direction === "falling" ? TrendingDown : Minus;
  const dirColor = demand.direction === "rising" ? "text-blue-700 dark:text-blue-400" : demand.direction === "falling" ? "text-orange-700 dark:text-orange-400" : "text-muted-foreground";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">
          Dispensing activity — {cfg.label}{cfg.bucket === "week" ? " (weekly)" : ""}
        </p>
        <div className="flex gap-1">
          {RANGES.map(r => (
            <button key={r.value} onClick={() => setRange(r.value)}
              className={cn("rounded-full border px-2.5 py-0.5 text-xs transition-colors",
                range === r.value ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{windowQty.toLocaleString()} units dispensed in this window</span>
        {demand.confidence === "estimated" ? (
          <Badge variant="outline" className={cn("gap-1 text-xs", dirColor)}>
            <DirIcon className="h-3 w-3" />
            {demand.current_window_qty} recent vs {demand.prior_window_qty} prior ({demand.direction})
          </Badge>
        ) : (
          <Badge variant="outline" className="text-xs text-muted-foreground">Insufficient usage history</Badge>
        )}
      </div>

      {hasSignal ? (
        <div className="h-[320px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" opacity={0.5} />
              <XAxis dataKey="date" fontSize={10} tickLine={false} axisLine={false} stroke="hsl(var(--muted-foreground))"
                interval="preserveStartEnd" minTickGap={24} />
              <YAxis fontSize={10} tickLine={false} axisLine={false} width={28} stroke="hsl(var(--muted-foreground))" allowDecimals={false} />
              <Tooltip
                contentStyle={{ fontSize: "12px", borderRadius: "8px" }}
                formatter={(v: number) => [`${v} units`, "Dispensed"]}
                labelFormatter={(l) => (cfg.bucket === "week" ? `Week of ${l}` : l)}
              />
              <Line
                type="monotone" dataKey="qty" stroke={ACCENT} strokeWidth={2}
                dot={false} activeDot={{ r: 4, fill: ACCENT }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="flex h-[200px] items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
          No dispensing in the last {cfg.label}.
        </div>
      )}
    </div>
  );
}

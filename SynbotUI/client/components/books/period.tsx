import { Button } from "@/components/ui/button";
import { DateBox } from "@/components/books/kit";
import { Dict, today } from "@/lib/books-api";

/** One period picker and one set of chart helpers for every Control Tower chart (14 Dec 2026), so each chart is
 *  filtered the same way: this month, the last 3 or 12 months, any year the books have (Sage's included), any dates. */

export type Period = { from: string; to: string; key: string; back?: Period };

export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const at = (s: string) => new Date(s.slice(0, 10) + "T00:00:00");
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function presets(): (Period & { label: string })[] {
  const t = new Date();
  return [
    { key: "month", label: "This month", from: ymd(new Date(t.getFullYear(), t.getMonth(), 1)), to: today() },
    { key: "3m", label: "Last 3 months", from: ymd(new Date(t.getFullYear(), t.getMonth() - 2, 1)), to: today() },
    { key: "12m", label: "Last 12 months", from: ymd(new Date(t.getFullYear(), t.getMonth() - 11, 1)), to: today() },
  ];
}
export const thisMonth = (): Period => { const { label: _l, ...p } = presets()[0]; return p; };

export function yearPeriod(y: number): Period {
  const end = `${y}-12-31`;
  return { key: String(y), from: `${y}-01-01`, to: end > today() ? today() : end };
}

/** One month, remembering the period it was opened from so there is a way back. */
export function monthPeriod(p: string, back: Period): Period {
  const d = at(p), end = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  return { key: "drill", from: ymd(new Date(d.getFullYear(), d.getMonth(), 1)), to: end > today() ? today() : end, back };
}

export function PeriodPicker({ value, onChange, years = [], children }: { value: Period; onChange: (p: Period) => void; years?: number[]; children?: React.ReactNode }) {
  const isYear = years.some((y) => String(y) === value.key);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {value.back && <Button size="sm" variant="secondary" className="h-8" onClick={() => onChange(value.back!)}>← Back</Button>}
      {presets().map(({ label, ...p }) => (
        <Button key={p.key} size="sm" variant={value.key === p.key ? "default" : "outline"} className="h-8" onClick={() => onChange(p)}>{label}</Button>
      ))}
      {years.length > 0 && (
        <select aria-label="Choose a year" value={isYear ? value.key : ""} onChange={(e) => e.target.value && onChange(yearPeriod(Number(e.target.value)))}
                className={`h-8 rounded-md border px-2 text-sm ${isYear ? "border-primary bg-primary text-primary-foreground" : "bg-background"}`}>
          <option value="">Whole year…</option>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      )}
      <span className="flex max-w-full items-center gap-1 text-xs [&>input]:min-w-0 [&>input]:shrink max-sm:[&>input]:px-1.5 text-muted-foreground">
        <DateBox value={value.from} onDate={(d) => d && onChange({ from: d, to: d > value.to ? d : value.to, key: "custom" })} />
        <span className="shrink-0">to</span>
        <DateBox value={value.to} onDate={(d) => d && onChange({ from: d < value.from ? d : value.from, to: d, key: "custom" })} />
      </span>
      {children}
    </div>
  );
}

export const periodLabel = (p: string, grain: string) => {
  const d = at(p);
  return grain === "month" ? `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}` : `${d.getDate()} ${MONTHS[d.getMonth()]}`;
};

/** Every day (or month) of the period in order, quiet ones included, so the chart's spacing is real time. */
export function everyPeriod(from: string, to: string, grain: string): string[] {
  const out: string[] = [];
  const end = at(to);
  const d = at(from);
  if (grain === "month") d.setDate(1);
  while (d <= end && out.length < 1000) {
    out.push(ymd(d));
    if (grain === "month") d.setMonth(d.getMonth() + 1); else d.setDate(d.getDate() + 1);
  }
  return out;
}
export const byPeriod = (rows: Dict[]) => new Map(rows.map((r) => [String(r.period).slice(0, 10), r]));

/** ₦ for an axis or a tight space: as many decimals as it takes to tell neighbouring figures apart. */
export const short = (v: number, step?: number) => {
  const a = Math.abs(v), s = v < 0 ? "-" : "";
  const [div, unit] = a >= 1e9 ? [1e9, "bn"] : a >= 1e6 ? [1e6, "m"] : a >= 1e3 ? [1e3, "k"] : [1, ""];
  const dp = step ? Math.min(3, Math.max(0, Math.ceil(-Math.log10(step / div) - 1e-9))) : 1;
  return `${s}₦${String(Number((a / div).toFixed(dp)))}${unit}`;
};

/** Round axis steps. `fit` lets the axis start near the figures instead of at zero, for a balance that moves little. */
export function niceAxis(values: number[], fit = false): { ticks: number[]; step: number; fromZero: boolean } {
  let lo = Math.min(...values), hi = Math.max(...values);
  const fromZero = !fit || lo <= 0 || hi - lo > hi * 0.5;
  if (fromZero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (hi === lo) { const pad = Math.abs(hi) * 0.01 || 1; lo -= fromZero ? 0 : pad; hi += pad; }
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw) ?? raw;
  const ticks: number[] = [];
  for (let i = Math.floor(lo / step); i <= Math.ceil(hi / step); i++) ticks.push(i * step);
  return { ticks, step, fromZero };
}

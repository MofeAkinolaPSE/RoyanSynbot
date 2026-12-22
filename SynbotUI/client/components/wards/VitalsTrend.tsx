import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

/**
 * The stay's vitals as small charts, one measure each on its own scale, oldest on the left (urology head, 22 Dec 2026:
 * "a chart showing all the temperatures that the nurses have entered"). The table under it keeps every number.
 */
const num = (v: any) => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const DARK = "#1D4ED8";
const LIGHT = "#7AA2E3";

type Measure = { key: string; label: string; unit: string; lines: { k: string; name: string }[]; floor: number; ceil: number; mark?: { y: number; label: string } };
const MEASURES: Measure[] = [
  { key: "temperature", label: "Temperature", unit: "°C", lines: [{ k: "temperature", name: "Temperature" }], floor: 36, ceil: 38, mark: { y: 37.5, label: "37.5" } },
  { key: "pulse", label: "Pulse", unit: "/min", lines: [{ k: "pulse", name: "Pulse" }], floor: 60, ceil: 100 },
  { key: "bp", label: "Blood pressure", unit: "mmHg", lines: [{ k: "bp_systolic", name: "Systolic" }, { k: "bp_diastolic", name: "Diastolic" }], floor: 60, ceil: 140 },
  { key: "spo2", label: "SpO₂", unit: "%", lines: [{ k: "spo2", name: "SpO₂" }], floor: 90, ceil: 100 },
];

export function VitalsTrend({ vitals }: { vitals: any[] }) {
  const data = [...(vitals ?? [])]
    .filter((v) => v?.recorded_at)
    .sort((a, b) => String(a.recorded_at).localeCompare(String(b.recorded_at)))
    .map((v) => ({
      t: new Date(v.recorded_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
      temperature: num(v.temperature), pulse: num(v.pulse), bp_systolic: num(v.bp_systolic), bp_diastolic: num(v.bp_diastolic), spo2: num(v.spo2),
    }));
  if (data.length < 2) return null;
  const shown = MEASURES.filter((m) => data.filter((d: any) => m.lines.some((l) => d[l.k] != null)).length >= 2);
  if (!shown.length) return null;
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-tour-id="vitals-trend">
      {shown.map((m) => {
        const last = [...data].reverse().find((d: any) => m.lines.some((l) => d[l.k] != null)) as any;
        const latest = m.lines.map((l) => last?.[l.k]).filter((v) => v != null).join("/");
        return (
          <figure key={m.key} className="rounded-md border bg-card p-2">
            <figcaption className="flex items-baseline justify-between gap-2 text-xs">
              <span className="font-semibold">{m.label}</span>
              <span className="tabular-nums text-foreground/80">latest <b className="text-foreground">{latest}</b> {m.unit}</span>
            </figcaption>
            <div className="h-24">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="t" hide />
                  <YAxis width={34} allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: "hsl(var(--foreground))" }}
                    domain={[(lo: number) => Math.floor(Math.min(lo, m.floor)), (hi: number) => Math.ceil(Math.max(hi, m.ceil))]} />
                  {m.mark && <ReferenceLine y={m.mark.y} stroke="#D97706" strokeDasharray="4 3" />}
                  <Tooltip
                    contentStyle={{ fontSize: 12, borderRadius: 6 }}
                    labelStyle={{ fontWeight: 600 }}
                    formatter={(v: any, name: any) => [`${v} ${m.unit}`, name]}
                  />
                  {m.lines.map((l, i) => (
                    <Line key={l.k} type="monotone" dataKey={l.k} name={l.name} stroke={i ? LIGHT : DARK} strokeWidth={2}
                      dot={{ r: 3, strokeWidth: 0, fill: i ? LIGHT : DARK }} activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
            {m.lines.length > 1 && (
              <div className="mt-0.5 flex gap-3 text-[11px] text-foreground/80">
                {m.lines.map((l, i) => (
                  <span key={l.k} className="inline-flex items-center gap-1"><span className="inline-block h-0.5 w-3 rounded" style={{ background: i ? LIGHT : DARK }} />{l.name}</span>
                ))}
              </div>
            )}
          </figure>
        );
      })}
    </div>
  );
}

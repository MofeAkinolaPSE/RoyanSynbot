/**
 * Revenue by department x payer (tracker 6.6, recording 150: "the department versus the different payers").
 * Each department's billed revenue split Private / HMO / Corporate / Staff (RHS) / Other, by the payer each charge was
 * billed to at the time (GET /dashboard/revenue-payers). Naira or each payer's share of the department. A department
 * opens its month-by-month split, its services and the HMOs and companies behind it.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Boxes, Info, Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { M, Swatch, useColors } from "@/components/executive/StockPayersPanel";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { brand } from "@/lib/identity";

type Dict = Record<string, any>;
// Chart groups: "Other" folds in Paid by Royan (Scancare referrals) and lines with no payer recorded; both are small.
const GROUPS = ["PRIVATE", "HMO", "CORPORATE", "STAFF", "OTHER"] as const;
const LABEL: Record<string, string> = { PRIVATE: "Private", HMO: "HMO", CORPORATE: "Corporate", STAFF: "Staff (RHS)", OTHER: "Other" };
const val = (r: Dict, g: string) => (g === "OTHER" ? Number(r.internal ?? 0) + Number(r.other ?? 0) : Number(r[g.toLowerCase()] ?? 0));
const NAIRA = (v: any) => `₦${Math.round(Number(v ?? 0)).toLocaleString()}`;
const pc = (v: any) => (v === null || v === undefined ? "—" : `${Number(v).toFixed(1)}%`);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const mon = (p: string) => new Date(`${p}-15`).toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
const long = (v?: string) => (v ? new Date(`${String(v).slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

const PRESETS: { key: string; label: string; range: () => [string, string] }[] = [
  { key: "month", label: "This month", range: () => { const t = new Date(); return [iso(new Date(t.getFullYear(), t.getMonth(), 1)), iso(t)]; } },
  { key: "3m", label: "3 months", range: () => { const t = new Date(); return [iso(new Date(t.getFullYear(), t.getMonth() - 2, 1)), iso(t)]; } },
  { key: "12m", label: "12 months", range: () => { const t = new Date(); return [iso(new Date(t.getFullYear(), t.getMonth() - 11, 1)), iso(t)]; } },
  { key: "year", label: "Last year", range: () => { const y = new Date().getFullYear() - 1; return [`${y}-01-01`, `${y}-12-31`]; } },
];

function rowsFor(list: Dict[], mode: "naira" | "share", key: string) {
  return list.map((r) => {
    const total = GROUPS.reduce((s, g) => s + val(r, g), 0);
    const o: Dict = { name: r[key], total, raw: r };
    for (const g of GROUPS) o[g] = mode === "share" ? (total ? (val(r, g) / total) * 100 : 0) : val(r, g);
    return o;
  });
}

function ChartTip({ active, payload, mode }: any) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-medium">{row.name} · {NAIRA(row.total)}</p>
      {GROUPS.filter((g) => val(row.raw, g) > 0).map((g) => (
        <p key={g} className="flex items-center gap-1.5"><Swatch g={g} />{LABEL[g]}: {NAIRA(val(row.raw, g))}
          <span className="text-muted-foreground">({pc(row.total ? (val(row.raw, g) / row.total) * 100 : 0)})</span></p>
      ))}
      {mode === "naira" && <p className="mt-1 text-muted-foreground">Click for services and payers</p>}
    </div>
  );
}

function DepartmentSheet({ dept, from, to, onClose }: { dept: string | null; from: string; to: string; onClose: () => void }) {
  const c = useColors() as Record<string, string>;
  const q = useQuery({ queryKey: ["executive", "revenue-payers", "detail", dept, from, to],
    queryFn: () => api.dashboard.revenuePayersDetail({ department: dept!, from, to }), enabled: !!dept });
  const d: Dict = q.data ?? {};
  const months = useMemo(() => rowsFor(d.months ?? [], "naira", "month").map((r) => ({ ...r, name: mon(r.name) })), [d.months]);
  const present = GROUPS.filter((g) => months.some((m) => m[g] > 0));
  return (
    <DetailSheet open={!!dept} onOpenChange={(o) => !o && onClose()} size="wide" icon={Boxes} title={dept ?? ""}
      description={`Revenue billed, ${long(from)} to ${long(to)}, by the payer each charge was billed to`}>
      {q.isLoading ? <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" /> : q.isError ? <p className="text-sm text-red-600">Could not load the department.</p> : (
        <div className="space-y-5">
          {months.length > 1 && (
            <div>
              <p className="mb-1 text-xs font-medium text-muted-foreground">Month by month</p>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={months} margin={{ left: 4, right: 8, top: 4, bottom: 0 }}>
                  <CartesianGrid vertical={false} strokeOpacity={0.15} />
                  <XAxis dataKey="name" fontSize={11} tickLine={false} />
                  <YAxis tickFormatter={(v) => M(v)} fontSize={11} width={56} tickLine={false} axisLine={false} />
                  <Tooltip content={<ChartTip mode="month" />} cursor={{ fillOpacity: 0.06 }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {present.map((g, i) => (
                    <Bar key={g} dataKey={g} name={LABEL[g]} stackId="m" fill={c[g]} stroke="hsl(var(--card))" strokeWidth={1}
                      radius={i === present.length - 1 ? [4, 4, 0, 0] : undefined} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">Services (top 40)</p>
            {dept === "Pharmacy" && (
              <p className="mb-2 text-xs text-muted-foreground">Hope recorded each pharmacy sale as one line, not per drug. For drugs by payer, see "Pharmacy stock: what came in and which payers it went to" on the overview.</p>
            )}
            <Table>
              <TableHeader><TableRow>
                <TableHead>Service</TableHead>
                {GROUPS.map((g) => <TableHead key={g} className="text-right"><span className="inline-flex items-center gap-1"><Swatch g={g} />{LABEL[g]}</span></TableHead>)}
                <TableHead className="text-right">Total</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {(d.services ?? []).map((s: Dict) => (
                  <TableRow key={s.service}>
                    <TableCell className="text-xs">{s.service}</TableCell>
                    {GROUPS.map((g) => <TableCell key={g} className="text-right text-xs tabular-nums">{val(s, g) ? M(val(s, g)) : "—"}</TableCell>)}
                    <TableCell className="text-right text-xs font-medium tabular-nums">{M(s.total)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">HMOs, companies and staff schemes billed</p>
            {(d.payers ?? []).length === 0 ? <p className="text-sm text-muted-foreground">Only private patients were billed in this department over the period.</p> : (
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Payer</TableHead><TableHead>Type</TableHead><TableHead className="text-right">Patients</TableHead>
                  <TableHead className="text-right">Lines</TableHead><TableHead className="text-right">Billed</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {d.payers.map((p: Dict) => (
                    <TableRow key={`${p.payer}-${p.group}`}>
                      <TableCell className="text-xs">{p.payer}</TableCell><TableCell className="text-xs">{p.group}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{Number(p.patients).toLocaleString()}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{Number(p.lines).toLocaleString()}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{NAIRA(p.amount)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </div>
      )}
    </DetailSheet>
  );
}

export function RevenuePayersPanel() {
  const c = useColors() as Record<string, string>;
  const [preset, setPreset] = useState("12m");
  const [custom, setCustom] = useState<[string, string]>(() => PRESETS[2].range());
  const [from, to] = preset === "custom" ? custom : PRESETS.find((p) => p.key === preset)!.range();
  const [mode, setMode] = useState<"naira" | "share">("naira");
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["executive", "revenue-payers", from, to], queryFn: () => api.dashboard.revenuePayers({ from, to }),
    enabled: !!from && !!to && from <= to });
  const d: Dict = q.data ?? {};
  const t: Dict = d.totals ?? {};
  const depts: Dict[] = d.departments ?? [];
  const data = useMemo(() => rowsFor(depts, mode, "department"), [depts, mode]);
  const present = GROUPS.filter((g) => depts.some((r) => val(r, g) > 0));
  const allPrivate = depts.filter((r) => r.total > 0 && !r.payer_share && (r.share ?? 0) >= 5).map((r) => r.department);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1 text-sm">
          {PRESETS.map((p) => (
            <button key={p.key} onClick={() => setPreset(p.key)}
              className={cn("rounded-md px-2.5 py-1", preset === p.key ? "bg-primary font-semibold text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>{p.label}</button>
          ))}
          <button onClick={() => { setCustom([from, to]); setPreset("custom"); }}
            className={cn("rounded-md px-2.5 py-1", preset === "custom" ? "bg-primary font-semibold text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>Dates…</button>
          {preset === "custom" && (
            <span className="flex items-center gap-1">
              <Input type="date" value={custom[0]} onChange={(e) => setCustom([e.target.value, custom[1]])} className="h-8 w-36" />
              <span className="text-muted-foreground">to</span>
              <Input type="date" value={custom[1]} onChange={(e) => setCustom([custom[0], e.target.value])} className="h-8 w-36" />
            </span>
          )}
        </div>
        <div className="flex rounded-md border p-0.5 text-sm">
          {(["naira", "share"] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)} className={cn("rounded px-3 py-1", mode === m ? "bg-primary font-semibold text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>
              {m === "naira" ? "₦ billed" : "Payer share"}</button>
          ))}
        </div>
      </div>

      {q.isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : q.isError ? <p className="text-sm text-red-600">{(q.error as any)?.message ?? "Could not load revenue by payer"}</p>
        : depts.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">Nothing was billed in this period.</p> : (
        <>
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
            <p><span className="text-xl font-bold tabular-nums">{M(t.total)}</span> <span className="text-xs text-muted-foreground">billed, {long(d.from)} to {long(d.to)}</span></p>
            {(d.groups ?? []).map((g: Dict) => (
              <p key={g.key} className="flex items-center gap-1.5 text-sm"><Swatch g={g.key === "internal" ? "OTHER" : g.key.toUpperCase()} />{g.label}
                <span className="font-medium tabular-nums">{M(g.total)}</span><span className="text-xs text-muted-foreground">{pc(g.share)}</span></p>
            ))}
          </div>

          <ResponsiveContainer width="100%" height={Math.max(200, data.length * 36 + 40)}>
            <BarChart data={data} layout="vertical" margin={{ left: 4, right: 16, top: 0, bottom: 0 }} barCategoryGap="22%">
              <CartesianGrid horizontal={false} strokeOpacity={0.15} />
              <XAxis type="number" domain={mode === "share" ? [0, 100] : undefined} tickFormatter={(v) => (mode === "share" ? `${v}%` : M(v))} fontSize={11} tickLine={false} />
              <YAxis type="category" dataKey="name" width={170} fontSize={12} tickLine={false} axisLine={false} />
              <Tooltip content={<ChartTip mode={mode} />} cursor={{ fillOpacity: 0.06 }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {present.map((g, i) => (
                <Bar key={g} dataKey={g} name={LABEL[g]} stackId="d" fill={c[g]} stroke="hsl(var(--card))" strokeWidth={1}
                  radius={i === present.length - 1 ? [0, 4, 4, 0] : undefined} className="cursor-pointer"
                  onClick={(row: any) => setOpen(row?.name ?? row?.payload?.name)} />
              ))}
            </BarChart>
          </ResponsiveContainer>

          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Department</TableHead>
                {present.map((g) => <TableHead key={g} className="text-right"><span className="inline-flex items-center gap-1"><Swatch g={g} />{LABEL[g]}</span></TableHead>)}
                <TableHead className="text-right">Total</TableHead><TableHead className="text-right">Of revenue</TableHead>
                <TableHead className="text-right" title={brand("HMO, corporate, staff and Royan-paid share of the department")}>Paid by payers</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {depts.map((r) => (
                  <TableRow key={r.department} className="cursor-pointer hover:bg-muted/40" onClick={() => setOpen(r.department)}>
                    <TableCell className="text-sm font-medium">{r.department}</TableCell>
                    {present.map((g) => <TableCell key={g} className="text-right text-sm tabular-nums">{val(r, g) ? (mode === "share" ? pc((val(r, g) / r.total) * 100) : M(val(r, g))) : "—"}</TableCell>)}
                    <TableCell className="text-right text-sm font-medium tabular-nums">{M(r.total)}</TableCell>
                    <TableCell className="text-right text-sm tabular-nums">{pc(r.share)}</TableCell>
                    <TableCell className="text-right text-sm tabular-nums">{pc(r.payer_share)}</TableCell>
                  </TableRow>
                ))}
                <TableRow className="font-medium">
                  <TableCell>All departments</TableCell>
                  {present.map((g) => <TableCell key={g} className="text-right text-sm tabular-nums">{mode === "share" ? pc(t.total ? (val(t, g) / t.total) * 100 : 0) : M(val(t, g))}</TableCell>)}
                  <TableCell className="text-right text-sm tabular-nums">{M(t.total)}</TableCell><TableCell className="text-right text-sm">100%</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{pc(t.payer_share)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>

          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{d.basis} {brand('"Other" is Scancare referrals paid by Royan')} and lines with no payer recorded.
              {allPrivate.length > 0 && ` ${allPrivate.join(", ")}: every line was priced on the private tariff in this period, so no HMO share shows there.`}</span>
          </p>
        </>
      )}
      <DepartmentSheet dept={open} from={from} to={to} onClose={() => setOpen(null)} />
    </div>
  );
}

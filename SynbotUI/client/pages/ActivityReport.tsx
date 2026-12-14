/**
 * Hospital activity (tracker 7.1; rec 151, staff meeting 1): numbers only, no names. A month (or any period) by payer:
 * attendance, patients by department, diagnoses (malaria, typhoid...), antenatal bookings and deliveries, surgeries by
 * procedure, immunisations by vaccine (BCG...). Any row opens its twelve-month trend; the page prints, downloads as CSV,
 * and the month can be written up as the monthly hospital report. Open to everyone who writes reports, front desk too.
 */
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, Baby, BedDouble, Download, FileDown, FileText, Loader2, Printer, Scissors, Stethoscope, Syringe, UserPlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { Swatch, useColors } from "@/components/executive/StockPayersPanel";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

type Dict = Record<string, any>;
const GROUPS = ["PRIVATE", "HMO", "CORPORATE", "STAFF", "OTHER"] as const;
const LABEL: Record<string, string> = { PRIVATE: "Private", HMO: "HMO", CORPORATE: "Corporate", STAFF: "Staff (RHS)", OTHER: "Not recorded" };
const WRITE_UP = ["finance", "management", "admin", "quality_assurance"];
const n0 = (v: any) => Number(v ?? 0).toLocaleString();
const lastMonth = () => { const d = new Date(); d.setDate(0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const mon = (p: string) => new Date(`${p}-15`).toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
const LONG_LIST = 12;

function TrendSheet({ pick, month, payer, onClose }: { pick: Dict | null; month?: string; payer?: string; onClose: () => void }) {
  const c = useColors() as Record<string, string>;
  const q = useQuery({ queryKey: ["activity-trend", pick?.section, pick?.key, month, payer],
    queryFn: () => api.hospitalReports.activityTrend({ section: pick!.section, key: pick!.key, month, payer }), enabled: !!pick });
  const d: Dict = q.data ?? {};
  const data = useMemo(() => (d.months ?? []).map((m: Dict) => ({ ...m, name: mon(m.month), ...Object.fromEntries(GROUPS.map((g) => [g, m[g.toLowerCase()]])) })), [d.months]);
  const present = GROUPS.filter((g) => data.some((m: Dict) => m[g] > 0));
  return (
    <DetailSheet open={!!pick} onOpenChange={(o) => !o && onClose()} size="wide" icon={Activity} title={pick?.label ?? ""}
      description={d.section_title ? `${d.section_title}, month by month${payer ? ` · ${LABEL[payer]} only` : ""}` : undefined}>
      {q.isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : q.isError ? <p className="text-sm text-red-600">{(q.error as any)?.message ?? "Could not load the trend"}</p> : (
        <div className="space-y-4">
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={data} margin={{ left: 0, right: 8, top: 4, bottom: 0 }}>
              <CartesianGrid vertical={false} strokeOpacity={0.15} />
              <XAxis dataKey="name" fontSize={11} tickLine={false} />
              <YAxis allowDecimals={false} fontSize={11} width={40} tickLine={false} axisLine={false} />
              <Tooltip formatter={(v: any, name: any) => [n0(v), name]} cursor={{ fillOpacity: 0.06 }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {present.map((g, i) => (
                <Bar key={g} dataKey={g} name={LABEL[g]} stackId="t" fill={c[g]} stroke="hsl(var(--card))" strokeWidth={1}
                  radius={i === present.length - 1 ? [4, 4, 0, 0] : undefined} />
              ))}
            </BarChart>
          </ResponsiveContainer>
          <Table>
            <TableHeader><TableRow>
              <TableHead>Month</TableHead>
              {GROUPS.map((g) => <TableHead key={g} className="text-right"><span className="inline-flex items-center gap-1"><Swatch g={g} />{LABEL[g]}</span></TableHead>)}
              <TableHead className="text-right">Total</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {(d.months ?? []).map((m: Dict) => (
                <TableRow key={m.month}>
                  <TableCell className="text-sm">{new Date(`${m.month}-15`).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</TableCell>
                  {GROUPS.map((g) => <TableCell key={g} className="text-right text-sm tabular-nums">{m[g.toLowerCase()] ? n0(m[g.toLowerCase()]) : "—"}</TableCell>)}
                  <TableCell className="text-right text-sm font-medium tabular-nums">{n0(m.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex justify-end print:hidden"><Button variant="outline" size="sm" className="gap-1.5" onClick={() => window.print()}><Printer className="h-3.5 w-3.5" />Print</Button></div>
        </div>
      )}
    </DetailSheet>
  );
}

function Section({ s, payer, onPick }: { s: Dict; payer?: string; onPick: (row: Dict) => void }) {
  const [all, setAll] = useState(false);
  const c = useColors() as Record<string, string>;
  const rows: Dict[] = s.rows ?? [];
  const shown = all ? rows : rows.slice(0, Math.max(LONG_LIST, s.headline ?? 0));
  const cols = payer ? [] : GROUPS.filter((g) => rows.some((r) => r[g.toLowerCase()] > 0));
  return (
    <Card className="break-inside-avoid">
      <CardContent className="space-y-2 pt-4">
        <div>
          <p className="text-sm font-semibold">{s.title}</p>
          {s.note && <p className="text-xs text-muted-foreground">{s.note}</p>}
        </div>
        {rows.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">None in this period.</p> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead />
              <TableHead className="text-right">Total</TableHead>
              {cols.map((g) => <TableHead key={g} className="text-right"><span className="inline-flex items-center gap-1"><Swatch g={g} />{LABEL[g]}</span></TableHead>)}
              {!payer && <TableHead className="w-[18%] print:hidden" />}
            </TableRow></TableHeader>
            <TableBody>
              {shown.map((r, i) => (
                <TableRow key={r.key} className={cn("cursor-pointer hover:bg-muted/40", i < (s.headline ?? 0) && i === (s.headline ?? 0) - 1 && rows.length > s.headline && "border-b-2")}
                  onClick={() => onPick({ section: s.key, key: r.key, label: r.label })}>
                  <TableCell className={cn("text-sm", i < (s.headline ?? 0) && "font-medium")}>{r.label}</TableCell>
                  <TableCell className="text-right text-sm font-medium tabular-nums">{n0(r.total)}</TableCell>
                  {cols.map((g) => <TableCell key={g} className="text-right text-sm tabular-nums">{r[g.toLowerCase()] ? n0(r[g.toLowerCase()]) : "—"}</TableCell>)}
                  {!payer && (
                    <TableCell className="print:hidden">
                      <div className="flex h-2 w-full gap-px overflow-hidden rounded-full bg-muted">
                        {cols.filter((g) => r[g.toLowerCase()] > 0).map((g) => {
                          const sum = cols.reduce((t, x) => t + Number(r[x.toLowerCase()] ?? 0), 0);
                          return <div key={g} style={{ width: `${(r[g.toLowerCase()] / sum) * 100}%`, background: c[g] }} title={`${LABEL[g]}: ${n0(r[g.toLowerCase()])}`} />;
                        })}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {rows.length > shown.length && <Button variant="link" size="sm" className="px-0 print:hidden" onClick={() => setAll(true)}>Show all {rows.length}</Button>}
        {all && rows.length > LONG_LIST && <Button variant="link" size="sm" className="px-0 print:hidden" onClick={() => setAll(false)}>Show fewer</Button>}
      </CardContent>
    </Card>
  );
}

function toCsv(d: Dict): string {
  const esc = (v: any) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [[`Hospital activity, ${d.label}${d.payer_label ? ` (${d.payer_label} only)` : ""}`], [],
    ["Section", "Item", "Total", ...GROUPS.map((g) => LABEL[g])]];
  for (const s of d.sections ?? []) for (const r of s.rows) lines.push([s.title, r.label, r.total, ...GROUPS.map((g) => r[g.toLowerCase()])]);
  return lines.map((l) => l.map(esc).join(",")).join("\n");
}

export default function ActivityReport() {
  const { roles } = useAuth();
  const [params, setParams] = useSearchParams();
  const range = params.get("from") && params.get("to");
  const month = range ? undefined : params.get("month") || lastMonth();
  const payer = params.get("payer") || undefined;
  // "month" may be a whole year (YYYY): the end-of-year report
  const isYear = month?.length === 4;
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: thisYear - 2016 }, (_, i) => String(thisYear - i));
  const nowMonth = `${thisYear}-${String(new Date().getMonth() + 1).padStart(2, "0")}`;
  const trendMonth = isYear ? (Number(month) === thisYear ? nowMonth : `${month}-12`) : month ?? params.get("to")?.slice(0, 7);
  const [busy, setBusy] = useState(false);
  const word = async () => {
    setBusy(true);
    try {
      await api.hospitalReports.activityDocx({ month, from: params.get("from") || undefined, to: params.get("to") || undefined, payer });
    } catch (e: any) { toast.error(e?.message || "Could not make the Word document"); } finally { setBusy(false); }
  };
  const set = (patch: Dict) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, String(v)); else n.delete(k); } return n; }, { replace: true });
  const [pick, setPick] = useState<Dict | null>(null);
  const q = useQuery({ queryKey: ["activity-report", month, params.get("from"), params.get("to"), payer],
    queryFn: () => api.hospitalReports.activity({ month, from: params.get("from") || undefined, to: params.get("to") || undefined, payer }) });
  const d: Dict = q.data ?? {};
  const h: Dict = d.headline ?? {};
  const canWrite = roles.some((r) => WRITE_UP.includes(r));

  const download = () => {
    const blob = new Blob([toCsv(d)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `activity-${month ?? `${params.get("from")}_${params.get("to")}`}${payer ? `-${payer.toLowerCase()}` : ""}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <PageHeader icon={Activity} title={`Hospital activity${d.label ? `: ${d.label}` : ""}`} subtitle="How many, by payer. Numbers only, no names."
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => window.print()} disabled={!q.data}><Printer className="h-3.5 w-3.5" />Print</Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={download} disabled={!q.data}><Download className="h-3.5 w-3.5" />CSV</Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={word} disabled={!q.data || busy}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5" />}Word</Button>
            {canWrite && month && (
              <Button asChild size="sm" className="gap-1.5"><Link to={isYear ? `/reports/new?type=annual&kind=year&id=${month}` : `/reports/new?type=monthly&kind=period&id=${month}`}>
                <FileText className="h-3.5 w-3.5" />{isYear ? "Write up the year" : "Write up the month"}</Link></Button>
            )}
          </div>
        } />

      <div className="flex flex-wrap items-center gap-3 print:hidden">
        <div className="flex items-center gap-1.5">
          <span className="text-sm text-muted-foreground">Month</span>
          <Input type="month" value={isYear ? "" : month ?? ""}
            onChange={(e) => set({ month: e.target.value, from: null, to: null })} className="h-8 w-40" />
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-sm text-muted-foreground">or the year</span>
          <select value={isYear ? month : ""} onChange={(e) => set({ month: e.target.value || lastMonth(), from: null, to: null })}
            className="h-8 rounded-md border bg-background px-2 text-sm">
            <option value="">—</option>
            {years.map((y) => <option key={y} value={y}>{y}{Number(y) === thisYear ? " (so far)" : ""}</option>)}
          </select>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-sm text-muted-foreground">or from</span>
          <Input type="date" value={params.get("from") ?? ""} onChange={(e) => set({ from: e.target.value, month: null })} className="h-8 w-36" />
          <span className="text-sm text-muted-foreground">to</span>
          <Input type="date" value={params.get("to") ?? ""} onChange={(e) => set({ to: e.target.value, month: null })} className="h-8 w-36" />
        </div>
        <div className="flex rounded-md border p-0.5 text-sm">
          {[undefined, ...GROUPS.filter((g) => g !== "OTHER")].map((g) => (
            <button key={g ?? "all"} onClick={() => set({ payer: g ?? null })}
              className={cn("rounded px-2.5 py-1", payer === g ? "bg-primary font-semibold text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>{g ? LABEL[g] : "All payers"}</button>
          ))}
        </div>
      </div>

      {q.isLoading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        : q.isError ? <p className="text-sm text-red-600">{(q.error as any)?.message ?? "Could not build the report"}</p> : (
        <>
          <KpiStrip items={[
            { label: "Visits", value: n0(h["attendance.visits"]), icon: Stethoscope, sub: `${n0(h["attendance.patients"])} patients` },
            { label: "New patients", value: n0(h["attendance.new"]), icon: UserPlus },
            { label: "Admissions", value: n0(h["attendance.admissions"]), icon: BedDouble },
            { label: "Malaria", value: n0(h["diagnoses.malaria"]), icon: Users, sub: "patients diagnosed" },
            { label: "Deliveries", value: n0(h["maternity.deliveries"]), icon: Baby },
            { label: "Surgeries", value: n0(h["surgeries._all"]), icon: Scissors, sub: "patients operated on" },
            { label: "Immunised", value: n0(h["immunisations._people"]), icon: Syringe, sub: "children and adults" },
          ]} />
          <p className="text-xs text-muted-foreground">{d.basis} Click any row for its twelve months.</p>
          <div className="grid gap-4 xl:grid-cols-2">
            {(d.sections ?? []).map((s: Dict) => <Section key={s.key} s={s} payer={payer} onPick={setPick} />)}
          </div>
        </>
      )}
      <TrendSheet pick={pick} month={trendMonth} payer={payer} onClose={() => setPick(null)} />
    </div>
  );
}

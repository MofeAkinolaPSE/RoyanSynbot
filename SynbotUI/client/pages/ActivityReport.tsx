/**
 * Hospital activity (tracker 7.1; rec 151, staff meeting 1): numbers only, no names. A month (or any period) by payer:
 * attendance, patients by department, diagnoses (malaria, typhoid...), antenatal bookings and deliveries, surgeries by
 * procedure, immunizations by vaccine (BCG...). Any row opens its twelve-month trend; the month can be written up as the
 * monthly hospital report. Open to everyone who writes reports, front desk and medical records too.
 *
 * Standard-report layout (client, 29 Dec 2026): the key figures and a chart first, then the month by month figures the
 * medical records office returns, then each part as a box that folds open. Every box prints on its own and downloads on
 * its own as CSV (Attendance alone, say), and every print is a laid-out document on the hospital's letterhead
 * (lib/print-document), never a picture of the screen.
 */
import { useMemo, useState, type ElementType } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  Activity, Baby, BedDouble, Building2, CalendarRange, ChevronDown, ChevronsDownUp, ChevronsUpDown, Download, FileDown, FileText,
  Loader2, MessageSquare, Printer, Scissors, Stethoscope, Syringe, UserPlus, Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { COLORS, Swatch, useColors } from "@/components/executive/StockPayersPanel";
import { useAuth } from "@/components/AuthProvider";
import { useIdentity } from "@/lib/identity";
import { downloadCsv, printDocument, type PrintBlock } from "@/lib/print-document";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

type Dict = Record<string, any>;
const GROUPS = ["PRIVATE", "HMO", "CORPORATE", "STAFF", "OTHER"] as const;
const LABEL: Record<string, string> = { PRIVATE: "Private", HMO: "HMO", CORPORATE: "Corporate", STAFF: "Staff (RHS)", OTHER: "Not recorded" };
const WRITE_UP = ["finance", "management", "admin", "quality_assurance"];
const ICON: Record<string, ElementType> = { attendance: Users, departments: Building2, diagnoses: Stethoscope, maternity: Baby, surgeries: Scissors, immunisations: Syringe };
const n0 = (v: any) => Number(v ?? 0).toLocaleString();
const lastMonth = () => { const d = new Date(); d.setDate(0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const mon = (p: string) => new Date(`${p}-15`).toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
const monLong = (p: string) => new Date(`${p}-15`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const LONG_LIST = 12;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

/** A section's table, for print and CSV: the row, its total, then each payer that has any. */
function sectionTable(s: Dict, payer?: string) {
  const rows: Dict[] = s.rows ?? [];
  const cols = payer ? [] : GROUPS.filter((g) => rows.some((r) => r[g.toLowerCase()] > 0));
  return { title: s.title as string, note: s.note as string | undefined, columns: ["", "Total", ...cols.map((g) => LABEL[g])],
           rows: rows.map((r) => [r.label, r.total, ...cols.map((g) => r[g.toLowerCase()] ?? 0)]) };
}

function TrendSheet({ pick, month, payer, period, onClose }: { pick: Dict | null; month?: string; payer?: string; period: string; onClose: () => void }) {
  const c = useColors() as Record<string, string>;
  const { letterheadOf } = useIdentity();
  const q = useQuery({ queryKey: ["activity-trend", pick?.section, pick?.key, month, payer],
    queryFn: () => api.hospitalReports.activityTrend({ section: pick!.section, key: pick!.key, month, payer }), enabled: !!pick });
  const d: Dict = q.data ?? {};
  const data = useMemo(() => (d.months ?? []).map((m: Dict) => ({ ...m, name: mon(m.month), ...Object.fromEntries(GROUPS.map((g) => [g, m[g.toLowerCase()]])) })), [d.months]);
  const present = GROUPS.filter((g) => data.some((m: Dict) => m[g] > 0));
  const table = () => ({ columns: ["Month", ...GROUPS.map((g) => LABEL[g]), "Total"],
    rows: (d.months ?? []).map((m: Dict) => [monLong(m.month), ...GROUPS.map((g) => m[g.toLowerCase()] ?? 0), m.total]) });
  const title = `${pick?.label ?? ""}, month by month`;
  const sub = `${d.section_title ?? ""} · the twelve months to ${month ? monLong(month) : "now"}${payer ? ` · ${LABEL[payer]} only` : ""}`;
  const print = () => printDocument({ title, subtitle: sub, kind: "Hospital activity", letterhead: letterheadOf(null), blocks: [
    { kind: "chart", labels: (d.months ?? []).map((m: Dict) => mon(m.month)), totals: (d.months ?? []).map((m: Dict) => m.total),
      series: GROUPS.map((g) => ({ name: LABEL[g], colour: COLORS.light[g], values: (d.months ?? []).map((m: Dict) => m[g.toLowerCase()] ?? 0) })) },
    { kind: "table", ...table() },
    { kind: "note", text: `From the Hospital activity report for ${period}. Numbers only, no names.` },
  ] });
  return (
    <DetailSheet open={!!pick} onOpenChange={(o) => !o && onClose()} size="wide" icon={Activity} title={pick?.label ?? ""}
      description={d.section_title ? `${d.section_title}, month by month${payer ? ` · ${LABEL[payer]} only` : ""}` : undefined}>
      {q.isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : q.isError ? <p className="text-sm text-red-600">{(q.error as any)?.message ?? "Could not load the trend"}</p> : (
        <div className="space-y-4">
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={print}><Printer className="h-3.5 w-3.5" />Print</Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => downloadCsv(`activity-${slug(pick?.label ?? "row")}-${month ?? ""}`, `${title} (${sub})`, [table()])}>
              <Download className="h-3.5 w-3.5" />CSV</Button>
          </div>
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
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Month</TableHead>
                {GROUPS.map((g) => <TableHead key={g} className="text-right"><span className="inline-flex items-center gap-1"><Swatch g={g} />{LABEL[g]}</span></TableHead>)}
                <TableHead className="text-right">Total</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {(d.months ?? []).map((m: Dict) => (
                  <TableRow key={m.month}>
                    <TableCell className="whitespace-nowrap text-sm">{monLong(m.month)}</TableCell>
                    {GROUPS.map((g) => <TableCell key={g} className="text-right text-sm tabular-nums">{m[g.toLowerCase()] ? n0(m[g.toLowerCase()]) : "—"}</TableCell>)}
                    <TableCell className="text-right text-sm font-medium tabular-nums">{n0(m.total)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </DetailSheet>
  );
}

/** A box that folds open: its name, its first figures, Print and CSV of that part alone. */
function Fold({ tourId, icon: Icon, title, summary, count, open, onToggle, onPrint, onCsv, children }: {
  tourId?: string; icon: ElementType; title: string; summary?: React.ReactNode; count?: number; open: boolean; onToggle: () => void;
  onPrint?: () => void; onCsv?: () => void; children: React.ReactNode;
}) {
  return (
    <Card className={cn("overflow-hidden transition-shadow", open ? "shadow-md ring-1 ring-primary/20" : "shadow-sm hover:shadow-md")} data-tour-id={tourId}>
      <div className="flex items-center gap-3 px-4 py-3">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-3 text-left">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-sm font-semibold">{title}{count != null && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{count}</span>}</span>
            {summary && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{summary}</span>}
          </span>
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
        </button>
        {onPrint && <Button variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs" onClick={onPrint} title={`Print ${title} alone`}><Printer className="h-3.5 w-3.5" />Print</Button>}
        {onCsv && <Button variant="ghost" size="sm" className="h-8 gap-1 px-2 text-xs" onClick={onCsv} title={`${title} alone, for a spreadsheet`}><Download className="h-3.5 w-3.5" />CSV</Button>}
      </div>
      {open && <CardContent className="border-t bg-muted/10 pt-3">{children}</CardContent>}
    </Card>
  );
}

function SectionTable({ s, payer, onPick }: { s: Dict; payer?: string; onPick: (row: Dict) => void }) {
  const [all, setAll] = useState(false);
  const c = useColors() as Record<string, string>;
  const rows: Dict[] = s.rows ?? [];
  const shown = all ? rows : rows.slice(0, Math.max(LONG_LIST, s.headline ?? 0));
  const cols = payer ? [] : GROUPS.filter((g) => rows.some((r) => r[g.toLowerCase()] > 0));
  if (!rows.length) return <p className="py-4 text-center text-sm text-muted-foreground">None in this period.</p>;
  return (
    <div className="space-y-1">
      {s.note && <p className="text-xs text-muted-foreground">{s.note}</p>}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader><TableRow>
            <TableHead />
            <TableHead className="text-right">Total</TableHead>
            {cols.map((g) => <TableHead key={g} className="text-right"><span className="inline-flex items-center gap-1"><Swatch g={g} />{LABEL[g]}</span></TableHead>)}
            {!payer && <TableHead className="w-[16%]" />}
          </TableRow></TableHeader>
          <TableBody>
            {shown.map((r, i) => (
              <TableRow key={r.key} className={cn("cursor-pointer hover:bg-muted/40", i === (s.headline ?? 0) - 1 && rows.length > s.headline && "border-b-2")}
                onClick={() => onPick({ section: s.key, key: r.key, label: r.label })} title="Open its twelve months">
                <TableCell className={cn("text-sm", i < (s.headline ?? 0) && "font-medium")}>{r.label}</TableCell>
                <TableCell className="text-right text-sm font-semibold tabular-nums">{n0(r.total)}</TableCell>
                {cols.map((g) => <TableCell key={g} className="text-right text-sm tabular-nums">{r[g.toLowerCase()] ? n0(r[g.toLowerCase()]) : "—"}</TableCell>)}
                {!payer && (
                  <TableCell>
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
      </div>
      {rows.length > shown.length && <Button variant="link" size="sm" className="px-0" onClick={() => setAll(true)}>Show all {rows.length}</Button>}
      {all && rows.length > LONG_LIST && <Button variant="link" size="sm" className="px-0" onClick={() => setAll(false)}>Show fewer</Button>}
    </div>
  );
}

export default function ActivityReport() {
  const { roles } = useAuth();
  const { letterheadOf } = useIdentity();
  const c = useColors() as Record<string, string>;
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
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (k: string) => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const sel = { month, from: params.get("from") || undefined, to: params.get("to") || undefined, payer };
  const q = useQuery({ queryKey: ["activity-report", month, params.get("from"), params.get("to"), payer], queryFn: () => api.hospitalReports.activity(sel) });
  const bm = useQuery({ queryKey: ["activity-by-month", month, params.get("from"), params.get("to"), payer], queryFn: () => api.hospitalReports.activityByMonth(sel) });
  const chartMonths = isYear ? Number((trendMonth ?? "").slice(5, 7)) || 12 : 12;
  const vq = useQuery({ queryKey: ["activity-trend", "attendance", "visits", trendMonth, payer, chartMonths],
    queryFn: () => api.hospitalReports.activityTrend({ section: "attendance", key: "visits", month: trendMonth, months: chartMonths, payer }) });
  const d: Dict = q.data ?? {};
  const h: Dict = d.headline ?? {};
  const canWrite = roles.some((r) => WRITE_UP.includes(r));
  const sections: Dict[] = d.sections ?? [];
  const period = d.label ?? "";
  const fileBase = `activity-${month ?? `${params.get("from")}_${params.get("to")}`}${payer ? `-${payer.toLowerCase()}` : ""}`;
  const subtitle = `${period}${d.payer_label ? ` · ${d.payer_label} patients only` : " · all payers"} · numbers only, no names`;
  const lh = letterheadOf(null);

  const kpis = [
    { label: "Visits", value: n0(h["attendance.visits"]), sub: `${n0(h["attendance.patients"])} patients seen`, icon: Stethoscope },
    { label: "New patients", value: n0(h["attendance.new"]), sub: "registered", icon: UserPlus },
    { label: "Consultations", value: n0(h["attendance.consult"]), icon: MessageSquare },
    { label: "Admissions", value: n0(h["attendance.admissions"]), icon: BedDouble },
    { label: "Deliveries", value: n0(h["maternity.deliveries"]), sub: `${n0(h["maternity.cs"])} by caesarean section`, icon: Baby },
    { label: "Antenatal bookings", value: n0(h["maternity.anc"]), icon: Baby },
    { label: "Surgeries", value: n0(h["surgeries._all"]), sub: "patients operated on", icon: Scissors },
    { label: "Immunized", value: n0(h["immunisations._people"]), sub: "children and adults", icon: Syringe },
  ];
  const totals: Record<string, number> = Object.fromEntries(sections.flatMap((s) => (s.rows ?? []).map((r: Dict) => [`${s.key}.${r.key}`, r.total])));
  const monthTable = () => {
    const b = bm.data;
    if (!b) return null;
    const whole = isYear || !!range;
    return { title: "Month by month: the key figures", columns: ["", ...b.months.map(mon), ...(whole ? ["Total"] : [])],
      rows: b.rows.map((r) => [r.label, ...b.months.map((m) => r.values[m] ?? 0), ...(whole ? [totals[`${r.section}.${r.key}`] ?? b.months.reduce((t, m) => t + (r.values[m] ?? 0), 0)] : [])]) };
  };
  const visits = vq.data?.months ?? [];
  const visitsChart: PrintBlock = { kind: "chart", title: "Visits, month by month, by payer", labels: visits.map((m: Dict) => mon(m.month)), totals: visits.map((m: Dict) => m.total),
    series: GROUPS.map((g) => ({ name: LABEL[g], colour: COLORS.light[g], values: visits.map((m: Dict) => m[g.toLowerCase()] ?? 0) })) };

  const printAll = () => {
    const mt = monthTable();
    printDocument({ title: `${isYear ? "Annual hospital activity report" : "Hospital activity report"} - ${period}`, subtitle, kind: "Activity report", letterhead: lh, landscape: true, blocks: [
      { kind: "heading", text: "At a glance" }, { kind: "kpis", items: kpis.map(({ label, value, sub }) => ({ label, value, sub })) },
      ...(visits.length ? [visitsChart] : []),
      ...(mt && (isYear || range) ? [{ kind: "heading", text: mt.title } as PrintBlock, { kind: "note", text: "The figures the medical records office returns each month." } as PrintBlock, { kind: "table", columns: mt.columns, rows: mt.rows } as PrintBlock] : []),
      ...sections.flatMap((s) => { const t = sectionTable(s, payer); return [{ kind: "heading", text: s.title } as PrintBlock, { kind: "table", note: t.note, columns: t.columns, rows: t.rows } as PrintBlock]; }),
      { kind: "note", text: d.basis ?? "" },
    ] });
  };
  const printSection = (s: Dict) => {
    const t = sectionTable(s, payer);
    printDocument({ title: `${s.title} - ${period}`, subtitle, kind: "Hospital activity", letterhead: lh, blocks: [{ kind: "table", note: t.note, columns: t.columns, rows: t.rows }, { kind: "note", text: d.basis ?? "" }] });
  };
  const printMonths = () => {
    const mt = monthTable();
    if (!mt) return;
    printDocument({ title: `Month by month - ${period}`, subtitle: `${subtitle} · the key figures the medical records office returns`, kind: "Hospital activity", letterhead: lh, landscape: true,
      blocks: [...(visits.length ? [visitsChart] : []), { kind: "table", columns: mt.columns, rows: mt.rows }] });
  };
  const csvAll = () => downloadCsv(fileBase, `Hospital activity, ${subtitle}`, [...(monthTable() ? [monthTable()!] : []), ...sections.map((s) => sectionTable(s, payer))]);
  const firstFew = (s: Dict) => (s.rows ?? []).slice(0, 3).filter((r: Dict) => r.total).map((r: Dict) => `${r.label}: ${n0(r.total)}`).join(" · ");
  const allKeys = ["months", ...sections.map((s) => s.key)];
  const allOpen = allKeys.every((k) => open.has(k));

  return (
    <div className="space-y-4 p-4 md:p-6">
      <PageHeader icon={Activity} title={`Hospital activity${period ? `: ${period}` : ""}`} subtitle="How many, by payer. Numbers only, no names. Open a box for its figures; each prints and downloads on its own."
        actions={
          <div className="flex flex-wrap gap-2 print:hidden" data-tour-id="activity-actions">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={printAll} disabled={!q.data} title="The whole report, laid out on the letterhead"><Printer className="h-3.5 w-3.5" />Print</Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={csvAll} disabled={!q.data}><Download className="h-3.5 w-3.5" />CSV</Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={word} disabled={!q.data || busy}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5" />}Word</Button>
            {canWrite && month && (
              <Button asChild size="sm" className="gap-1.5"><Link to={isYear ? `/reports/new?type=annual&kind=year&id=${month}` : `/reports/new?type=monthly&kind=period&id=${month}`}>
                <FileText className="h-3.5 w-3.5" />{isYear ? "Write up the year" : "Write up the month"}</Link></Button>
            )}
          </div>
        } />

      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-3 py-2 shadow-sm print:hidden" data-tour-id="activity-period">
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
          <KpiStrip items={kpis} />

          <Card className="shadow-sm" data-tour-id="activity-chart">
            <CardContent className="space-y-2 pt-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-semibold">Visits, month by month, by payer</p>
                <p className="text-xs text-muted-foreground">{isYear ? `January to ${trendMonth ? monLong(trendMonth) : ""}` : `The twelve months to ${trendMonth ? monLong(trendMonth) : ""}`}. Click any row below for its own twelve months.</p>
              </div>
              {vq.isLoading ? <div className="flex h-[240px] items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={visits.map((m: Dict) => ({ name: mon(m.month), ...Object.fromEntries(GROUPS.map((g) => [g, m[g.toLowerCase()]])) }))} margin={{ left: 0, right: 8, top: 4, bottom: 0 }}>
                    <CartesianGrid vertical={false} strokeOpacity={0.15} />
                    <XAxis dataKey="name" fontSize={11} tickLine={false} />
                    <YAxis allowDecimals={false} fontSize={11} width={44} tickLine={false} axisLine={false} />
                    <Tooltip formatter={(v: any, name: any) => [n0(v), name]} cursor={{ fillOpacity: 0.06 }} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    {GROUPS.filter((g) => visits.some((m: Dict) => m[g.toLowerCase()] > 0)).map((g, i, arr) => (
                      <Bar key={g} dataKey={g} name={LABEL[g]} stackId="t" fill={c[g]} stroke="hsl(var(--card))" strokeWidth={1} radius={i === arr.length - 1 ? [4, 4, 0, 0] : undefined} />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">{d.basis} Click any row for its twelve months.</p>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setOpen(allOpen ? new Set() : new Set(allKeys))}>
              {allOpen ? <ChevronsDownUp className="h-3.5 w-3.5" /> : <ChevronsUpDown className="h-3.5 w-3.5" />}{allOpen ? "Fold all" : "Open all"}</Button>
          </div>

          <div className="space-y-3">
            <div data-tour-id="activity-months">
            <Fold icon={CalendarRange} title="Month by month: the key figures" open={open.has("months")} onToggle={() => toggle("months")}
              summary={isYear || range ? "Visits, new patients, admissions, deliveries, caesarean sections, immunized... each month: the medical records returns" : `January to ${month ? monLong(month) : ""}: the year to date, each month`}
              onPrint={bm.data ? printMonths : undefined} onCsv={bm.data ? () => { const t = monthTable(); if (t) downloadCsv(`${fileBase}-month-by-month`, `Month by month, ${subtitle}`, [t]); } : undefined}>
              {bm.isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
                : bm.isError ? <p className="text-sm text-red-600">{(bm.error as any)?.message}</p> : (() => {
                  const t = monthTable();
                  if (!t) return null;
                  return (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader><TableRow>{t.columns.map((col, i) => <TableHead key={i} className={cn("whitespace-nowrap", i && "text-right")}>{col}</TableHead>)}</TableRow></TableHeader>
                        <TableBody>
                          {t.rows.map((r, n) => (
                            <TableRow key={n} className="cursor-pointer hover:bg-muted/40" title="Open its twelve months"
                              onClick={() => { const row = bm.data!.rows[n]; setPick({ section: row.section, key: row.key, label: row.label }); }}>
                              {r.map((v, i) => <TableCell key={i} className={cn("text-sm", i ? "text-right tabular-nums" : "whitespace-nowrap font-medium", i === r.length - 1 && (isYear || range) && "font-semibold")}>{i ? n0(v) : v}</TableCell>)}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  );
                })()}
            </Fold>
            </div>
            {sections.map((s) => (
              <Fold key={s.key} tourId={`activity-${s.key}`} icon={ICON[s.key] ?? Activity} title={s.title} count={(s.rows ?? []).length} summary={firstFew(s) || "None in this period"}
                open={open.has(s.key)} onToggle={() => toggle(s.key)} onPrint={() => printSection(s)}
                onCsv={() => downloadCsv(`${fileBase}-${s.key}`, `${s.title}, ${subtitle}`, [sectionTable(s, payer)])}>
                <SectionTable s={s} payer={payer} onPick={setPick} />
              </Fold>
            ))}
          </div>
        </>
      )}
      <TrendSheet pick={pick} month={trendMonth} payer={payer} period={period} onClose={() => setPick(null)} />
    </div>
  );
}

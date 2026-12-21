/**
 * Monitoring (8.3): department scorecards, and incidents, maintenance, complaints, staff compliance and infection
 * prevention over a period - read from the pages where each is recorded. q&S requirement.txt s2 and s5.
 */
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, AlertTriangle, Bug, Clock, Gauge, Loader2, MessageSquareWarning, Plus, UserCheck, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { useColors } from "@/components/executive/StockPayersPanel";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { RaiseCapaButton } from "@/pages/CAPA";
import { toast } from "sonner";

const d = (v?: string | null) => (v ? new Date(v.length <= 10 ? v + "T00:00:00" : v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const mon = (m: string) => new Date(m + "-01T00:00:00").toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
const pct = (v?: number | null) => (v == null ? "-" : `${v}%`);
const num = (v?: number | null) => (v == null ? "-" : String(v));
const iso = (x: Date) => x.toISOString().slice(0, 10);
const lagosToday = () => new Date(Date.now() + 3600_000);

const PRESETS: [string, string, () => [string, string]][] = [
  ["3m", "Last 3 months", () => { const t = lagosToday(); return [iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 2, 1))), iso(t)]; }],
  ["6m", "Last 6 months", () => { const t = lagosToday(); return [iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 5, 1))), iso(t)]; }],
  ["12m", "Last 12 months", () => { const t = lagosToday(); return [iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 11, 1))), iso(t)]; }],
  ["ytd", "This year", () => { const t = lagosToday(); return [`${t.getUTCFullYear()}-01-01`, iso(t)]; }],
];

const RAG_STYLE: Record<string, string> = {
  red: "bg-red-600", amber: "bg-amber-500", green: "bg-green-600",
};
const RAG_TEXT: Record<string, string> = { red: "Red", amber: "Amber", green: "Green" };

function Rag({ r, children }: { r?: string | null; children?: React.ReactNode }) {
  if (!r) return <span className="text-muted-foreground">{children ?? "-"}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className={cn("inline-block h-2.5 w-2.5 rounded-full", RAG_STYLE[r])} aria-label={RAG_TEXT[r]} title={RAG_TEXT[r]} />
      {children ?? RAG_TEXT[r]}
    </span>
  );
}

function MonthBars({ data, series, height = 200 }: { data: any[]; series: { key: string; label: string }[]; height?: number }) {
  const c = useColors();
  const fills = [c.PRIVATE, c.HMO, c.CORPORATE];
  const rows = data.map((r) => ({ ...r, label: mon(r.month) }));
  return (
    <div style={{ height }}>
      <ResponsiveContainer>
        <BarChart data={rows} margin={{ left: -16, right: 8, top: 4, bottom: 0 }} barGap={2}>
          <CartesianGrid vertical={false} strokeOpacity={0.15} />
          <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
          <Tooltip cursor={{ fillOpacity: 0.06 }} />
          {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
          {series.map((s, i) => <Bar key={s.key} dataKey={s.key} name={s.label} fill={fills[i]} radius={[4, 4, 0, 0]} maxBarSize={18} />)}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function Breakdown({ title, rows, empty = "None recorded" }: { title: string; rows: { label: string; n: number }[]; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
      <CardContent className="space-y-1.5">
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : rows.map((r) => (
          <div key={r.label} className="grid grid-cols-[1fr_auto] items-center gap-2 text-sm">
            <div className="min-w-0">
              <div className="truncate">{r.label}</div>
              <div className="mt-0.5 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full bg-primary/70" style={{ width: `${(100 * r.n) / max}%` }} /></div>
            </div>
            <span className="tabular-nums">{r.n}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function ChartCard({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
      <CardContent>{children}{note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}</CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

const FAULT_TYPES = ["Air conditioning", "Plumbing", "Electrical", "Medical equipment", "Building", "Furniture", "IT and phones", "Generator / power", "Other"];

function ReportFaultDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const ar = useQuery({ queryKey: ["qi-areas"], queryFn: () => api.qaInspections.areas(), enabled: open, staleTime: 600_000 });
  const blank = { equipment_name: "", equipment_type: "Air conditioning", location: "", maintenance_type: "corrective", description: "", due_date: "" };
  const [f, setF] = useState(blank);
  useEffect(() => { if (open) { const t = lagosToday(); t.setUTCDate(t.getUTCDate() + 2); setF({ ...blank, due_date: iso(t) }); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => api.facility.createMaintenance(f),
    onSuccess: () => { toast.success("Fault reported", { description: "It is on the maintenance list and counts as a pending issue until fixed." });
      for (const k of ["qa-monitoring", "qa-dashboard", "qa-issues"]) void qc.invalidateQueries({ queryKey: [k] }); onClose(); },
    onError: (e: any) => toast.error("Not reported", { description: e?.message }),
  });
  const set = (k: string) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Report a fault</DialogTitle>
          <DialogDescription>A broken AC, a leaking pipe, a faulty socket or piece of equipment. It goes on the maintenance list for the facilities team.</DialogDescription></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2"><label className="text-xs text-muted-foreground">What is faulty</label>
            <Input value={f.equipment_name} onChange={(e) => set("equipment_name")(e.target.value)} placeholder="e.g. Split AC in bay 2" /></div>
          <div className="space-y-1"><label className="text-xs text-muted-foreground">Kind of fault</label>
            <Select value={f.equipment_type} onValueChange={set("equipment_type")}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{FAULT_TYPES.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1"><label className="text-xs text-muted-foreground">Where</label>
            <Input list="mon-areas" value={f.location} onChange={(e) => set("location")(e.target.value)} placeholder="Ward or department" />
            <datalist id="mon-areas">{(ar.data?.areas ?? []).map((a: string) => <option key={a} value={a} />)}</datalist></div>
          <div className="space-y-1"><label className="text-xs text-muted-foreground">Urgency</label>
            <Select value={f.maintenance_type} onValueChange={set("maintenance_type")}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="corrective">Repair</SelectItem><SelectItem value="emergency">Emergency - a risk to patients or staff</SelectItem></SelectContent></Select></div>
          <div className="space-y-1"><label className="text-xs text-muted-foreground">Fix by</label>
            <Input type="date" value={f.due_date} onChange={(e) => set("due_date")(e.target.value)} /></div>
          <div className="space-y-1 sm:col-span-2"><label className="text-xs text-muted-foreground">Details</label>
            <Textarea rows={3} value={f.description} onChange={(e) => set("description")(e.target.value)} placeholder="What happens, since when, who noticed it" /></div>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!f.equipment_name.trim() || !f.location.trim() || !f.due_date || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Report fault</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const OBS_CATS: Record<string, string> = { punctuality: "Punctuality", dress_code: "Dress code", id_card: "ID card", conduct: "Conduct and attitude", hand_hygiene: "Hand hygiene", other: "Other" };
const OBS_ACTIONS: Record<string, string> = { none: "None", advised: "Advised on the spot", verbal_warning: "Verbal warning", written_warning: "Written warning", referred_hr: "Referred to HR" };

export function ObservationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const ar = useQuery({ queryKey: ["qi-areas"], queryFn: () => api.qaInspections.areas(), enabled: open, staleTime: 600_000 });
  const [staff, setStaff] = useState<any | null>(null);
  const [search, setSearch] = useState("");
  const [dq, setDq] = useState("");
  const [f, setF] = useState<Record<string, any>>({});
  useEffect(() => { if (open) { setStaff(null); setSearch(""); setF({ category: "dress_code", compliant: null, action_taken: "none", details: "", department: "", observed_on: iso(lagosToday()) }); } }, [open]);
  useEffect(() => { const t = setTimeout(() => setDq(search.trim()), 300); return () => clearTimeout(t); }, [search]);
  const found = useQuery({ queryKey: ["mon-staff", dq], queryFn: () => api.qaMonitoring.staff(dq), enabled: open && !staff && dq.length >= 2 });
  const save = useMutation({
    mutationFn: () => api.qaMonitoring.addObservation({ ...f, staff_id: staff?.id, staff_name: staff ? undefined : search.trim() || undefined, department: f.department || staff?.department }),
    onSuccess: () => { toast.success("Observation recorded"); for (const k of ["qa-monitoring", "mon-observations"]) void qc.invalidateQueries({ queryKey: [k] }); onClose(); },
    onError: (e: any) => toast.error("Not recorded", { description: e?.message }),
  });
  const set = (k: string) => (v: any) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Record an observation</DialogTitle>
          <DialogDescription>What you saw of a member of staff: dress code, ID card, conduct, hand hygiene, punctuality. Record good practice too, so the compliance rate means something.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1"><label className="text-xs text-muted-foreground">Staff member</label>
            {staff ? (
              <div className="flex items-center justify-between rounded-md border p-2 text-sm"><span>{staff.full_name} <span className="text-xs text-muted-foreground">{staff.designation ?? ""} · {staff.department ?? ""}</span></span>
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setStaff(null)}>Change</Button></div>
            ) : (
              <>
                <Input placeholder="Name or staff number" value={search} onChange={(e) => setSearch(e.target.value)} />
                {(found.data?.staff ?? []).map((s: any) => (
                  <button key={s.id} onClick={() => setStaff(s)} className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted">
                    {s.full_name} <span className="text-xs text-muted-foreground">{s.designation ?? ""} · {s.department ?? ""}</span></button>
                ))}
                {dq.length >= 2 && !found.isFetching && (found.data?.staff ?? []).length === 0 && <p className="text-xs text-muted-foreground">Not on the staff list - the name typed will be recorded.</p>}
              </>
            )}</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><label className="text-xs text-muted-foreground">Department</label>
              <Select value={f.department || staff?.department || undefined} onValueChange={set("department")}><SelectTrigger><SelectValue placeholder="Department" /></SelectTrigger>
                <SelectContent>{Array.from(new Set([...(ar.data?.departments ?? []), ...(staff?.department ? [staff.department] : [])])).map((x: string) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1"><label className="text-xs text-muted-foreground">Date</label>
              <Input type="date" value={f.observed_on ?? ""} onChange={(e) => set("observed_on")(e.target.value)} /></div>
            <div className="space-y-1 sm:col-span-2"><label className="text-xs text-muted-foreground">What was observed</label>
              <div className="flex flex-wrap gap-1">{Object.entries(OBS_CATS).map(([k, v]) => (
                <Button key={k} type="button" size="sm" variant={f.category === k ? "default" : "outline"} className="h-8" onClick={() => set("category")(k)}>{v}</Button>))}</div></div>
            <div className="space-y-1 sm:col-span-2"><label className="text-xs text-muted-foreground">Did it meet the standard?</label>
              <div className="flex gap-2">
                <Button type="button" className={cn("flex-1", f.compliant === true && "bg-green-700 hover:bg-green-800")} variant={f.compliant === true ? "default" : "outline"} onClick={() => set("compliant")(true)}>Yes</Button>
                <Button type="button" className={cn("flex-1", f.compliant === false && "bg-red-600 hover:bg-red-700")} variant={f.compliant === false ? "default" : "outline"} onClick={() => set("compliant")(false)}>No</Button>
              </div></div>
          </div>
          <div className="space-y-1"><label className="text-xs text-muted-foreground">{f.compliant === false ? "What was seen (required)" : "Note (optional)"}</label>
            <Textarea rows={2} value={f.details} onChange={(e) => set("details")(e.target.value)} /></div>
          {f.compliant === false && (
            <div className="space-y-1"><label className="text-xs text-muted-foreground">Action taken</label>
              <Select value={f.action_taken} onValueChange={set("action_taken")}><SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(OBS_ACTIONS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select>
              {["written_warning", "referred_hr"].includes(f.action_taken) && <p className="text-xs text-muted-foreground">HR is told.</p>}</div>
          )}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={f.compliant == null || (!staff && !search.trim() && !f.department) || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Record</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// One department
// ---------------------------------------------------------------------------

function DepartmentSheet({ dept, from, to, onClose }: { dept: any | null; from: string; to: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["mon-dept", dept?.department, from, to], enabled: !!dept,
                       queryFn: () => api.qaMonitoring.department(dept.department, from, to) });
  const x = q.data;
  const section = (title: string, rows: any[] | undefined, head: string[], cells: (r: any) => React.ReactNode[], link?: string) => (
    <div>
      <div className="mb-1 flex items-center justify-between"><h3 className="text-sm font-semibold">{title} ({rows?.length ?? 0})</h3>
        {link && <Link to={link} className="text-xs text-primary underline">Open the page</Link>}</div>
      {!rows?.length ? <p className="text-sm text-muted-foreground">None.</p> : (
        <Table><TableHeader><TableRow>{head.map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{rows.map((r, i) => <TableRow key={i}>{cells(r).map((c, j) => <TableCell key={j} className="text-sm">{c}</TableCell>)}</TableRow>)}</TableBody></Table>
      )}
    </div>
  );
  return (
    <DetailSheet size="wide" open={!!dept} onOpenChange={(o) => !o && onClose()} icon={Gauge} title={dept?.department ?? ""}
                 description={dept ? `${d(from)} to ${d(to)} · overall ${RAG_TEXT[dept.overall] ?? "no data"}${dept.reasons?.length ? ` - because of ${dept.reasons.join(", ")}` : ""}` : undefined}>
      {q.isLoading || !x ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-5">
          {section("Inspections", x.inspections, ["Date", "Checklist", "Where", "By", "Score", "Findings"],
            (r) => [d(r.inspected_on), r.checklist_name, r.area, r.inspector_name, pct(r.score), r.failed], "/quality/inspections?tab=history")}
          {section("Open inspection findings", x.findings, ["What", "Where", "With", "Due"],
            (r) => [<>{r.item_text}<div className="text-xs text-muted-foreground">{r.comment}</div></>, r.area, r.assigned_to ?? "-", <span className={cn(r.overdue && "font-medium text-red-700 dark:text-red-300")}>{d(r.due_on)}</span>], "/quality/inspections?tab=findings")}
          {section("Incidents", x.incidents, ["Date", "Category", "Severity", "Status", "What happened"],
            (r) => [d(r.incident_date), r.category_label, r.severity, r.status.replace("_", " "), r.description], "/hospital/quality")}
          {section("Complaints", x.complaints, ["Ref", "Received", "About", "Status", "Due"],
            (r) => [r.ref, d(r.received_on), <>{r.category_label}<div className="text-xs text-muted-foreground">{r.summary}</div></>, r.status, d(r.due_on)], "/quality/dashboard")}
          {section("Staff observations", x.observations, ["Date", "Staff", "Observed", "Met standard", "Action"],
            (r) => [d(r.observed_on), r.name ?? "-", <>{r.category_label}{r.details && <div className="text-xs text-muted-foreground">{r.details}</div>}</>, r.compliant ? "Yes" : "No", r.compliant ? "-" : r.action_label])}
          {section("Repairs waiting", x.faults, ["What", "Urgency", "Fix by"],
            (r) => [<>{r.equipment_name}{r.description && <div className="text-xs text-muted-foreground">{r.description}</div>}</>, r.maintenance_type === "emergency" ? "Emergency" : "Repair", <span className={cn(r.overdue && "font-medium text-red-700 dark:text-red-300")}>{d(r.due_date)}</span>], "/hospital/audits-maintenance")}
        </div>
      )}
    </DetailSheet>
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export default function Monitoring() {
  const { roles } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "scorecards";
  const [preset, setPreset] = useState("6m");
  const [range, setRange] = useState<[string, string]>(PRESETS[1][2]());
  const [dept, setDept] = useState<any | null>(null);
  const [faultOpen, setFaultOpen] = useState(false);
  const [obsOpen, setObsOpen] = useState(false);
  const q = useQuery({ queryKey: ["qa-monitoring", range[0], range[1]], queryFn: () => api.qaMonitoring.overview(range[0], range[1]) });
  const obsQ = useQuery({ queryKey: ["mon-observations", range[0], range[1]], enabled: tab === "staff",
                          queryFn: () => api.qaMonitoring.observations({ from: range[0], to: range[1] }) });
  const x = q.data;
  const setTab = (v: string) => { const p = new URLSearchParams(params); p.set("tab", v); setParams(p, { replace: true }); };
  const canObserve = (roles ?? []).some((r: string) => ["admin", "management", "quality_assurance", "ops", "nurse", "hr"].includes(r));
  const th = x?.scorecards?.thresholds;

  return (
    <div className="space-y-6 p-4 md:p-6">
      <PageHeader icon={Activity} title="Monitoring"
                  subtitle="How each department is doing, and incidents, maintenance, complaints, staff compliance and infection prevention over time"
                  actions={<>
                    <Select value={preset} onValueChange={(v) => { setPreset(v); const p = PRESETS.find((x) => x[0] === v); if (p) setRange(p[2]()); }}>
                      <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
                      <SelectContent>{PRESETS.map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}<SelectItem value="custom">Choose dates</SelectItem></SelectContent>
                    </Select>
                    {preset === "custom" && <>
                      <Input type="date" className="h-9 w-40" value={range[0]} onChange={(e) => setRange([e.target.value, range[1]])} />
                      <Input type="date" className="h-9 w-40" value={range[1]} onChange={(e) => setRange([range[0], e.target.value])} />
                    </>}
                    <Button variant="outline" onClick={() => setFaultOpen(true)}><Wrench className="mr-1 h-4 w-4" />Report a fault</Button>
                    {canObserve && <Button variant="outline" onClick={() => setObsOpen(true)}><UserCheck className="mr-1 h-4 w-4" />Record an observation</Button>}
                  </>} />

      {q.isLoading || !x ? <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /> : q.isError ? <p className="text-sm text-red-700">{(q.error as any)?.message}</p> : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="flex-wrap" data-tour-id="monitoring-tabs">
            <TabsTrigger value="scorecards">Department scorecards</TabsTrigger>
            <TabsTrigger value="incidents">Incidents</TabsTrigger>
            <TabsTrigger value="maintenance">Maintenance</TabsTrigger>
            <TabsTrigger value="complaints">Complaints</TabsTrigger>
            <TabsTrigger value="staff">Staff compliance</TabsTrigger>
            <TabsTrigger value="infection">Infection prevention</TabsTrigger>
          </TabsList>

          <TabsContent value="scorecards" className="mt-4 space-y-3">
            <p className="text-sm text-muted-foreground">
              {d(x.from)} to {d(x.to)}. Each measure is rated <Rag r="green" />, <Rag r="amber" /> or <Rag r="red" />; a department takes its worst rating.
              Open findings, overdue complaints and repairs are as of today. Click a department to see what is behind it.
            </p>
            {x.scorecards.departments.length === 0 ? (
              <Card className="border-dashed"><CardContent className="pt-4 text-sm text-muted-foreground">
                Nothing recorded yet. Scorecards fill in from inspections, incidents, complaints, staff observations, the rota and clock-ins, infection events
                and repairs - each counted against the department (or ward) it was recorded for.
              </CardContent></Card>
            ) : (
              <Card><CardContent className="pt-4">
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>Department</TableHead><TableHead>Overall</TableHead><TableHead>Inspection score</TableHead><TableHead>Findings overdue</TableHead>
                    <TableHead>Incidents (serious)</TableHead><TableHead>Complaints (overdue)</TableHead><TableHead>Staff compliance</TableHead>
                    <TableHead>Punctuality</TableHead><TableHead>Hospital infections</TableHead><TableHead>Repairs overdue</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {x.scorecards.departments.map((r: any) => (
                      <TableRow key={r.department} className="cursor-pointer" onClick={() => setDept(r)}>
                        <TableCell className="font-medium">{r.department}</TableCell>
                        <TableCell><Rag r={r.overall}>{r.overall ? RAG_TEXT[r.overall] : "No data"}</Rag></TableCell>
                        <TableCell><Rag r={r.rag.inspection_score}>{r.inspections ? `${pct(r.inspection_score)} (${r.inspections})` : "-"}</Rag></TableCell>
                        <TableCell><Rag r={r.rag.findings}>{r.findings_open != null ? `${r.findings_overdue} of ${r.findings_open}` : "-"}</Rag></TableCell>
                        <TableCell><Rag r={r.rag.incidents}>{r.incidents != null ? `${r.incidents} (${r.incidents_serious})` : "-"}</Rag></TableCell>
                        <TableCell><Rag r={r.rag.complaints}>{r.complaints != null ? `${r.complaints} (${r.complaints_overdue})` : "-"}</Rag></TableCell>
                        <TableCell><Rag r={r.rag.staff_compliance}>{r.observations ? `${pct(r.staff_compliance)} of ${r.observations}` : "-"}</Rag></TableCell>
                        <TableCell><Rag r={r.rag.punctuality}>{r.shifts ? `${pct(r.punctuality)} of ${r.shifts}` : "-"}</Rag></TableCell>
                        <TableCell><Rag r={r.rag.hai}>{num(r.hai)}</Rag></TableCell>
                        <TableCell><Rag r={r.rag.faults}>{r.faults_open != null ? `${r.faults_overdue} of ${r.faults_open}` : "-"}</Rag></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent></Card>
            )}
            {th && <p className="text-xs text-muted-foreground">
              Thresholds: inspection score green from {th.inspection_score[0]}%, amber from {th.inspection_score[1]}%; staff compliance green from {th.staff_compliance[0]}%, amber from {th.staff_compliance[1]}%;
              punctuality green from {th.punctuality[0]}%, amber from {th.punctuality[1]}%. Any overdue finding or complaint, any serious incident and any hospital-acquired infection is red;
              other incidents and complaints amber; overdue repairs amber.
            </p>}
          </TabsContent>

          <TabsContent value="incidents" className="mt-4 space-y-4">
            <KpiStrip items={[
              { label: "Reported", value: x.incidents.reported, icon: AlertTriangle, sub: `${x.incidents.serious} serious (major or sentinel)` },
              { label: "Open now", value: x.incidents.open_now, tone: x.incidents.open_serious ? "danger" : x.incidents.open_now ? "warning" : "success", sub: `${x.incidents.open_serious} serious` },
              { label: "Closed in the period", value: x.incidents.closed, sub: x.incidents.avg_days_to_close != null ? `${x.incidents.avg_days_to_close} days on average` : "-" },
              { label: "Medication errors that reached a patient", value: x.incidents.medication_reached_patient, tone: x.incidents.medication_reached_patient ? "danger" : "default" },
            ]} />
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2"><ChartCard title="Reported, month by month"><MonthBars data={x.incidents.months} series={[{ key: "reported", label: "Reported" }, { key: "serious", label: "Serious" }]} /></ChartCard></div>
              <Breakdown title="By severity" rows={x.incidents.by_severity} />
              <Breakdown title="By category" rows={x.incidents.by_category} />
              <Breakdown title="By ward or department" rows={x.incidents.by_department} />
            </div>
            <p className="text-sm"><Link className="text-primary underline" to="/hospital/quality">Report or investigate incidents on Quality &amp; Safety</Link></p>
          </TabsContent>

          <TabsContent value="maintenance" className="mt-4 space-y-4">
            <KpiStrip items={[
              { label: "Faults reported", value: x.maintenance.reported, icon: Wrench, sub: `${x.maintenance.fixed} fixed in the period` },
              { label: "Waiting for repair", value: x.maintenance.open_now, tone: x.maintenance.overdue_now ? "danger" : "default", sub: `${x.maintenance.overdue_now} past the fix-by date` },
              { label: "Average time to fix", value: x.maintenance.avg_days_to_fix != null ? `${x.maintenance.avg_days_to_fix} days` : "-" },
              { label: "Servicing done on time", value: pct(x.maintenance.servicing_on_time), sub: `${x.maintenance.servicing_done} of ${x.maintenance.servicing_due} due · ${x.maintenance.servicing_overdue_now} overdue now` },
            ]} />
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2"><ChartCard title="Faults reported and fixed"><MonthBars data={x.maintenance.months} series={[{ key: "reported", label: "Reported" }, { key: "fixed", label: "Fixed" }]} /></ChartCard></div>
              <Breakdown title="By kind of fault" rows={x.maintenance.by_type} />
              <Breakdown title="By location" rows={x.maintenance.by_location} />
              <Card className="lg:col-span-2"><CardHeader className="pb-2"><CardTitle className="text-sm">Repeat faults (the same thing, twice or more)</CardTitle></CardHeader>
                <CardContent>{x.maintenance.repeat_faults.length === 0 ? <p className="text-sm text-muted-foreground">None.</p> : (
                  <Table><TableHeader><TableRow><TableHead>What</TableHead><TableHead>Where</TableHead><TableHead className="text-right">Times</TableHead></TableRow></TableHeader>
                    <TableBody>{x.maintenance.repeat_faults.map((r: any) => <TableRow key={r.equipment + r.location}><TableCell>{r.equipment}</TableCell><TableCell>{r.location}</TableCell><TableCell className="text-right">{r.n}</TableCell></TableRow>)}</TableBody></Table>
                )}<p className="mt-2 text-xs text-muted-foreground">A repeat fault usually needs replacing rather than repairing again - a case for an equipment request to finance.</p></CardContent></Card>
            </div>
            <p className="text-sm"><Link className="text-primary underline" to="/hospital/audits-maintenance">Assign and complete repairs on Audits &amp; Maintenance</Link></p>
          </TabsContent>

          <TabsContent value="complaints" className="mt-4 space-y-4">
            <KpiStrip items={[
              { label: "Received", value: x.complaints.received, icon: MessageSquareWarning, sub: `${x.complaints.high} high priority` },
              { label: "Open now", value: x.complaints.open_now, tone: x.complaints.overdue_now ? "danger" : "default", sub: `${x.complaints.overdue_now} overdue` },
              { label: "Average time to resolve", value: x.complaints.avg_days_to_resolve != null ? `${x.complaints.avg_days_to_resolve} days` : "-", sub: `${x.complaints.resolved} resolved` },
              { label: "Resolved on time", value: pct(x.complaints.resolved_on_time) },
            ]} />
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2"><ChartCard title="Received and resolved"><MonthBars data={x.complaints.months} series={[{ key: "received", label: "Received" }, { key: "resolved", label: "Resolved" }]} /></ChartCard></div>
              <Breakdown title="What they are about" rows={x.complaints.by_category} />
              <Breakdown title="By department" rows={x.complaints.by_department} />
              <Breakdown title="How they were made" rows={x.complaints.by_channel} />
            </div>
            <p className="text-sm"><Link className="text-primary underline" to="/quality/dashboard">Follow up complaints in the register on the QA dashboard</Link></p>
          </TabsContent>

          <TabsContent value="staff" className="mt-4 space-y-4">
            <KpiStrip items={[
              { label: "Punctuality", value: pct(x.staff.punctuality.rate), icon: Clock, tone: x.staff.punctuality.rate == null ? "default" : x.staff.punctuality.rate >= 90 ? "success" : x.staff.punctuality.rate >= 80 ? "warning" : "danger",
                sub: x.staff.punctuality.shifts ? `${x.staff.punctuality.late} late, ${x.staff.punctuality.missed} missed of ${x.staff.punctuality.shifts} shifts` : "No rota shifts in the period" },
              { label: "Observed compliance", value: pct(x.staff.rate), icon: UserCheck, sub: `${x.staff.compliant} of ${x.staff.observed} observations met the standard` },
              { label: "Repeat non-compliance", value: x.staff.repeat.length, tone: x.staff.repeat.length ? "warning" : "default", sub: "staff seen falling short twice or more" },
              { label: "Late or missed often", value: x.staff.punctuality.people.length, sub: "staff late or absent twice or more" },
            ]} />
            {(!x.staff.punctuality.rota_in_use || !x.staff.punctuality.clock_in_use) && (
              <Card className="border-dashed"><CardContent className="pt-4 text-sm text-muted-foreground">
                Punctuality is measured from the rota and clock-ins: each shift on the rota against the person's first clock-in that day (more than {x.staff.punctuality.late_after_minutes} minutes after the start is late; no clock-in is missed).
                {!x.staff.punctuality.rota_in_use && " No rota has been entered yet (HR → shifts)."}{!x.staff.punctuality.clock_in_use && " Nobody has clocked in yet (the clock on each person's workspace)."}
              </CardContent></Card>
            )}
            <div className="grid gap-4 lg:grid-cols-3">
              <Card className="lg:col-span-2"><CardHeader className="pb-2"><CardTitle className="text-sm">Observed compliance by what was observed</CardTitle></CardHeader>
                <CardContent>{x.staff.categories.length === 0 ? <p className="text-sm text-muted-foreground">No observations recorded in the period.</p> : (
                  <Table><TableHeader><TableRow><TableHead>Observed</TableHead><TableHead className="text-right">Observations</TableHead><TableHead className="text-right">Met the standard</TableHead><TableHead className="text-right">Rate</TableHead></TableRow></TableHeader>
                    <TableBody>{x.staff.categories.map((r: any) => <TableRow key={r.key}><TableCell>{r.label}</TableCell><TableCell className="text-right">{r.observed}</TableCell><TableCell className="text-right">{r.compliant}</TableCell>
                      <TableCell className="text-right"><Rag r={r.rate >= 90 ? "green" : r.rate >= 75 ? "amber" : "red"}>{pct(r.rate)}</Rag></TableCell></TableRow>)}</TableBody></Table>
                )}</CardContent></Card>
              <Breakdown title="Action taken when the standard was not met" rows={x.staff.actions} />
              <Card><CardHeader className="pb-2"><CardTitle className="text-sm">By department</CardTitle></CardHeader>
                <CardContent className="space-y-1 text-sm">{x.staff.by_department.length === 0 && x.staff.punctuality.by_department.length === 0 ? <p className="text-muted-foreground">Nothing yet.</p> : (
                  <Table><TableHeader><TableRow><TableHead>Department</TableHead><TableHead className="text-right">Observed</TableHead><TableHead className="text-right">On time</TableHead></TableRow></TableHeader>
                    <TableBody>{Array.from(new Set([...x.staff.by_department.map((r: any) => r.department), ...x.staff.punctuality.by_department.map((r: any) => r.department)])).map((dn: any) => {
                      const o = x.staff.by_department.find((r: any) => r.department === dn); const p = x.staff.punctuality.by_department.find((r: any) => r.department === dn);
                      return <TableRow key={dn}><TableCell>{dn}</TableCell><TableCell className="text-right">{o ? `${pct(o.rate)} of ${o.observed}` : "-"}</TableCell><TableCell className="text-right">{p ? `${pct(p.rate)} of ${p.shifts}` : "-"}</TableCell></TableRow>;
                    })}</TableBody></Table>
                )}</CardContent></Card>
              <Card className="lg:col-span-2"><CardHeader className="pb-2"><CardTitle className="text-sm">Staff to follow up</CardTitle></CardHeader>
                <CardContent>{x.staff.repeat.length === 0 && x.staff.punctuality.people.length === 0 ? <p className="text-sm text-muted-foreground">Nobody has fallen short twice in the period.</p> : (
                  <Table><TableHeader><TableRow><TableHead>Staff</TableHead><TableHead>Department</TableHead><TableHead>Observed</TableHead><TableHead>Punctuality</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {x.staff.repeat.map((r: any) => <TableRow key={"o" + r.name}><TableCell className="font-medium">{r.name}</TableCell><TableCell>{r.department}</TableCell><TableCell>{r.n} times: {r.categories.join(", ")}</TableCell><TableCell>-</TableCell></TableRow>)}
                      {x.staff.punctuality.people.map((r: any) => <TableRow key={"p" + r.staff_id}><TableCell className="font-medium">{r.name}</TableCell><TableCell>{r.department}</TableCell><TableCell>-</TableCell>
                        <TableCell>{r.late} late ({r.minutes_late} min in all), {r.missed} missed, of {r.shifts} shifts</TableCell></TableRow>)}
                    </TableBody></Table>
                )}</CardContent></Card>
            </div>
            <Card><CardHeader className="pb-2"><div className="flex items-center justify-between"><CardTitle className="text-sm">Observations recorded</CardTitle>
              {canObserve && <Button size="sm" variant="outline" onClick={() => setObsOpen(true)}><Plus className="mr-1 h-4 w-4" />Record</Button>}</div></CardHeader>
              <CardContent>{obsQ.isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (obsQ.data?.rows ?? []).length === 0 ? <p className="text-sm text-muted-foreground">None in the period.</p> : (
                <Table><TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Staff</TableHead><TableHead>Department</TableHead><TableHead>Observed</TableHead><TableHead>Met standard</TableHead><TableHead>Action</TableHead><TableHead>By</TableHead></TableRow></TableHeader>
                  <TableBody>{(obsQ.data?.rows ?? []).map((r: any) => (
                    <TableRow key={r.id}><TableCell className="whitespace-nowrap text-sm">{d(r.observed_on)}</TableCell><TableCell className="text-sm">{r.name ?? "-"}</TableCell><TableCell className="text-sm">{r.department ?? "-"}</TableCell>
                      <TableCell className="text-sm">{r.category_label}{r.details && <div className="text-xs text-muted-foreground">{r.details}</div>}</TableCell>
                      <TableCell className="text-sm"><Rag r={r.compliant ? "green" : "red"}>{r.compliant ? "Yes" : "No"}</Rag></TableCell>
                      <TableCell className="text-sm">{r.compliant ? "-" : r.action_label}{!r.compliant && <RaiseCapaButton kind="observation" id={r.id} label="Corrective action" className="ml-2 h-7 text-xs" />}</TableCell><TableCell className="text-sm">{r.observer_name}</TableCell></TableRow>))}</TableBody></Table>
              )}</CardContent></Card>
          </TabsContent>

          <TabsContent value="infection" className="mt-4 space-y-4">
            <KpiStrip items={[
              { label: "Infection events", value: x.infection.events, icon: Bug, sub: `${x.infection.hai} hospital-acquired` },
              { label: "Resistant organisms", value: x.infection.resistant, tone: x.infection.resistant ? "danger" : "default" },
              { label: "Hand hygiene (inspections)", value: pct(x.infection.hand_hygiene.rate), sub: x.infection.hand_hygiene.checked ? `${x.infection.hand_hygiene.passed} of ${x.infection.hand_hygiene.checked} checklist items passed` : "No hand-hygiene items inspected" },
              { label: "Hand hygiene (observed)", value: pct(x.infection.hand_hygiene.observed_rate), sub: `${x.infection.hand_hygiene.observed} observation(s) · ${x.infection.ipc_spot_checks.n} IPC spot check(s)${x.infection.ipc_spot_checks.avg_score != null ? `, average ${x.infection.ipc_spot_checks.avg_score}%` : ""}` },
            ]} />
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2"><ChartCard title="Infection events, month by month"><MonthBars data={x.infection.months} series={[{ key: "events", label: "All events" }, { key: "hai", label: "Hospital-acquired" }]} /></ChartCard></div>
              <Breakdown title="By type" rows={x.infection.by_type} />
              <Breakdown title="By ward" rows={x.infection.by_ward} />
              <Breakdown title="Organisms" rows={x.infection.pathogens} />
            </div>
            <p className="text-sm"><Link className="text-primary underline" to="/hospital/quality">Log infection events on Quality &amp; Safety</Link> · <Link className="text-primary underline" to="/quality/inspections">Hand hygiene spot checks on Inspections</Link></p>
          </TabsContent>
        </Tabs>
      )}

      <DepartmentSheet dept={dept} from={range[0]} to={range[1]} onClose={() => setDept(null)} />
      <ReportFaultDialog open={faultOpen} onClose={() => setFaultOpen(false)} />
      <ObservationDialog open={obsOpen} onClose={() => setObsOpen(false)} />
    </div>
  );
}

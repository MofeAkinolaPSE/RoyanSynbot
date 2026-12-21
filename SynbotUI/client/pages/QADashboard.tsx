/**
 * QA Dashboard (8.1) - the QA manager's one page: pending issues, resolved issues, inspections due and open complaints,
 * read from the records the work is done in (incidents, equipment repairs and servicing, facility audits, complaints,
 * poor feedback), plus the complaints register. q&S requirement.txt s1 and s4.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CheckCircle2, ClipboardCheck, Loader2, MessageSquareWarning, Plus, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { useColors } from "@/components/executive/StockPayersPanel";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { RaiseCapaButton } from "@/pages/CAPA";
import { RequestToFinanceButton } from "@/pages/FinanceRequests";

const COMPLAINT_ROLES = ["admin", "management", "quality_assurance"];
const d = (v?: string | null) => (v ? new Date(v.length <= 10 ? v + "T00:00:00" : v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const dt = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
const STATUS_LABEL: Record<string, string> = {
  reported: "Reported", under_review: "Under review", investigated: "Investigated", escalated: "Escalated", closed: "Closed",
  pending: "Pending", completed: "Completed", scheduled: "Scheduled", in_progress: "In progress",
  open: "Open", investigating: "Investigating", resolved: "Resolved", new: "Not reviewed", reviewed: "Reviewed", actioned: "Actioned",
};

function SeverityBadge({ s }: { s?: string }) {
  if (!s) return null;
  const serious = ["high", "major", "sentinel", "critical"].includes(s);
  return <Badge variant="outline" className={cn("capitalize", serious && "border-red-500/50 text-red-700 dark:text-red-300")}>{s.replace("_", " ")}</Badge>;
}

function Due({ row }: { row: any }) {
  if (!row.due) return <span className="text-muted-foreground">-</span>;
  return <span className={cn(row.overdue && "font-medium text-red-700 dark:text-red-300")}>{d(row.due)}{row.overdue ? " · overdue" : ""}</span>;
}

function Pick({ value, onChange, options, placeholder }: { value: string; onChange: (v: string) => void; options: Record<string, string> | string[]; placeholder?: string }) {
  const entries = Array.isArray(options) ? options.map((o) => [o, o]) : Object.entries(options);
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger><SelectValue placeholder={placeholder ?? "Choose"} /></SelectTrigger>
      <SelectContent>{entries.map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
    </Select>
  );
}

// ---------------------------------------------------------------------------
// Log a complaint
// ---------------------------------------------------------------------------

export function LogComplaintDialog({ open, onClose, preset }: { open: boolean; onClose: () => void; preset?: Record<string, any> }) {
  const qc = useQueryClient();
  const opts = useQuery({ queryKey: ["qa-departments"], queryFn: () => api.qa.departments(), enabled: open, staleTime: 3600_000 });
  const today = new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
  const blank = { channel: "in_person", category: "service", severity: "medium", department: "", received_on: today, summary: "", details: "",
                  complainant_name: "", complainant_contact: "" };
  const [f, setF] = useState<Record<string, any>>(blank);
  const [patient, setPatient] = useState<any | null>(null);
  const [search, setSearch] = useState("");
  const [dq, setDq] = useState("");
  useEffect(() => { if (open) { setF({ ...blank, ...(preset ?? {}) }); setPatient(null); setSearch(""); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setDq(search.trim()), 350); return () => clearTimeout(t); }, [search]);
  const found = useQuery({ queryKey: ["qa-patient-search", dq], queryFn: () => api.hospital.patients.search(dq), enabled: open && !patient && dq.length >= 2 });
  const results: any[] = useMemo(() => (Array.isArray(found.data) ? found.data : ((found.data as any)?.patients ?? [])).slice(0, 6), [found.data]);
  const set = (k: string) => (v: any) => setF((x) => ({ ...x, [k]: v }));
  const fromFeedback = !!preset?.feedback_response_id;
  const save = useMutation({
    mutationFn: () => api.qa.logComplaint({ ...f, patient_id: patient?.id ?? null }),
    onSuccess: (r: any) => {
      toast.success(`Complaint ${r.ref} logged`, { description: `Due ${d(r.due_on)}. Quality assurance has been told.` });
      void qc.invalidateQueries({ queryKey: ["qa-dashboard"] });
      void qc.invalidateQueries({ queryKey: ["qa-complaints"] });
      void qc.invalidateQueries({ queryKey: ["qa-issues"] });
      onClose();
    },
    onError: (e: any) => toast.error("Not logged", { description: e?.message }),
  });
  const o = opts.data?.options ?? {};
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{fromFeedback ? "Raise feedback as a complaint" : "Log a complaint"}</DialogTitle>
          <DialogDescription>Record what the patient or relative said, in their words where you can. Quality assurance is told straight away and follows it up.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          {!fromFeedback && (
            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs text-muted-foreground">Patient (if the complaint is about a patient's care)</label>
              {patient ? (
                <div className="flex items-center justify-between rounded-md border p-2 text-sm">
                  <span>{patient.first_name} {patient.middle_name} {patient.last_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={patient.mrn} /></span></span>
                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setPatient(null)}>Change</Button>
                </div>
              ) : (
                <>
                  <Input placeholder="Patient name, MRN or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
                  {results.map((p) => (
                    <button key={p.id} onClick={() => setPatient(p)} className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted">
                      {p.first_name} {p.middle_name} {p.last_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={p.mrn} /></span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
          {!fromFeedback && (
            <>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Name of the person complaining{patient ? " (if not the patient)" : ""}</label>
                <Input value={f.complainant_name} onChange={(e) => set("complainant_name")(e.target.value)} />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Their phone or e-mail</label>
                <Input value={f.complainant_contact} onChange={(e) => set("complainant_contact")(e.target.value)} />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">How it was made</label>
                <Pick value={f.channel} onChange={set("channel")} options={o.channels ?? {}} />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Received on</label>
                <Input type="date" max={today} value={f.received_on} onChange={(e) => set("received_on")(e.target.value)} />
              </div>
            </>
          )}
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Department it concerns</label>
            <Pick value={f.department} onChange={set("department")} options={opts.data?.departments ?? []} placeholder="Choose a department" />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">What it is about</label>
            <Pick value={f.category} onChange={set("category")} options={o.categories ?? {}} />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs text-muted-foreground">Priority</label>
            <div className="flex gap-2">
              {Object.entries(o.severities ?? { low: "Low", medium: "Medium", high: "High" }).map(([k, v]) => (
                <button key={k} onClick={() => set("severity")(k)}
                        className={cn("flex-1 rounded-md border p-2 text-left text-xs", f.severity === k && "border-primary bg-primary/5")}>
                  <span className="font-medium">{v as string}</span>
                  <span className="block text-muted-foreground">{k === "high" ? "Harm, safety or legal risk - answer in 2 days" : k === "medium" ? "Answer within 7 days" : "Answer within 14 days"}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs text-muted-foreground">The complaint in one sentence</label>
            <Input value={f.summary} onChange={(e) => set("summary")(e.target.value)} placeholder="e.g. Waited three hours at OPD without being told why" />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs text-muted-foreground">Details (what happened, when, who was involved, what they want)</label>
            <Textarea rows={4} value={f.details} onChange={(e) => set("details")(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={save.isPending || (f.summary ?? "").trim().length < 5} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Log complaint
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// One complaint
// ---------------------------------------------------------------------------

function ComplaintSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["qa-complaint", id], queryFn: () => api.qa.complaint(id!), enabled: !!id });
  const [mode, setMode] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  useEffect(() => { setMode(null); setForm({}); }, [id]);
  const act = useMutation({
    mutationFn: (body: Record<string, any>) => api.qa.updateComplaint(id!, body),
    onSuccess: () => {
      toast.success("Saved");
      setMode(null); setForm({});
      for (const k of ["qa-complaint", "qa-complaints", "qa-dashboard", "qa-issues"]) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: any) => toast.error("Not saved", { description: e?.message }),
  });
  const c = q.data;
  const field = (k: string, label: string, el: "input" | "date" | "text" = "input") => (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground">{label}</label>
      {el === "text" ? <Textarea rows={3} value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
        : <Input type={el === "date" ? "date" : "text"} value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />}
    </div>
  );
  return (
    <DetailSheet open={!!id} onOpenChange={(o) => !o && onClose()} icon={MessageSquareWarning}
                 title={c ? `Complaint ${c.ref}` : "Complaint"} description={c ? `${c.category_label} · ${c.channel_label} · received ${d(c.received_on)}` : undefined}>
      {q.isLoading || !c ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{c.status_label}</Badge><SeverityBadge s={c.severity} />
            {c.overdue && <Badge variant="outline" className="border-red-500/50 text-red-700 dark:text-red-300">Overdue</Badge>}
            <span className="text-sm text-muted-foreground">{c.open ? `Open ${c.days_open} day(s)` : `Resolved after ${c.days_open} day(s)`}</span>
            <RaiseCapaButton kind="complaint" id={c.id} className="ml-auto h-7 text-xs" />
          </div>
          <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <div><span className="text-muted-foreground">Patient: </span>{c.patient_name ? <>{c.patient_name} <span className="font-mono text-xs"><Mrn v={c.mrn} /></span></> : "-"}</div>
            <div><span className="text-muted-foreground">Complainant: </span>{c.complainant_name || (c.patient_name ? "the patient" : "-")}{c.complainant_contact ? ` · ${c.complainant_contact}` : ""}</div>
            <div><span className="text-muted-foreground">Department: </span>{c.department || "Not stated"}</div>
            <div><span className="text-muted-foreground">Handled by: </span>{c.assigned_to || "Not assigned"}</div>
            <div><span className="text-muted-foreground">Due: </span><Due row={{ due: c.due_on, overdue: c.overdue }} /></div>
            {c.resolved_by && <div><span className="text-muted-foreground">Resolved by: </span>{c.resolved_by}, {dt(c.resolved_at)}</div>}
          </div>
          <Card><CardContent className="space-y-2 pt-4 text-sm">
            <p className="font-medium">{c.summary}</p>
            {c.details && <p className="whitespace-pre-wrap text-muted-foreground">{c.details}</p>}
            {c.feedback && <p className="text-xs text-muted-foreground">From the feedback form "{c.feedback.title}", rated {c.feedback.rating} of 5{c.feedback.comment ? `: "${c.feedback.comment}"` : ""}</p>}
            {c.resolution && <p className="border-t pt-2"><span className="font-medium">Resolution: </span>{c.resolution}</p>}
          </CardContent></Card>

          <div className="flex flex-wrap gap-2">
            {c.open && <Button size="sm" variant={mode === "assign" ? "default" : "outline"} onClick={() => { setMode("assign"); setForm({ assigned_to: c.assigned_to ?? "", due_on: c.due_on ?? "" }); }}>Assign</Button>}
            {c.open && <Button size="sm" variant={mode === "resolve" ? "default" : "outline"} onClick={() => { setMode("resolve"); setForm({}); }}>Resolve</Button>}
            {c.status === "resolved" && <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ action: "close" })}>Close</Button>}
            {!c.open && <Button size="sm" variant={mode === "reopen" ? "default" : "outline"} onClick={() => { setMode("reopen"); setForm({}); }}>Reopen</Button>}
            <Button size="sm" variant={mode === "note" ? "default" : "outline"} onClick={() => { setMode("note"); setForm({}); }}>Add a note</Button>
          </div>
          {mode && (
            <Card><CardContent className="space-y-3 pt-4">
              {mode === "assign" && <div className="grid gap-3 sm:grid-cols-2">{field("assigned_to", "Who will handle it")}{field("due_on", "Answer by", "date")}</div>}
              {mode === "resolve" && field("resolution", "How it was resolved - what was done, and what the complainant was told", "text")}
              {mode === "reopen" && field("note", "Why it is being reopened", "text")}
              {mode === "note" && field("note", "Note (calls made, people spoken to, what was found)", "text")}
              <div className="flex gap-2">
                <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ action: mode, ...form })}>
                  {act.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
              </div>
            </CardContent></Card>
          )}

          <div>
            <h3 className="mb-2 text-sm font-semibold">Trail</h3>
            <ol className="space-y-2 border-l pl-4 text-sm">
              {(c.events ?? []).map((e: any, i: number) => (
                <li key={i}>
                  <span className="font-medium capitalize">{e.action}</span> <span className="text-muted-foreground">by {e.by_name || "-"}, {dt(e.at)}</span>
                  {e.note && <p className="whitespace-pre-wrap text-muted-foreground">{e.note}</p>}
                </li>
              ))}
            </ol>
          </div>
        </>
      )}
    </DetailSheet>
  );
}

// ---------------------------------------------------------------------------
// The rows behind a tile or a department
// ---------------------------------------------------------------------------

const TILE_TITLE: Record<string, string> = { pending: "Pending issues", resolved: "Resolved issues", inspections: "Inspections due", complaints: "Open complaints" };

function IssuesSheet({ pick, days, onClose, onComplaint, canComplaints }: {
  pick: { tile: string; department?: string } | null; days: number; onClose: () => void; onComplaint: (id: string) => void; canComplaints: boolean;
}) {
  const nav = useNavigate();
  const [kind, setKind] = useState("");
  const [raise, setRaise] = useState<Record<string, any> | null>(null);
  useEffect(() => setKind(""), [pick]);
  const q = useQuery({ queryKey: ["qa-issues", pick?.tile, pick?.department, days], enabled: !!pick,
                       queryFn: () => api.qa.issues({ tile: pick!.tile, department: pick!.department, days }) });
  const rows: any[] = q.data?.rows ?? [];
  const kinds = Array.from(new Set(rows.map((r) => r.kind_label)));
  const shown = kind ? rows.filter((r) => r.kind_label === kind) : rows;
  const title = pick?.tile === "department" ? `${pick.department}: open and resolved` : TILE_TITLE[pick?.tile ?? ""] ?? "";
  return (
    <>
      <DetailSheet size="wide" open={!!pick} onOpenChange={(o) => !o && onClose()} icon={ClipboardCheck} title={title}
                   description={pick?.tile === "resolved" ? `Closed in the last ${days} days` : pick?.tile === "inspections" ? "Inspection rounds due today, facility audits and equipment servicing due within 7 days, and anything overdue" : "Oldest and overdue first. Open a row to go to the record."}>
        {kinds.length > 1 && (
          <div className="flex flex-wrap gap-1">
            <Button size="sm" variant={kind ? "outline" : "default"} className="h-7" onClick={() => setKind("")}>All ({rows.length})</Button>
            {kinds.map((k) => <Button key={k} size="sm" className="h-7" variant={kind === k ? "default" : "outline"} onClick={() => setKind(k)}>{k} ({rows.filter((r) => r.kind_label === k).length})</Button>)}
          </div>
        )}
        {q.isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing here.</p>
        ) : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Type</TableHead><TableHead>What</TableHead><TableHead>Department</TableHead><TableHead>Raised</TableHead>
              <TableHead>{pick?.tile === "resolved" ? "Closed" : "Due"}</TableHead><TableHead>Status</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.kind + r.id} className="cursor-pointer"
                          onClick={() => (r.kind === "complaint" && canComplaints ? onComplaint(r.id) : r.kind !== "complaint" && nav(r.link))}>
                  <TableCell className="whitespace-nowrap text-xs">{r.kind_label}<div className="capitalize text-muted-foreground">{r.type}</div></TableCell>
                  <TableCell className="max-w-[360px] text-sm">{r.title}</TableCell>
                  <TableCell className="text-sm">{r.department}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{d(r.raised)}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{pick?.tile === "resolved" ? d(r.closed_at) : <Due row={r} />}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{STATUS_LABEL[r.status] ?? r.status} <SeverityBadge s={r.severity} /></TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {r.kind === "feedback" && r.open && canComplaints && (
                      <Button size="sm" variant="outline" className="h-7 whitespace-nowrap text-xs"
                              onClick={() => setRaise({ feedback_response_id: Number(r.id), summary: r.title.slice(0, 200), severity: r.severity === "high" ? "high" : "medium" })}>
                        Raise as complaint
                      </Button>
                    )}
                    {r.kind !== "feedback" && <RaiseCapaButton kind={r.kind} id={r.id} label="Corrective action" className="h-7 whitespace-nowrap text-xs" />}
                    {r.kind === "repair" && r.open && <RequestToFinanceButton sourceType="maintenance" sourceId={r.id} label="To finance" className="ml-1 h-7 whitespace-nowrap text-xs" />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </DetailSheet>
      <LogComplaintDialog open={!!raise} preset={raise ?? undefined} onClose={() => setRaise(null)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// The register
// ---------------------------------------------------------------------------

function ComplaintsRegister({ onOpen }: { onOpen: (id: string) => void }) {
  const [status, setStatus] = useState("open");
  const [search, setSearch] = useState("");
  const [dq, setDq] = useState("");
  useEffect(() => { const t = setTimeout(() => setDq(search.trim()), 350); return () => clearTimeout(t); }, [search]);
  const q = useQuery({ queryKey: ["qa-complaints", status, dq], queryFn: () => api.qa.complaints({ status: status === "all" ? undefined : status, search: dq }) });
  const counts = q.data?.counts ?? {};
  const rows: any[] = q.data?.rows ?? [];
  const tabs: [string, string, number][] = [
    ["open", "Open", (counts.open ?? 0) + (counts.investigating ?? 0)], ["resolved", "Resolved", counts.resolved ?? 0],
    ["closed", "Closed", counts.closed ?? 0], ["all", "All", Object.values(counts).reduce((a: number, b: any) => a + Number(b), 0)],
  ];
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <CardTitle className="text-base">Complaints register</CardTitle>
          <div className="flex flex-wrap items-center gap-1">
            {tabs.map(([k, label, n]) => <Button key={k} size="sm" className="h-7" variant={status === k ? "default" : "outline"} onClick={() => setStatus(k)}>{label} ({n})</Button>)}
            <Input className="h-7 w-56" placeholder="Search ref, patient, words…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {q.isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{status === "open" && !dq ? "No open complaints." : "No complaints match."}</p>
        ) : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Ref</TableHead><TableHead>Received</TableHead><TableHead>Complaint</TableHead><TableHead>Department</TableHead>
              <TableHead>Handled by</TableHead><TableHead>Due</TableHead><TableHead>Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} className="cursor-pointer" onClick={() => onOpen(String(r.id))}>
                  <TableCell className="whitespace-nowrap font-mono text-xs">{r.ref}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{d(r.received_on)}<div className="text-xs text-muted-foreground">{r.channel_label}</div></TableCell>
                  <TableCell className="max-w-[340px] text-sm">{r.summary}<div className="text-xs text-muted-foreground">{r.category_label}{r.patient_name ? ` · ${r.patient_name}` : r.complainant_name ? ` · ${r.complainant_name}` : ""}</div></TableCell>
                  <TableCell className="text-sm">{r.department || "Not stated"}</TableCell>
                  <TableCell className="text-sm">{r.assigned_to || <span className="text-muted-foreground">Not assigned</span>}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{r.open ? <Due row={{ due: r.due_on, overdue: r.overdue }} /> : d(r.resolved_at)}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{r.status_label} <SeverityBadge s={r.severity} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

/** The ten QA reports (requirements doc): each opens the report composer at "choose the day / week / month". */
const QA_REPORTS: [string, string][] = [
  ["qa_daily", "Daily inspection"], ["qa_weekly", "Weekly departmental"], ["qa_monthly", "Monthly QA"],
  ["qa_maintenance", "Maintenance & defects"], ["qa_complaints", "Complaints & feedback"], ["qa_incidents", "Incidents"],
  ["qa_ipc", "Infection control"], ["qa_staff", "Staff compliance"], ["qa_capa", "CAPA"], ["qa_management", "For management"],
];

export default function QADashboard() {
  const navigate = useNavigate();
  const { roles } = useAuth();
  const canComplaints = (roles ?? []).some((r: string) => COMPLAINT_ROLES.includes(r));
  const [params, setParams] = useSearchParams();
  const [days, setDays] = useState(30);
  const [pick, setPick] = useState<{ tile: string; department?: string } | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const colors = useColors();
  const complaintId = params.get("complaint");
  const openComplaint = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set("complaint", id); else p.delete("complaint");
    setParams(p, { replace: true });
  };
  const q = useQuery({ queryKey: ["qa-dashboard", days], queryFn: () => api.qa.dashboard(days), refetchInterval: 120_000 });
  const data = q.data;
  const t = data?.tiles;
  const kinds = (by: Record<string, number> | undefined) =>
    Object.entries(by ?? {}).map(([k, n]) => `${n} ${(data?.kind_labels?.[k] ?? k).toLowerCase()}`).join(", ");
  const weeks = (data?.weeks ?? []).map((w: any) => ({ ...w, label: new Date(w.week + "T00:00:00").toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) }));

  return (
    <div className="space-y-6 p-4 md:p-6">
      <PageHeader icon={ShieldCheck} title="QA Dashboard"
                  subtitle={`The hospital's quality position from its records${data ? `, as of ${d(data.as_of)}` : ""}: issues, inspections and complaints`}
                  actions={<>
                    <Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
                      <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {[7, 30, 90, 365].map((n) => <SelectItem key={n} value={String(n)}>Resolved: last {n === 365 ? "12 months" : `${n} days`}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Select value="" onValueChange={(v) => navigate(`/reports/new?type=${v}`)}>
                      <SelectTrigger className="h-9 w-40" data-tour-id="qa-reports-menu"><SelectValue placeholder="QA reports" /></SelectTrigger>
                      <SelectContent>
                        {QA_REPORTS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Button data-tour-id="qa-log-complaint" onClick={() => setLogOpen(true)}><Plus className="mr-1 h-4 w-4" /> Log a complaint</Button>
                  </>} />

      {q.isLoading || !t ? <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /> : (
        <>
          <KpiStrip tourId="qa-kpis" items={[
            { label: "Pending issues", value: t.pending.count, icon: AlertTriangle, tone: t.pending.overdue ? "danger" : t.pending.count ? "warning" : "success",
              sub: t.pending.count ? `${t.pending.overdue} overdue · ${kinds(t.pending.by_kind)}` : "Nothing open", onClick: () => setPick({ tile: "pending" }) },
            { label: "Resolved issues", value: t.resolved.count, icon: CheckCircle2, tone: "success",
              sub: `Last ${days === 365 ? "12 months" : `${days} days`}${t.resolved.inspections_done ? ` · ${t.resolved.inspections_done} inspection(s) done` : ""}`,
              onClick: () => setPick({ tile: "resolved" }) },
            { label: "Inspections due", value: t.inspections.count, icon: ClipboardCheck, tone: t.inspections.overdue ? "danger" : "default",
              sub: t.inspections.count ? `${t.inspections.overdue} overdue · next ${t.inspections.ahead} days` : t.resolved.inspections_done ? `${t.resolved.inspections_done} done in the last ${days} days` : `None in the next ${t.inspections.ahead} days`,
              onClick: () => setPick({ tile: "inspections" }) },
            { label: "Open complaints", value: t.complaints.count, icon: MessageSquareWarning, tone: t.complaints.overdue ? "danger" : t.complaints.count ? "warning" : "success",
              sub: `${t.complaints.overdue} overdue · ${t.complaints.high} high priority · ${t.complaints.received} received in ${days === 365 ? "12 months" : `${days} days`}`,
              onClick: () => setPick({ tile: "complaints" }) },
          ]} />

          {data.empty && (
            <Card className="border-dashed"><CardContent className="pt-4 text-sm text-muted-foreground">
              Nothing is recorded yet, so every count is zero. The dashboard fills itself from the records: incidents and infection
              events on <Link className="text-primary underline" to="/hospital/quality">Quality &amp; Safety</Link>, repairs, equipment servicing and facility
              audits on <Link className="text-primary underline" to="/hospital/audits-maintenance">Audits &amp; Maintenance</Link>, poor ratings from
              the <Link className="text-primary underline" to="/hospital/engagement">patient feedback forms</Link>, daily rounds and their findings on <Link className="text-primary underline" to="/quality/inspections">Inspections</Link>, and complaints logged here.
            </CardContent></Card>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Needs attention</CardTitle></CardHeader>
              <CardContent>
                {data.attention.length === 0 ? <p className="text-sm text-muted-foreground">Nothing overdue or serious.</p> : (
                  <ul className="divide-y">
                    {data.attention.map((r: any) => (
                      <li key={r.kind + r.id}>
                        <button className="flex w-full items-start justify-between gap-3 py-2 text-left hover:bg-muted/50"
                                onClick={() => (r.kind === "complaint" ? (canComplaints ? openComplaint(r.id) : setPick({ tile: "complaints" })) : setPick({ tile: r.bucket === "inspection" ? "inspections" : "pending" }))}>
                          <span className="min-w-0">
                            <span className="text-xs text-muted-foreground">{r.kind_label} · {r.department}</span>
                            <span className="block truncate text-sm">{r.kind === "complaint" && !canComplaints ? "Complaint (details restricted to QA)" : r.title}</span>
                          </span>
                          <span className="shrink-0 text-right text-xs"><Due row={r} /><div><SeverityBadge s={r.severity} /></div></span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Raised and resolved, week by week</CardTitle></CardHeader>
              <CardContent>
                <div className="h-56">
                  <ResponsiveContainer>
                    <BarChart data={weeks} margin={{ left: -16, right: 8, top: 4, bottom: 0 }} barGap={2}>
                      <CartesianGrid vertical={false} strokeOpacity={0.15} />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} interval={1} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                      <Tooltip cursor={{ fillOpacity: 0.06 }} labelFormatter={(l) => `Week of ${l}`} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar dataKey="raised" name="Raised" fill={colors.PRIVATE} radius={[4, 4, 0, 0]} maxBarSize={14} />
                      <Bar dataKey="resolved" name="Resolved" fill={colors.HMO} radius={[4, 4, 0, 0]} maxBarSize={14} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">Incidents, repairs, complaints, inspection findings and poor feedback. Weeks start on Monday.</p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">By department</CardTitle></CardHeader>
            <CardContent>
              {data.departments.length === 0 ? <p className="text-sm text-muted-foreground">No department has an open or recently resolved issue.</p> : (
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>Department</TableHead><TableHead className="text-right">Open</TableHead><TableHead className="text-right">Overdue</TableHead>
                    <TableHead className="text-right">Incidents</TableHead><TableHead className="text-right">Complaints</TableHead>
                    <TableHead className="text-right">Repairs</TableHead><TableHead className="text-right">Inspection findings</TableHead><TableHead className="text-right">Inspections due</TableHead>
                    <TableHead className="text-right">Resolved ({days === 365 ? "12 months" : `${days} days`})</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {data.departments.map((r: any) => (
                      <TableRow key={r.department} className="cursor-pointer" onClick={() => setPick({ tile: "department", department: r.department })}>
                        <TableCell className="text-sm font-medium">{r.department}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.open}</TableCell>
                        <TableCell className={cn("text-right tabular-nums", r.overdue && "font-medium text-red-700 dark:text-red-300")}>{r.overdue}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.incidents || "-"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.complaints || "-"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.repairs || "-"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.findings || "-"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.inspections || "-"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.resolved || "-"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {canComplaints && <ComplaintsRegister onOpen={(id) => openComplaint(id)} />}

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Recent activity</CardTitle></CardHeader>
            <CardContent>
              {data.activity.length === 0 ? <p className="text-sm text-muted-foreground">Nothing yet.</p> : (
                <ul className="divide-y text-sm">
                  {data.activity.map((a: any, i: number) => (
                    <li key={i} className="flex items-start justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="font-medium">{a.what}</span>{a.by ? <span className="text-muted-foreground"> by {a.by}</span> : null}
                        {a.detail && <span className="block truncate text-muted-foreground">{a.kind === "complaint" && !canComplaints ? "Details restricted to QA" : a.detail}</span>}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">{dt(a.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <IssuesSheet pick={pick} days={days} onClose={() => setPick(null)} canComplaints={canComplaints}
                   onComplaint={(id) => { setPick(null); openComplaint(id); }} />
      {canComplaints && <ComplaintSheet id={complaintId} onClose={() => openComplaint(null)} />}
      <LogComplaintDialog open={logOpen} onClose={() => setLogOpen(false)} />
    </div>
  );
}

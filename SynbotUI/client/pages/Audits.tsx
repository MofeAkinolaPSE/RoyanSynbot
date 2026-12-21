/**
 * Internal quality audits (8.5) - "conduct and document internal quality audits" (q&S requirement.txt s2).
 * Plan an audit from a template, grade each criterion with the evidence, complete it with a summary; raise a corrective
 * action for each non-conformity; write the audit up in the report library. Opened with ?audit=<id> from elsewhere.
 */
import { useEffect, useMemo, useState, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, CheckCircle2, ClipboardList, FileText, Loader2, Plus, Search, ShieldAlert, Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { RaiseCapaButton } from "@/pages/CAPA";

const MANAGE_ROLES = ["admin", "management", "quality_assurance"];
const d = (v?: string | null) => (v ? new Date(v.length <= 10 ? v + "T00:00:00" : v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const dt = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
const errText = (e: any) => e?.message || "Something went wrong";
const STATUS: Record<string, string> = { scheduled: "Planned", in_progress: "In progress", completed: "Completed" };
const FILTERS: Record<string, string> = { open: "Not completed", overdue: "Overdue", scheduled: "Planned", in_progress: "In progress", completed: "Completed", all: "All" };
const GRADES: [string, string, string][] = [
  ["conforms", "Conforms", "border-emerald-500/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"],
  ["observation", "Observation", "border-sky-500/60 bg-sky-500/10 text-sky-800 dark:text-sky-200"],
  ["minor", "Minor NC", "border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-200"],
  ["major", "Major NC", "border-red-500/60 bg-red-500/10 text-red-800 dark:text-red-200"],
  ["na", "N/A", "border-muted-foreground/40 bg-muted text-muted-foreground"],
];
const today = () => new Date().toISOString().slice(0, 10);

function ScoreText({ v }: { v?: number | string | null }) {
  if (v == null || v === "") return <span className="text-muted-foreground">-</span>;
  const n = Number(v);
  return <span className={cn("font-medium", n >= 90 ? "text-emerald-700 dark:text-emerald-300" : n >= 75 ? "text-amber-700 dark:text-amber-300" : "text-red-700 dark:text-red-300")}>{n}%</span>;
}

// ---------------------------------------------------------------------------
// Plan an audit
// ---------------------------------------------------------------------------

function PlanDialog({ open, onOpenChange, onPlanned }: { open: boolean; onOpenChange: (o: boolean) => void; onPlanned: (id: string) => void }) {
  const tq = useQuery({ queryKey: ["audit-templates"], queryFn: () => api.qaAudits.templates(), enabled: open });
  const dq = useQuery({ queryKey: ["qa-departments"], queryFn: () => api.qa.departments(), enabled: open });
  const blank = { template_id: "", audit_title: "", department: "", scheduled_date: today(), risk_level: "medium", scope: "", auditor_name: "" };
  const [f, setF] = useState<any>(blank);
  useEffect(() => { if (open) setF(blank); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const tpls: any[] = tq.data ?? [];
  const tpl = tpls.find((t) => String(t.id) === f.template_id);
  const depts: string[] = dq.data ?? [];
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.qaAudits.plan({ ...f, template_id: Number(f.template_id) }),
    onSuccess: (r: any) => { toast.success(`${r.ref} planned`); qc.invalidateQueries({ queryKey: ["audits"] }); onOpenChange(false); onPlanned(r.id); },
    onError: (e) => toast.error(errText(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Plan an audit</DialogTitle>
          <DialogDescription>Choose the standard to audit against. Its criteria are copied onto this audit and can be changed before it starts.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label>Template</Label>
            <Select value={f.template_id || undefined} onValueChange={(v) => {
              const t = tpls.find((x) => String(x.id) === v);
              setF((x: any) => ({ ...x, template_id: v, audit_title: x.audit_title || (t ? t.name + (x.department ? ` - ${x.department}` : "") : "") }));
            }}>
              <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{tpls.map((t) => <SelectItem key={t.id} value={String(t.id)}>{t.name} ({t.criteria.length} criteria)</SelectItem>)}</SelectContent>
            </Select>
            {tpl?.description && <p className="text-xs text-muted-foreground">{tpl.description}</p>}
          </div>
          <div className="space-y-1">
            <Label>Department or area</Label>
            <Input list="audit-depts" value={f.department} onChange={(e) => set("department", e.target.value)} />
            <datalist id="audit-depts">{depts.map((x) => <option key={x} value={x} />)}</datalist>
          </div>
          <div className="space-y-1">
            <Label>Date</Label>
            <Input type="date" value={f.scheduled_date} onChange={(e) => set("scheduled_date", e.target.value)} />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label>Audit name</Label>
            <Input value={f.audit_title} onChange={(e) => set("audit_title", e.target.value)} placeholder="e.g. Medical records audit - Female ward" />
          </div>
          <div className="space-y-1">
            <Label>Auditor</Label>
            <Input value={f.auditor_name} onChange={(e) => set("auditor_name", e.target.value)} placeholder="Who will carry it out" />
          </div>
          <div className="space-y-1">
            <Label>Risk</Label>
            <Select value={f.risk_level} onValueChange={(v) => set("risk_level", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{["low", "medium", "high", "critical"].map((r) => <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label>Scope <span className="text-muted-foreground">(what and how much is checked)</span></Label>
            <Input value={f.scope} onChange={(e) => set("scope", e.target.value)} placeholder="e.g. 10 case notes of patients discharged last month" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !f.template_id || f.audit_title.trim().length < 3 || !f.department.trim() || !f.scheduled_date}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Conduct and read an audit
// ---------------------------------------------------------------------------

function AuditSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["audits", "one", id], queryFn: () => api.qaAudits.get(id!), enabled: !!id });
  const a = q.data;
  const [res, setRes] = useState<Record<string, { grade?: string; evidence?: string }>>({});
  const [summary, setSummary] = useState("");
  const [recs, setRecs] = useState("");
  const [dirty, setDirty] = useState(false);
  const [reopenNote, setReopenNote] = useState<string | null>(null);
  const rev = useRef(0);          // goes up with every change: a save only settles what it carried (quality, 21 Dec 2026)
  const shown = useRef("");
  useEffect(() => {
    if (!a) return;
    const same = shown.current === `${a.id}:${a.status}`;
    if (same && dirty) return;    // graded further while the page was saving: never put back what was there before
    shown.current = `${a.id}:${a.status}`;
    setRes(a.results ?? {}); setSummary(a.summary ?? ""); setRecs(a.recommendations ?? ""); setDirty(false);
  }, [a?.id, a?.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const after = (r: any) => { qc.setQueryData(["audits", "one", id], r); qc.invalidateQueries({ queryKey: ["audits", "list"] }); setDirty(false); };
  type Saving = { id: string; rev: number; body: any };
  const save = useMutation({
    mutationFn: (v: Saving) => api.qaAudits.save(v.id, v.body),
    onSuccess: (r: any, v) => {
      qc.setQueryData(["audits", "one", v.id], r); qc.invalidateQueries({ queryKey: ["audits", "list"] });
      if (rev.current === v.rev) setDirty(false);
    },
    onError: (e) => toast.error(errText(e)),
  });
  const saveNow = () => save.mutate({ id: id!, rev: rev.current, body: { results: res, summary, recommendations: recs } });
  const close = () => { if (dirty && a?.can_edit) saveNow(); onClose(); };
  const complete = useMutation({
    mutationFn: async () => { if (dirty) await api.qaAudits.save(id!, { results: res, summary, recommendations: recs }); return api.qaAudits.complete(id!, { summary, recommendations: recs }); },
    onSuccess: (r) => { after(r); toast.success("Audit completed"); }, onError: (e) => toast.error(errText(e)),
  });
  const reopen = useMutation({ mutationFn: () => api.qaAudits.reopen(id!, reopenNote ?? ""), onSuccess: (r) => { after(r); setReopenNote(null); }, onError: (e) => toast.error(errText(e)) });
  const remove = useMutation({
    mutationFn: () => api.qaAudits.remove(id!),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["audits", "list"] }); toast.success("Removed"); onClose(); }, onError: (e) => toast.error(errText(e)),
  });
  // autosave grading every few seconds of quiet
  useEffect(() => {
    if (!dirty || !a?.can_edit) return;
    const t = setTimeout(saveNow, 2500);
    return () => clearTimeout(t);
  }, [res, summary, recs, dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const setOne = (cid: string, patch: any) => { rev.current += 1; setRes((r) => ({ ...r, [cid]: { ...(r[cid] ?? {}), ...patch } })); setDirty(true); };
  const crit: any[] = a?.criteria ?? [];
  const sections = useMemo(() => {
    const m = new Map<string, any[]>();
    crit.forEach((c) => m.set(c.section, [...(m.get(c.section) ?? []), c]));
    return Array.from(m.entries());
  }, [crit]);
  const graded = crit.filter((c) => res[c.id]?.grade).length;
  const live = useMemo(() => {
    const n: Record<string, number> = { conforms: 0, observation: 0, minor: 0, major: 0, na: 0 };
    crit.forEach((c) => { const g = res[c.id]?.grade; if (g) n[g] += 1; });
    const appl = crit.length - n.na;
    return { n, score: graded && appl ? Math.round((1000 * (n.conforms + n.observation)) / appl) / 10 : null };
  }, [res, crit, graded]);
  const editable = !!a?.can_edit;
  return (
    <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && close()} icon={ClipboardList}
                 title={a ? `${a.ref ?? "Audit"}: ${a.audit_title}` : "Audit"}
                 description={a ? [a.type_label, a.department, `${STATUS[a.status]} · ${d(a.scheduled_date)}`].filter(Boolean).join(" · ") : undefined}>
      {q.isLoading || !a ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="outline">{STATUS[a.status]}</Badge>
            {a.overdue && <Badge variant="outline" className="border-red-500/50 text-red-700 dark:text-red-300">Overdue</Badge>}
            <span className="text-muted-foreground">Auditor: {a.auditor_name || "-"}</span>
            {a.scope && <span className="text-muted-foreground">· Scope: {a.scope}</span>}
            {save.isPending && <span className="text-xs text-muted-foreground">Saving…</span>}
            <span className="ml-auto flex gap-2">
              {a.status === "completed" && (
                <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                  <Link to={`/reports/new?type=audit&kind=audit&id=${a.id}`}><FileText className="mr-1 h-3.5 w-3.5" />Write up the report</Link>
                </Button>
              )}
              {a.can_manage && a.status === "scheduled" && a.graded === 0 && (
                <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" disabled={remove.isPending}
                        onClick={() => { if (confirm("Remove this planned audit?")) remove.mutate(); }}>
                  <Trash2 className="mr-1 h-3.5 w-3.5" />Remove
                </Button>
              )}
            </span>
          </div>

          {!a.structured ? (
            <Card><CardContent className="space-y-2 pt-4 text-sm">
              <p className="text-muted-foreground">Scheduled on Audits & Maintenance, without criteria. Its record:</p>
              <div><span className="text-muted-foreground">Score: </span><ScoreText v={a.score} /></div>
              {a.findings && <p className="whitespace-pre-wrap"><span className="text-muted-foreground">Findings: </span>{a.findings}</p>}
              {a.recommendations && <p className="whitespace-pre-wrap"><span className="text-muted-foreground">Recommendations: </span>{a.recommendations}</p>}
              <Button asChild size="sm" variant="outline"><Link to="/hospital/audits-maintenance">Open Audits & Maintenance</Link></Button>
            </CardContent></Card>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                {[["Graded", `${graded}/${crit.length}`], ["Score", live.score == null ? "-" : `${live.score}%`], ["Conforms", live.n.conforms],
                  ["Observations", live.n.observation], ["Minor NC", live.n.minor], ["Major NC", live.n.major]].map(([k, v]) => (
                  <div key={k as string} className="rounded-md border p-2">
                    <div className="text-xs text-muted-foreground">{k}</div>
                    <div className={cn("text-lg font-semibold tabular-nums", k === "Major NC" && Number(v) > 0 && "text-red-700 dark:text-red-300")}>{v}</div>
                  </div>
                ))}
              </div>

              {sections.map(([sec, items]) => (
                <div key={sec} className="space-y-2">
                  <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{sec}</div>
                  {items.map((c: any) => {
                    const r = res[c.id] ?? {};
                    const nc = r.grade === "minor" || r.grade === "major";
                    const linked = (a.nc_list ?? []).find((x: any) => x.id === c.id)?.capa;
                    return (
                      <div key={c.id} className={cn("rounded-md border p-3", r.grade === "major" && "border-red-500/50", r.grade === "minor" && "border-amber-500/50")}>
                        <div className="text-sm">{c.text}{c.reference && <span className="ml-1 text-xs text-muted-foreground">({c.reference})</span>}</div>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {GRADES.map(([g, label, tone]) => (
                            <button key={g} type="button" disabled={!editable}
                                    className={cn("rounded-md border px-2 py-1 text-xs", r.grade === g ? tone : "border-border text-muted-foreground hover:bg-muted", !editable && "cursor-default")}
                                    onClick={() => setOne(c.id, { grade: r.grade === g ? undefined : g })} aria-pressed={r.grade === g}>
                              {label}
                            </button>
                          ))}
                        </div>
                        {(editable && r.grade && r.grade !== "conforms" && r.grade !== "na") || r.evidence ? (
                          editable ? (
                            <Textarea rows={2} className="mt-2" value={r.evidence ?? ""} onChange={(e) => setOne(c.id, { evidence: e.target.value })}
                                      placeholder={nc || r.grade === "observation" ? "What was found (required)" : "Evidence (optional)"} />
                          ) : <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{r.evidence}</p>
                        ) : null}
                        {a.status === "completed" && nc && (
                          <div className="mt-2 flex items-center gap-2 text-xs">
                            {linked ? <Link className="underline underline-offset-2" to={`/quality/capa?capa=${linked.id}`}>{linked.ref}: {linked.title} ({linked.status.replace("_", " ")})</Link>
                              : <RaiseCapaButton kind="audit" id={a.id} item={c.id} className="h-7 text-xs" />}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}

              <div className="space-y-2">
                <div className="space-y-1">
                  <Label>Summary</Label>
                  {editable ? <Textarea rows={3} value={summary} onChange={(e) => { rev.current += 1; setSummary(e.target.value); setDirty(true); }} placeholder="Overall finding of the audit" />
                    : <p className="whitespace-pre-wrap text-sm">{a.summary || "-"}</p>}
                </div>
                <div className="space-y-1">
                  <Label>Recommendations</Label>
                  {editable ? <Textarea rows={3} value={recs} onChange={(e) => { rev.current += 1; setRecs(e.target.value); setDirty(true); }} />
                    : <p className="whitespace-pre-wrap text-sm">{a.recommendations || "-"}</p>}
                </div>
              </div>

              {editable && (
                <div className="flex flex-wrap gap-2 border-t pt-3">
                  <Button onClick={() => complete.mutate()} disabled={complete.isPending || save.isPending || graded < crit.length}>
                    {complete.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}<CheckCircle2 className="mr-1 h-4 w-4" />Complete the audit
                  </Button>
                  <Button variant="outline" onClick={saveNow} disabled={save.isPending || !dirty}>Save</Button>
                  {graded < crit.length && <span className="self-center text-xs text-muted-foreground">{crit.length - graded} criterion(s) still to grade</span>}
                </div>
              )}
              {a.can_manage && a.status === "completed" && (
                reopenNote == null ? <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setReopenNote("")}>Reopen to correct it</Button> : (
                  <div className="flex gap-2">
                    <Input value={reopenNote} onChange={(e) => setReopenNote(e.target.value)} placeholder="Why it is being reopened" />
                    <Button size="sm" disabled={reopen.isPending || reopenNote.trim().length < 5} onClick={() => reopen.mutate()}>Reopen</Button>
                    <Button size="sm" variant="ghost" onClick={() => setReopenNote(null)}>Back</Button>
                  </div>
                )
              )}
            </>
          )}

          {(a.capas ?? []).length > 0 && (
            <div>
              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Corrective actions</div>
              {a.capas.map((k: any) => (
                <div key={k.id} className="text-sm"><Link className="underline underline-offset-2" to={`/quality/capa?capa=${k.id}`}>{k.ref}</Link> {k.title}
                  <span className="text-muted-foreground"> · {k.owner_name} · due {d(k.due_on)} · {k.status.replace("_", " ")}</span></div>
              ))}
            </div>
          )}
          {(a.events ?? []).length > 0 && (
            <div>
              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Trail</div>
              <ol className="space-y-1 border-l pl-4 text-sm">
                {a.events.map((e: any, i: number) => (
                  <li key={i}><span className="font-medium capitalize">{e.action}</span> <span className="text-muted-foreground">· {e.by_name} · {dt(e.at)}</span>
                    {e.note && <div className="text-muted-foreground">{e.note}</div>}</li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </DetailSheet>
  );
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

function TemplateEditor({ tpl, onDone }: { tpl: any | null; onDone: () => void }) {
  const [name, setName] = useState(tpl?.name ?? "");
  const [desc, setDesc] = useState(tpl?.description ?? "");
  const [active, setActive] = useState(tpl?.active ?? true);
  const [items, setItems] = useState<any[]>(tpl?.criteria ?? [{ section: "General", text: "", reference: "" }]);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.qaAudits.saveTemplate(tpl?.id ?? null, { name, description: desc, active, audit_type: tpl?.audit_type ?? "quality", criteria: items }),
    onSuccess: () => { toast.success("Template saved"); qc.invalidateQueries({ queryKey: ["audit-templates"] }); onDone(); },
    onError: (e) => toast.error(errText(e)),
  });
  const upd = (i: number, k: string, v: string) => setItems((x) => x.map((it, j) => (j === i ? { ...it, [k]: v } : it)));
  return (
    <Card><CardContent className="space-y-3 pt-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label>Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="flex items-end gap-2 pb-2"><Switch checked={active} onCheckedChange={setActive} /><span className="text-sm">In use</span></div>
        <div className="space-y-1 sm:col-span-2"><Label>What it covers</Label><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
      </div>
      <div className="space-y-2">
        <Label>Criteria</Label>
        {items.map((it, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[10rem_1fr_9rem_auto]">
            <Input value={it.section} onChange={(e) => upd(i, "section", e.target.value)} placeholder="Section" />
            <Input value={it.text} onChange={(e) => upd(i, "text", e.target.value)} placeholder="What must be true" />
            <Input value={it.reference ?? ""} onChange={(e) => upd(i, "reference", e.target.value)} placeholder="Standard ref." />
            <Button size="icon" variant="ghost" onClick={() => setItems((x) => x.filter((_, j) => j !== i))} aria-label="Remove criterion"><Trash2 className="h-4 w-4" /></Button>
          </div>
        ))}
        <Button size="sm" variant="outline" onClick={() => setItems((x) => [...x, { section: x[x.length - 1]?.section ?? "General", text: "", reference: "" }])}>
          <Plus className="mr-1 h-4 w-4" />Add criterion
        </Button>
      </div>
      <div className="flex gap-2">
        <Button onClick={() => save.mutate()} disabled={save.isPending || name.trim().length < 3 || !items.some((x) => x.text.trim())}>Save template</Button>
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </CardContent></Card>
  );
}

function Templates() {
  const q = useQuery({ queryKey: ["audit-templates", "all"], queryFn: () => api.qaAudits.templates(true) });
  const [edit, setEdit] = useState<any | null | undefined>(undefined);
  if (edit !== undefined) return <TemplateEditor tpl={edit} onDone={() => setEdit(undefined)} />;
  return (
    <div className="space-y-3">
      <Button size="sm" onClick={() => setEdit(null)}><Plus className="mr-1 h-4 w-4" />New template</Button>
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Template</TableHead><TableHead>Criteria</TableHead><TableHead>In use</TableHead></TableRow></TableHeader>
          <TableBody>
            {(q.data ?? []).map((t: any) => (
              <TableRow key={t.id} className="cursor-pointer" onClick={() => setEdit(t)}>
                <TableCell><div className="font-medium">{t.name}</div><div className="text-xs text-muted-foreground">{t.description}</div></TableCell>
                <TableCell>{t.criteria.length}</TableCell>
                <TableCell>{t.active ? "Yes" : "No"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function Audits() {
  const { roles } = useAuth();
  const manage = (roles ?? []).some((r: string) => MANAGE_ROLES.includes(r));
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState("open");
  const [year, setYear] = useState(new Date().getFullYear());
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [planOpen, setPlanOpen] = useState(false);
  useEffect(() => { const t = setTimeout(() => setTerm(search), 300); return () => clearTimeout(t); }, [search]);
  const openId = params.get("audit");
  const setOpen = (v: string | null) => { const p = new URLSearchParams(params); if (v) p.set("audit", v); else p.delete("audit"); setParams(p, { replace: true }); };
  const q = useQuery({ queryKey: ["audits", "list", status, year, term], queryFn: () => api.qaAudits.list({ status, year: status === "open" || status === "overdue" ? undefined : year, search: term }) });
  const rows: any[] = q.data?.rows ?? [];
  const s = q.data?.summary;
  const years = Array.from({ length: 4 }, (_, i) => new Date().getFullYear() + 1 - i);
  return (
    <div className="space-y-4">
      <PageHeader icon={ClipboardList} title="Quality audits"
                  subtitle="Internal audits against a standard: plan them, grade each criterion with the evidence, and follow every non-conformity to a corrective action"
                  actions={<Button data-tour-id="audits-plan" onClick={() => setPlanOpen(true)}><Plus className="mr-1 h-4 w-4" />Plan an audit</Button>} />
      {s && (
        <KpiStrip tourId="audits-kpis" items={[
          { label: `Planned for ${s.year}`, value: s.planned, icon: CalendarClock, sub: `${s.completed} completed`, onClick: () => setStatus("all") },
          { label: "Overdue", value: s.overdue, icon: TriangleAlert, tone: s.overdue ? "danger" : "success", sub: "Past the planned date", onClick: () => setStatus("overdue") },
          { label: "Next 30 days", value: s.next_30, icon: CalendarClock, sub: "Coming up", onClick: () => setStatus("open") },
          { label: "Average score", value: s.avg_score == null ? "-" : `${s.avg_score}%`, icon: CheckCircle2, tone: "default", sub: "Audits completed in 12 months", onClick: () => setStatus("completed") },
          { label: "Non-conformities", value: Number(s.major_12m) + Number(s.minor_12m), icon: ShieldAlert, tone: Number(s.major_12m) ? "danger" : "default",
            sub: `${s.major_12m} major, ${s.minor_12m} minor in 12 months`, onClick: () => setStatus("completed") },
        ]} />
      )}
      <Tabs defaultValue="register">
        <TabsList data-tour-id="audits-tabs">
          <TabsTrigger value="register">Audits</TabsTrigger>
          {manage && <TabsTrigger value="templates">Templates</TabsTrigger>}
        </TabsList>
        <TabsContent value="register" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(FILTERS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
            </Select>
            {status !== "open" && status !== "overdue" && (
              <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
                <SelectTrigger className="h-9 w-28"><SelectValue /></SelectTrigger>
                <SelectContent>{years.map((y) => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}</SelectContent>
              </Select>
            )}
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="h-9 w-64 pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Reference, audit, department, auditor" />
            </div>
          </div>
          <Card><CardContent className="p-0">
            {q.isLoading ? <div className="p-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : rows.length === 0 ? (
              <p className="p-6 text-sm text-muted-foreground">No audits here yet. Plan one from a template: medical records, medication, patient safety, infection prevention, or consent and patient rights.</p>
            ) : (
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Reference</TableHead><TableHead>Audit</TableHead><TableHead>Date</TableHead><TableHead>Auditor</TableHead>
                  <TableHead>Status</TableHead><TableHead>Score</TableHead><TableHead>Non-conformities</TableHead><TableHead>Actions</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpen(r.id)}>
                      <TableCell className="whitespace-nowrap font-medium">{r.ref ?? "-"}</TableCell>
                      <TableCell><div className="font-medium">{r.audit_title}</div><div className="text-xs text-muted-foreground">{[r.type_label, r.department].filter(Boolean).join(" · ")}</div></TableCell>
                      <TableCell className={cn("whitespace-nowrap", r.overdue && "font-medium text-red-700 dark:text-red-300")}>{d(r.scheduled_date)}{r.overdue ? " · overdue" : ""}</TableCell>
                      <TableCell>{r.auditor_name || "-"}</TableCell>
                      <TableCell className="whitespace-nowrap">{STATUS[r.status]}{r.status === "in_progress" && r.structured ? ` (${r.graded}/${r.criteria_count})` : ""}</TableCell>
                      <TableCell><ScoreText v={r.score} /></TableCell>
                      <TableCell>{r.status === "completed" && r.structured ? <>{r.major_nc ? <span className="font-medium text-red-700 dark:text-red-300">{r.major_nc} major</span> : null}{r.major_nc && r.minor_nc ? ", " : ""}{r.minor_nc ? `${r.minor_nc} minor` : ""}{!r.major_nc && !r.minor_nc ? "None" : ""}</> : "-"}</TableCell>
                      <TableCell className="text-muted-foreground">{r.capas ? `${r.capas} (${r.capas_open} open)` : "-"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent></Card>
        </TabsContent>
        {manage && <TabsContent value="templates"><Templates /></TabsContent>}
      </Tabs>
      <PlanDialog open={planOpen} onOpenChange={setPlanOpen} onPlanned={(id) => setOpen(id)} />
      <AuditSheet id={openId} onClose={() => setOpen(null)} />
    </div>
  );
}

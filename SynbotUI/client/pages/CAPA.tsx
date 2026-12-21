/**
 * Corrective and preventive actions (8.4) - "monitor issues until they are resolved", "escalate unresolved issues to
 * management", "who reported, assigned and resolved each issue, and when", and alerts when they are resolved or overdue
 * (q&S requirement.txt s2, s4, s5). Reminders, overdue alerts and escalation run on the server (services/qa_capa.py sweep).
 *
 * Opened from elsewhere with ?capa=<id> (a notification, the workspace, the QA dashboard), or with
 * ?new=1&source_type=<type>&source_id=<id> to raise one from the complaint, finding or incident that caused it.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ClipboardCheck, Clock, Loader2, Plus, Search, ShieldAlert, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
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
import { LinkedRequests, RequestToFinanceButton } from "@/pages/FinanceRequests";

const RAISE_ROLES = ["admin", "management", "quality_assurance", "ops"];
const d = (v?: string | null) => (v ? new Date(v.length <= 10 ? v + "T00:00:00" : v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const dt = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
const STATUS_TONE: Record<string, string> = {
  open: "", in_progress: "border-blue-500/50 text-blue-700 dark:text-blue-300",
  completed: "border-amber-500/50 text-amber-700 dark:text-amber-300", closed: "border-emerald-500/50 text-emerald-700 dark:text-emerald-300",
  cancelled: "text-muted-foreground",
};
const FILTERS: Record<string, string> = {
  open: "Not closed", overdue: "Overdue", escalated: "Escalated", completed: "Done - to check", closed: "Closed", cancelled: "Cancelled", all: "All",
};
const SOURCE_LINK: Record<string, (id: string) => string> = {
  complaint: (id) => `/quality/dashboard?complaint=${id}`,
  finding: (id) => `/quality/inspections?tab=findings&finding=${id}`,
  inspection: (id) => `/quality/inspections?inspection=${id}`,
  incident: (id) => `/hospital/quality?incident=${id}`,
  infection: () => "/hospital/quality?tab=infection",
  repair: () => "/hospital/audits-maintenance?tab=maintenance",
  audit: (id) => `/quality/audits?audit=${id}`,
  observation: () => "/quality/monitoring?tab=staff",
  feedback: () => "/hospital/engagement?tab=feedback",
};
const errText = (e: any) => e?.message || "Something went wrong";
const plusDays = (n: number) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const DUE_DAYS: Record<string, number> = { high: 7, medium: 14, low: 30 };

function StatusBadge({ c }: { c: any }) {
  return <Badge variant="outline" className={STATUS_TONE[c.status]}>{c.status_label}</Badge>;
}

function PriorityBadge({ p }: { p: string }) {
  return <Badge variant="outline" className={cn("capitalize", p === "high" && "border-red-500/50 text-red-700 dark:text-red-300")}>{p}</Badge>;
}

function DueCell({ c }: { c: any }) {
  return (
    <span className={cn(c.overdue && "font-medium text-red-700 dark:text-red-300")}>
      {d(c.due_on)}{c.overdue ? ` · ${c.days_overdue}d overdue` : ""}
    </span>
  );
}

/** "Raise a corrective action" from the record that caused it. Shown only to those who raise them. */
const SOURCE_OF_KIND: Record<string, string> = { incident: "incident", complaint: "complaint", finding: "finding", inspection: "inspection",
  repair: "repair", servicing: "repair", audit: "audit", feedback: "feedback", observation: "observation", infection: "infection" };
export function RaiseCapaButton({ kind, id, item, className, label = "Raise a corrective action" }: {
  kind: string; id: string | number; item?: string; className?: string; label?: string;
}) {
  const { roles } = useAuth();
  const nav = useNavigate();
  const st = SOURCE_OF_KIND[kind];
  if (!st || !(roles ?? []).some((r: string) => RAISE_ROLES.includes(r))) return null;
  return (
    <Button size="sm" variant="outline" className={className}
            onClick={(e) => {
              e.stopPropagation();
              nav(`/quality/capa?new=1&source_type=${st}&source_id=${encodeURIComponent(String(id))}${item ? `&item=${encodeURIComponent(item)}` : ""}`);
            }}>
      {label}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Who owns it
// ---------------------------------------------------------------------------

function OwnerPicker({ value, onChange }: { value: { user_id?: string; name: string }; onChange: (v: { user_id?: string; name: string }) => void }) {
  const [term, setTerm] = useState(value.name);
  const [open, setOpen] = useState(false);
  useEffect(() => setTerm(value.name), [value.name]);
  const q = useQuery({ queryKey: ["capa-owners", term], queryFn: () => api.qaCapa.owners(term), enabled: open && term.trim().length >= 2 });
  const list: any[] = q.data ?? [];
  return (
    <div className="relative">
      <Input value={term} placeholder="Search staff with a login, or type a name"
             onChange={(e) => { setTerm(e.target.value); setOpen(true); onChange({ name: e.target.value }); }}
             onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && list.length > 0 && (
        <div className="absolute z-50 mt-1 max-h-56 w-full overflow-auto rounded-md border bg-popover shadow-md">
          {list.map((o) => (
            <button key={o.user_id} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-muted"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { onChange({ user_id: o.user_id, name: o.name }); setTerm(o.name); setOpen(false); }}>
              <div className="font-medium">{o.name}</div>
              <div className="text-xs text-muted-foreground">{[o.designation, o.department].filter(Boolean).join(" · ") || "Staff login"}</div>
            </button>
          ))}
        </div>
      )}
      <p className="mt-1 text-xs text-muted-foreground">
        {value.user_id ? "They will be told, reminded before the deadline, and can update it from their workspace."
          : value.name ? "Not a login: they won't be told or reminded - QA follows it up." : ""}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Raise a corrective action
// ---------------------------------------------------------------------------

export function NewCapaDialog({ open, onOpenChange, sourceType, sourceId, sourceItem, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; sourceType?: string; sourceId?: string; sourceItem?: string; onCreated?: (id: number) => void;
}) {
  const blank = { kind: "corrective", title: "", problem: "", root_cause: "", action_plan: "", department: "", priority: "medium",
                  due_on: plusDays(14), source_type: "", source_id: "", source_item: "", source_label: "" };
  const [f, setF] = useState<any>(blank);
  const [owner, setOwner] = useState<{ user_id?: string; name: string }>({ name: "" });
  const [steps, setSteps] = useState<string[]>([]);
  const [step, setStep] = useState("");
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const pre = useQuery({ queryKey: ["capa-source", sourceType, sourceId, sourceItem], queryFn: () => api.qaCapa.source(sourceType!, sourceId!, sourceItem),
                         enabled: open && !!sourceType && !!sourceId, retry: false });
  useEffect(() => {
    if (!open) return;
    setF(blank); setOwner({ name: "" }); setSteps([]); setStep("");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const p = pre.data;
    if (!p || !open) return;
    setF((x: any) => ({ ...x, problem: p.problem || "", department: p.department || "", priority: p.priority, due_on: p.due_on,
                         source_type: p.source_type, source_id: p.source_id, source_item: p.source_item || "", source_label: p.source_label }));
  }, [pre.data, open]);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.qaCapa.create({ ...f, owner_user_id: owner.user_id, owner_name: owner.name,
                                          tasks: steps.map((text) => ({ text })) }),
    onSuccess: (r: any) => {
      toast.success(`${r.ref} raised`);
      qc.invalidateQueries({ queryKey: ["capa"] });
      onOpenChange(false);
      onCreated?.(r.id);
    },
    onError: (e) => toast.error(errText(e)),
  });
  const existing: any[] = pre.data?.existing ?? [];
  const addStep = () => { if (step.trim()) { setSteps((s) => [...s, step.trim()]); setStep(""); } };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Raise a corrective action</DialogTitle>
          <DialogDescription>
            {f.source_label ? <>From: <span className="font-medium text-foreground">{f.source_label}</span></> : "What needs to change, who will do it, and by when."}
          </DialogDescription>
        </DialogHeader>
        {pre.isLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        {pre.isError && <p className="text-sm text-red-700 dark:text-red-300">{errText(pre.error)}</p>}
        {existing.length > 0 && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-sm">
            Already raised from this: {existing.map((e) => `${e.ref} (${e.status.replace("_", " ")})`).join(", ")}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label>Action</Label>
            <Input value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Add a second triage nurse on Monday mornings" />
          </div>
          <div className="space-y-1">
            <Label>Kind</Label>
            <Select value={f.kind} onValueChange={(v) => set("kind", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="corrective">Corrective - fix what went wrong</SelectItem>
                <SelectItem value="preventive">Preventive - stop it happening</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Priority</Label>
            <Select value={f.priority} onValueChange={(v) => { set("priority", v); set("due_on", plusDays(DUE_DAYS[v])); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="high">High - escalated the day after the deadline</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="low">Low</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label>Problem</Label>
            <Textarea rows={3} value={f.problem} onChange={(e) => set("problem", e.target.value)} placeholder="What is wrong, or what could go wrong" />
          </div>
          <div className="space-y-1">
            <Label>Root cause <span className="text-muted-foreground">(if known)</span></Label>
            <Textarea rows={2} value={f.root_cause} onChange={(e) => set("root_cause", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>Plan</Label>
            <Textarea rows={2} value={f.action_plan} onChange={(e) => set("action_plan", e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>Owner</Label>
            <OwnerPicker value={owner} onChange={setOwner} />
          </div>
          <div className="space-y-1">
            <Label>Deadline</Label>
            <Input type="date" value={f.due_on} min={plusDays(0)} onChange={(e) => set("due_on", e.target.value)} />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label>Department</Label>
            <Input value={f.department} onChange={(e) => set("department", e.target.value)} placeholder="Where it applies" />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label>Steps <span className="text-muted-foreground">(optional; all must be ticked before it can be marked done)</span></Label>
            {steps.map((s, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="flex-1">{i + 1}. {s}</span>
                <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setSteps((x) => x.filter((_, j) => j !== i))} aria-label="Remove step">
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            <div className="flex gap-2">
              <Input value={step} onChange={(e) => setStep(e.target.value)} placeholder="Add a step"
                     onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addStep(); } }} />
              <Button variant="outline" onClick={addStep} disabled={!step.trim()}>Add</Button>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !f.title.trim() || !f.problem.trim() || !owner.name.trim()}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Raise
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// One action
// ---------------------------------------------------------------------------

type Ask = { action: string; title: string; label: string; required: boolean; date?: boolean; owner?: boolean; button: string };
const ASKS: Record<string, Ask> = {
  complete: { action: "complete", title: "Mark as done", label: "What was done", required: true, button: "Mark done" },
  close: { action: "close", title: "Checked: it worked", label: "How you checked (optional)", required: false, button: "Close as effective" },
  not_effective: { action: "not_effective", title: "Not effective - send back", label: "Why it did not work and what more is needed", required: true, date: true, button: "Send back" },
  escalate: { action: "escalate", title: "Escalate to management", label: "Why it needs management", required: true, button: "Escalate" },
  cancel: { action: "cancel", title: "Cancel this action", label: "Why it is no longer needed", required: true, button: "Cancel action" },
  reassign: { action: "reassign", title: "Change owner or deadline", label: "Note (optional)", required: false, date: true, owner: true, button: "Save" },
  note: { action: "note", title: "Add a note", label: "Note", required: true, button: "Add note" },
};

function CapaSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["capa", "one", id], queryFn: () => api.qaCapa.get(id!), enabled: !!id });
  const c = q.data;
  const [ask, setAsk] = useState<Ask | null>(null);
  const [note, setNote] = useState("");
  const [due, setDue] = useState("");
  const [owner, setOwner] = useState<{ user_id?: string; name: string }>({ name: "" });
  const [step, setStep] = useState("");
  const act = useMutation({
    mutationFn: (p: Record<string, any>) => api.qaCapa.update(id!, p),
    onSuccess: (r: any) => {
      qc.setQueryData(["capa", "one", id], r);
      qc.invalidateQueries({ queryKey: ["capa", "list"] });
      setAsk(null);
    },
    onError: (e) => toast.error(errText(e)),
  });
  const openAsk = (a: Ask) => { setAsk(a); setNote(""); setDue(c?.due_on ?? ""); setOwner({ user_id: c?.owner_user_id ?? undefined, name: c?.owner_name ?? "" }); };
  const submitAsk = () => {
    if (!ask) return;
    const p: Record<string, any> = { action: ask.action, note };
    if (ask.date && due) p.due_on = due;
    if (ask.owner) { p.owner_user_id = owner.user_id; p.owner_name = owner.name; }
    act.mutate(p);
  };
  const link = c?.source_type && c?.source_id && SOURCE_LINK[c.source_type] ? SOURCE_LINK[c.source_type](c.source_id) : null;
  const tasks: any[] = c?.tasks_list ?? [];
  return (
    <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && onClose()} icon={ClipboardCheck}
                 title={c ? `${c.ref}: ${c.title}` : "Corrective action"}
                 description={c ? `${c.kind === "preventive" ? "Preventive" : "Corrective"} action · raised ${d(c.created_at)} by ${c.created_by_name || "-"}` : undefined}>
      {q.isLoading || !c ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge c={c} /><PriorityBadge p={c.priority} />
            {c.overdue && <Badge variant="outline" className="border-red-500/50 text-red-700 dark:text-red-300">{c.days_overdue} day(s) overdue</Badge>}
            {c.escalated && <Badge variant="outline" className="border-red-500/50 text-red-700 dark:text-red-300"><ShieldAlert className="mr-1 h-3 w-3" />Escalated</Badge>}
            {c.effective === true && <Badge variant="outline" className="border-emerald-500/50 text-emerald-700 dark:text-emerald-300">Effective</Badge>}
          </div>

          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <div><dt className="text-muted-foreground">Owner</dt><dd className="font-medium">{c.owner_name}{!c.owner_user_id && <span className="font-normal text-muted-foreground"> (no login)</span>}</dd></div>
            <div><dt className="text-muted-foreground">Deadline</dt><dd><DueCell c={c} /></dd></div>
            <div><dt className="text-muted-foreground">Department</dt><dd>{c.department || "-"}</dd></div>
            {c.source_label && (
              <div className="sm:col-span-3"><dt className="text-muted-foreground">Raised from</dt>
                <dd>{c.source_type_label}: {link ? <Link className="underline underline-offset-2" to={link}>{c.source_label}</Link> : c.source_label}</dd></div>
            )}
          </dl>

          {/* 8.7: what the action needs bought goes to finance from here, and the requests show on the action */}
          <LinkedRequests sourceType="capa" sourceId={c.id} />
          {["open", "in_progress"].includes(c.status) && (
            <div><RequestToFinanceButton sourceType="capa" sourceId={c.id} label="Needs a purchase? Request to finance" /></div>
          )}

          {c.escalated && (
            <div className="rounded-md border border-red-500/40 bg-red-500/5 p-3 text-sm">
              <div className="font-medium">Escalated to management {dt(c.escalated_at)} by {c.escalated_by}</div>
              <div>{c.escalation_reason}</div>
            </div>
          )}

          {[["Problem", c.problem], ["Root cause", c.root_cause], ["Plan", c.action_plan], ["What was done", c.completion_note],
            ["Effectiveness check", c.effectiveness_note], ["Why cancelled", c.cancelled_reason]].filter(([, v]) => v).map(([k, v]) => (
            <div key={k as string}>
              <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{k}</div>
              <p className="whitespace-pre-wrap text-sm">{v}</p>
            </div>
          ))}

          <div>
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Steps {tasks.length > 0 && `(${tasks.filter((t) => t.done_at).length} of ${tasks.length} done)`}</div>
            {tasks.length === 0 && <p className="text-sm text-muted-foreground">No separate steps.</p>}
            {tasks.map((t) => (
              <label key={t.id} className="flex items-start gap-2 py-1 text-sm">
                <Checkbox checked={!!t.done_at} disabled={!c.can_update || !c.open || act.isPending}
                          onCheckedChange={() => act.mutate({ action: "toggle_task", task_id: t.id })} className="mt-0.5" />
                <span className={cn(t.done_at && "text-muted-foreground line-through")}>{t.text}</span>
                <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground">
                  {t.done_at ? `${t.done_by} · ${d(t.done_at)}` : [t.owner_name, t.due_on && d(t.due_on)].filter(Boolean).join(" · ")}
                </span>
              </label>
            ))}
            {c.can_update && c.open && (
              <div className="mt-1 flex gap-2">
                <Input className="h-8" value={step} onChange={(e) => setStep(e.target.value)} placeholder="Add a step"
                       onKeyDown={(e) => { if (e.key === "Enter" && step.trim()) { act.mutate({ action: "add_task", text: step }); setStep(""); } }} />
                <Button size="sm" variant="outline" disabled={!step.trim() || act.isPending} onClick={() => { act.mutate({ action: "add_task", text: step }); setStep(""); }}>Add</Button>
              </div>
            )}
          </div>

          {c.can_update && (
            <div className="flex flex-wrap gap-2 border-t pt-3">
              {c.status === "open" && <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ action: "start" })}>Start</Button>}
              {c.open && <Button size="sm" onClick={() => openAsk(ASKS.complete)}>Mark done</Button>}
              {c.can_manage && c.status === "completed" && <>
                <Button size="sm" onClick={() => openAsk(ASKS.close)}><CheckCircle2 className="mr-1 h-4 w-4" />It worked - close</Button>
                <Button size="sm" variant="outline" onClick={() => openAsk(ASKS.not_effective)}>Not effective</Button>
              </>}
              {c.can_manage && c.open && !c.escalated && <Button size="sm" variant="outline" onClick={() => openAsk(ASKS.escalate)}>Escalate</Button>}
              {c.can_manage && c.open && <Button size="sm" variant="outline" onClick={() => openAsk(ASKS.reassign)}>Owner / deadline</Button>}
              <Button size="sm" variant="outline" onClick={() => openAsk(ASKS.note)}>Note</Button>
              {c.can_manage && !["closed", "cancelled"].includes(c.status) && <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => openAsk(ASKS.cancel)}>Cancel action</Button>}
            </div>
          )}

          {ask && (
            <Card className="border-primary/40">
              <CardContent className="space-y-2 pt-4">
                <div className="font-medium">{ask.title}</div>
                {ask.owner && <div className="space-y-1"><Label>Owner</Label><OwnerPicker value={owner} onChange={setOwner} /></div>}
                {ask.date && <div className="space-y-1"><Label>{ask.action === "reassign" ? "Deadline" : "New deadline"}</Label>
                  <Input type="date" value={due} min={plusDays(0)} onChange={(e) => setDue(e.target.value)} className="w-48" /></div>}
                <div className="space-y-1"><Label>{ask.label}</Label><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></div>
                <div className="flex gap-2">
                  <Button size="sm" onClick={submitAsk} disabled={act.isPending || (ask.required && note.trim().length < 5) || (ask.owner && !owner.name.trim())}>
                    {act.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{ask.button}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setAsk(null)}>Back</Button>
                </div>
              </CardContent>
            </Card>
          )}

          <div>
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Trail</div>
            <ol className="space-y-2 border-l pl-4">
              {(c.events ?? []).map((e: any, i: number) => (
                <li key={i} className="text-sm">
                  <div><span className="font-medium capitalize">{e.action}</span> <span className="text-muted-foreground">· {e.by_name} · {dt(e.at)}</span></div>
                  {e.note && <div className="whitespace-pre-wrap text-muted-foreground">{e.note}</div>}
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </DetailSheet>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function CAPA() {
  const { roles } = useAuth();
  const canRaise = (roles ?? []).some((r: string) => RAISE_ROLES.includes(r));
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState("open");
  const [mine, setMine] = useState(false);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(search), 300); return () => clearTimeout(t); }, [search]);
  const openId = params.get("capa") ? Number(params.get("capa")) : null;
  const newOpen = params.get("new") === "1";
  const setParam = (changes: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    Object.entries(changes).forEach(([k, v]) => (v == null ? p.delete(k) : p.set(k, v)));
    setParams(p, { replace: true });
  };
  const q = useQuery({ queryKey: ["capa", "list", status, mine, term], queryFn: () => api.qaCapa.list({ status, mine, search: term }) });
  const rows: any[] = q.data?.rows ?? [];
  const s = q.data?.summary;
  const effective = useMemo(() => (s?.closed_90 ? Math.round((100 * s.effective_90) / s.closed_90) : null), [s]);
  return (
    <div className="space-y-4">
      <PageHeader icon={ClipboardCheck} title="Corrective actions"
                  subtitle={canRaise ? "Every corrective and preventive action, its owner and deadline, until QA checks it worked"
                                     : "The corrective actions you own"}
                  actions={canRaise ? <Button data-tour-id="capa-raise" onClick={() => setParam({ new: "1", source_type: null, source_id: null })}><Plus className="mr-1 h-4 w-4" />Raise an action</Button> : undefined} />
      {s && (
        <KpiStrip tourId="capa-kpis" items={[
          { label: "Not done", value: s.open, icon: Clock, tone: s.open ? "warning" : "success", sub: "Open or in progress", onClick: () => setStatus("open") },
          { label: "Overdue", value: s.overdue, icon: AlertTriangle, tone: s.overdue ? "danger" : "success", sub: "Past the deadline", onClick: () => setStatus("overdue") },
          { label: "Escalated", value: s.escalated, icon: ShieldAlert, tone: s.escalated ? "danger" : "default", sub: "With management", onClick: () => setStatus("escalated") },
          { label: "To check", value: s.to_check, icon: ClipboardCheck, tone: s.to_check ? "warning" : "default", sub: "Done - did it work?", onClick: () => setStatus("completed") },
          { label: "Effective", value: effective == null ? "-" : `${effective}%`, icon: CheckCircle2, tone: "success",
            sub: s.closed_90 ? `${s.closed_90} closed in 90 days · ${s.on_time_90} on time` : "None closed in 90 days", onClick: () => setStatus("closed") },
        ]} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
          <SelectContent>{Object.entries(FILTERS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
        </Select>
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 w-64 pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Reference, title, owner, department" />
        </div>
        {canRaise && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={mine} onCheckedChange={(v) => setMine(!!v)} />Only mine
          </label>
        )}
      </div>
      <Card>
        <CardContent className="p-0">
          {q.isLoading ? <div className="p-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : rows.length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">
              {status === "open" ? "No corrective actions open." : "None match."}
              {canRaise && " Raise one here, or from a complaint, an inspection finding or an issue on the QA dashboard."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Reference</TableHead><TableHead>Action</TableHead><TableHead>Owner</TableHead><TableHead>Deadline</TableHead>
                  <TableHead>Priority</TableHead><TableHead>Status</TableHead><TableHead>Steps</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((c) => (
                  <TableRow key={c.id} className="cursor-pointer" onClick={() => setParam({ capa: String(c.id) })}>
                    <TableCell className="whitespace-nowrap font-medium">{c.ref}</TableCell>
                    <TableCell>
                      <div className="font-medium">{c.title}</div>
                      <div className="text-xs text-muted-foreground">{[c.department, c.source_type_label && `from ${c.source_type_label.toLowerCase()}`].filter(Boolean).join(" · ")}</div>
                    </TableCell>
                    <TableCell>{c.owner_name}</TableCell>
                    <TableCell className="whitespace-nowrap"><DueCell c={c} /></TableCell>
                    <TableCell><PriorityBadge p={c.priority} /></TableCell>
                    <TableCell className="whitespace-nowrap">
                      <StatusBadge c={c} />
                      {c.escalated && <ShieldAlert className="ml-1 inline h-4 w-4 text-red-600" aria-label="Escalated" />}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{c.tasks ? `${c.tasks_done}/${c.tasks}` : "-"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <CapaSheet id={openId} onClose={() => setParam({ capa: null })} />
      {canRaise && (
        <NewCapaDialog open={newOpen} onOpenChange={(o) => !o && setParam({ new: null, source_type: null, source_id: null, item: null })}
                       sourceType={params.get("source_type") ?? undefined} sourceId={params.get("source_id") ?? undefined}
                       sourceItem={params.get("item") ?? undefined}
                       onCreated={(cid) => setParam({ new: null, source_type: null, source_id: null, item: null, capa: String(cid) })} />
      )}
    </div>
  );
}

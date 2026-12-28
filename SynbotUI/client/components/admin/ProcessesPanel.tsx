/**
 * The Workflow page (administrators, 28 Dec 2026): every workflow of this hospital by name. The built-in ones (outpatient
 * visit, walk-in lab or scan, admission, discharge) and the hospital's own. Click one to see its steps as blocks: drag a
 * step to another place (or use the arrows), rename it, say who does it, remove it, add one from its list or create a
 * step of the hospital's own. In the outpatient visit and the walk-in test, where the Payment steps stand decides when a
 * private patient pays, and the Pharmacy check is a step: Roy follows them as soon as they are saved. The other steps and
 * workflows show staff and the assistant the hospital's way of working. The rules a workflow keeps come from the server
 * (services/workflows.py), are checked here as you go and again when it is saved.
 * Any workflow can use any step: its own first, then every other workflow's steps (searchable, by the workflow they come
 * from), the steps this hospital made itself, and a new step of its own.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Reorder, useDragControls } from "framer-motion";
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, ChevronRight, GripVertical, Loader2, Plus, RotateCcw, Search, Sparkles, Trash2, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  api, type WorkflowGates, type WorkflowList, type WorkflowProcess, type WorkflowRules, type WorkflowStep, type WorkflowStepType,
} from "@/lib/api-client";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  register: "border-l-sky-500", vitals: "border-l-rose-400", pay: "border-l-amber-500", consult: "border-l-indigo-500",
  pharmacy_check: "border-l-emerald-500", services: "border-l-teal-500", results: "border-l-cyan-500", review: "border-l-violet-500",
  checkout: "border-l-slate-400", admit_decision: "border-l-indigo-500", bed: "border-l-sky-500", admitted: "border-l-rose-400",
  ward_care: "border-l-teal-500", discharge_decision: "border-l-indigo-500", summary: "border-l-violet-500", take_home: "border-l-emerald-500",
  nurse_confirm: "border-l-rose-400", leave: "border-l-slate-400", custom: "border-l-fuchsia-500",
};
const tone = (t: string) => TONE[t] ?? "border-l-primary/60";
const newId = (t: string) => `${t.slice(0, 30)}_${Math.random().toString(36).slice(2, 8)}`;

/** A workflow's view of the steps: what each does here, which it needs, and which Roy follows. */
export function kindsFor(proc: WorkflowProcess, catalog: WorkflowStepType[]): WorkflowStepType[] {
  return catalog.map((c) => ({ ...c, does: proc.does[c.type] ?? c.does, required: proc.rules.required.includes(c.type), enforced: proc.enforced_types.includes(c.type) }));
}

/** The steps this hospital made itself, across all its workflows, to reuse in another. */
export function ownSteps(processes: WorkflowProcess[]): WorkflowStep[] {
  const seen = new Map<string, WorkflowStep>();
  for (const p of processes) for (const s of p.steps) {
    const k = s.label.trim().toLowerCase();
    if (s.type === "custom" && k && !seen.has(k)) seen.set(k, s);
  }
  return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** What the steps make Roy do (mirrors workflows._gates_of). */
export function gatesOf(key: string, steps: WorkflowStep[]): WorkflowGates {
  const t = steps.map((s) => s.type);
  const sv = t.includes("services") ? t.indexOf("services") : t.length;
  if (key === "outpatient_visit") {
    const c = Math.max(0, t.indexOf("consult"));
    return { pay_before_consult: t.slice(0, c).includes("pay"), pay_before_services: t.slice(c + 1, sv).includes("pay"),
      pay_at_end: t.slice(sv + 1).includes("pay"), pharmacy_check: t.includes("pharmacy_check") };
  }
  if (key === "walk_in_test") return { pay_before_services: t.slice(0, sv).includes("pay"), pay_at_end: t.slice(sv + 1).includes("pay") };
  return {};
}

/** The rules a workflow keeps (mirrors workflows.validate); the first one broken, or "". */
export function problemOf(steps: WorkflowStep[], catalog: WorkflowStepType[], rules: WorkflowRules): string {
  const t = steps.map((s) => s.type);
  const label = (type: string | null) => catalog.find((c) => c.type === type)?.label ?? type ?? "";
  if (!steps.length) return "A workflow needs at least one step.";
  for (const c of catalog) {
    const n = t.filter((x) => x === c.type).length;
    if (rules.required.includes(c.type) && !n) return `The workflow needs the step ${c.label}.`;
    if (!c.repeat && n > 1) return `${c.label} can be in the workflow only once.`;
  }
  if (steps.some((s) => !s.label.trim())) return "Every step needs a name.";
  if (rules.first && t[0] !== rules.first) return `${label(rules.first)} is always the first step.`;
  if (rules.last && t.includes(rules.last) && t.indexOf(rules.last) !== t.length - 1) return `${label(rules.last)} is always the last step.`;
  for (const [a, b, why] of rules.order) if (t.includes(a) && t.includes(b) && t.indexOf(b) < t.indexOf(a)) return why;
  for (let i = 1; i < t.length; i++) if (t[i] === "pay" && t[i - 1] === "pay") return "Two payments in a row are one payment: remove one.";
  return "";
}

/** Where a new step can stand: the latest place that keeps the rules (before the last step if there is one). */
export function placeFor(steps: WorkflowStep[], s: WorkflowStep, catalog: WorkflowStepType[], rules: WorkflowRules): number {
  const end = rules.last && steps.some((x) => x.type === rules.last) ? steps.findIndex((x) => x.type === rules.last) : steps.length;
  for (let at = end; at >= (rules.first ? 1 : 0); at--) {
    const n = [...steps]; n.splice(at, 0, s);
    if (!problemOf(n, catalog, rules)) return at;
  }
  return end;
}

export function payLine(key: string, g: WorkflowGates): string {
  if (key === "outpatient_visit") {
    if (g.pay_before_consult && g.pay_before_services) return "Private patients pay before the doctor, and before each test, scan or drug.";
    if (g.pay_before_consult) return g.pay_at_end ? "Private patients pay before the doctor, and the rest at the end." : "Private patients pay before the doctor; tests and drugs are not held for payment.";
    if (g.pay_before_services) return "Private patients see the doctor first, then pay before each test, scan or drug.";
    return g.pay_at_end ? "Private patients are served first and pay once, at the end." : "There is no Payment step: no private patient is held for payment.";
  }
  if (key === "walk_in_test") {
    if (g.pay_before_services) return "Private patients pay before the test or scan is done.";
    return g.pay_at_end ? "The test or scan is done first; private patients pay after." : "There is no Payment step: no walk-in is held for payment.";
  }
  return "Guidance: staff and Roy see these steps; Roy does not hold anyone at them.";
}

const useWorkflows = () => useQuery({ queryKey: ["workflows"], queryFn: () => api.hospitalSettings.workflows(), staleTime: 30_000 });

/** The list of workflows; ?w=<key> opens one. */
export function WorkflowsPanel() {
  const { data, isLoading, error } = useWorkflows();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [term, setTerm] = useState("");
  const open = params.get("w");
  const go = (key: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (key) n.set("w", key); else n.delete("w"); return n; });

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data) return <p className="text-sm text-destructive">The workflows could not be loaded. {(error as any)?.message ?? ""}</p>;
  const proc = open ? data.processes.find((p) => p.key === open) : undefined;
  if (proc) return <WorkflowEditor proc={proc} catalog={data.catalog} reuse={ownSteps(data.processes)} onBack={() => go(null)} onDeleted={() => go(null)} />;

  const t = term.trim().toLowerCase();
  const hit = (p: WorkflowProcess) => !t || [p.name, p.about, p.group, p.keywords, ...p.steps.map((s) => s.label)].some((x) => (x || "").toLowerCase().includes(t));
  const own = data.processes.filter((p) => p.kind === "custom" && hit(p));
  const groups = data.groups.map((g) => ({ g, items: data.processes.filter((p) => p.kind === "built_in" && p.group === g && hit(p)) })).filter((x) => x.items.length);
  return (
    <div className="space-y-5" data-tour-id="workflow-list">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">How patients and work move through this hospital, as steps ({data.processes.length} workflows). Click one to see and change its steps.</p>
        <Button className="gap-1" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> New workflow</Button>
      </div>
      <div className="relative max-w-sm"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input className="h-9 pl-8" placeholder="Find a workflow or a step" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
      {groups.map(({ g, items }) => <WorkflowGroup key={g} title={g} items={items} onOpen={go} />)}
      <WorkflowGroup title="This hospital's own" items={own} onOpen={go}
        empty={t ? "None match." : "None yet. New workflow makes one: start from a copy of any workflow above, or blank, and build it from the steps of every workflow and steps of your own. If a step must make Roy do something new, that part is built once and switched on for this hospital."} />
      <NewWorkflowDialog open={adding} onClose={() => setAdding(false)} processes={data.processes} onCreated={(k) => { setAdding(false); go(k); }} />
    </div>
  );
}

function WorkflowGroup({ title, items, onOpen, empty }: { title: string; items: WorkflowProcess[]; onOpen: (k: string) => void; empty?: string }) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {!items.length && empty && <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">{empty}</p>}
      <div className="grid gap-2 md:grid-cols-2">
        {items.map((p) => (
          <button key={p.key} type="button" onClick={() => onOpen(p.key)}
            className="group flex items-start gap-3 rounded-lg border border-border bg-card p-4 text-left shadow-sm transition hover:border-primary/50 hover:bg-muted/30">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{p.name}</span>
                {p.enforced ? <Badge variant="outline" className="text-xs">Roy follows it</Badge> : <Badge variant="secondary" className="text-xs">Guidance</Badge>}
                {p.kind === "built_in" && p.changed && <Badge variant="outline" className="text-xs">Changed</Badge>}
              </div>
              {p.about && <p className="mt-1 text-sm text-muted-foreground">{p.about}</p>}
              <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">{p.steps.map((s) => s.label).join(" → ")}</p>
            </div>
            <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
          </button>
        ))}
      </div>
    </div>
  );
}

function NewWorkflowDialog({ open, onClose, processes, onCreated }: {
  open: boolean; onClose: () => void; processes: WorkflowProcess[]; onCreated: (key: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [copy, setCopy] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setName(""); setAbout(""); setCopy(""); } }, [open]);
  const create = async () => {
    setBusy(true);
    try {
      const out = await api.hospitalSettings.addWorkflow({ name: name.trim(), about: about.trim(), copy_from: copy || null });
      qc.setQueryData(["workflows"], out);
      toast.success(`${name.trim()} added`, { description: "Rename its steps, add the ones you need and save." });
      if (out.created) onCreated(out.created);
    } catch (e: any) { toast.error("Not added", { description: e?.message || "Try again." }); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New workflow</DialogTitle>
          <DialogDescription>Name it, then build it: start from a copy of any workflow, or blank, and add steps from every workflow or of your own.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1"><Label htmlFor="wf-name">Name</Label>
            <Input id="wf-name" value={name} maxLength={60} placeholder="e.g. Antenatal booking" onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="wf-about">What it is for (optional)</Label>
            <Input id="wf-about" value={about} maxLength={300} placeholder="e.g. A patient's first antenatal visit" onChange={(e) => setAbout(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="wf-copy">Start from</Label>
            <select id="wf-copy" value={copy} onChange={(e) => setCopy(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground">
              <option value="">Blank: a first and a last step to rename</option>
              {processes.map((p) => <option key={p.key} value={p.key}>A copy of {p.name}</option>)}
            </select></div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!name.trim() || busy} onClick={create}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Add workflow</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One workflow's steps as blocks. */
export function WorkflowEditor({ proc, catalog: all, reuse = [], onBack, onDeleted }: {
  proc: WorkflowProcess; catalog: WorkflowStepType[]; reuse?: WorkflowStep[]; onBack?: () => void; onDeleted?: () => void;
}) {
  const qc = useQueryClient();
  const key = proc.key;
  const own = proc.kind === "custom";
  const [draft, setDraft] = useState<WorkflowStep[]>([]);
  const [name, setName] = useState(proc.name);
  const [about, setAbout] = useState(proc.about);
  const [open, setOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [custom, setCustom] = useState<{ label: string; who: string; note: string } | null>(null);
  const [browse, setBrowse] = useState(false);
  const [find, setFind] = useState("");
  const savedJson = JSON.stringify(proc.steps);
  useEffect(() => { setDraft(JSON.parse(savedJson)); setOpen(null); }, [savedJson]);
  useEffect(() => { setName(proc.name); setAbout(proc.about); }, [proc.name, proc.about]);

  const catalog = useMemo(() => kindsFor(proc, all), [proc, all]);
  const byType = useMemo(() => Object.fromEntries(catalog.map((c) => [c.type, c])), [catalog]);
  const metaChanged = own && (name.trim() !== proc.name || about.trim() !== proc.about);
  const changed = JSON.stringify(draft) !== savedJson || metaChanged;
  const problem = (own && !name.trim() ? "A workflow needs a name." : "") || problemOf(draft, catalog, proc.rules);
  const g = gatesOf(key, draft);
  const set = (id: string, k: keyof WorkflowStep, v: string) => setDraft((d) => d.map((s) => (s.id === id ? { ...s, [k]: v } : s)));
  const move = (i: number, by: number) => setDraft((d) => { const n = [...d]; const j = i + by; if (j < 0 || j >= n.length) return d; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const remove = (id: string) => setDraft((d) => d.filter((s) => s.id !== id));
  const insert = (s: WorkflowStep) => setDraft((d) => { const n = [...d]; n.splice(placeFor(d, s, catalog, proc.rules), 0, s); return n; });
  const free = (c: WorkflowStepType) => c.type !== "custom" && (c.repeat || !draft.some((s) => s.type === c.type));
  const home = new Set(proc.home);
  const addable = catalog.filter((c) => home.has(c.type) && free(c));
  const f = find.trim().toLowerCase();
  const others = catalog.filter((c) => !home.has(c.type) && free(c) && (!f || [c.label, c.who, c.source].some((x) => (x || "").toLowerCase().includes(f))));
  const bySource = others.reduce<Record<string, WorkflowStepType[]>>((m, c) => { (m[c.source || "Other"] ||= []).push(c); return m; }, {});
  const used = new Set(draft.map((s) => s.label.trim().toLowerCase()));
  const reusable = reuse.filter((s) => !used.has(s.label.trim().toLowerCase()));
  const enforcedKinds = catalog.filter((c) => c.enforced);
  const after = (out: WorkflowList, msg: string) => {
    qc.setQueryData(["workflows"], out);
    toast.success(msg, { description: out.processes.find((p) => p.key === key)?.summary });
  };

  const save = async () => {
    setSaving(true);
    try {
      const out = await api.hospitalSettings.saveWorkflow(key, draft, own ? { name: name.trim(), about: about.trim() } : {});
      after(out, proc.enforced ? "Workflow saved: Roy follows it from now on" : "Workflow saved");
    } catch (e: any) { toast.error("Not saved", { description: e?.message || "Try again." }); }
    finally { setSaving(false); }
  };
  const reset = async () => {
    if (!window.confirm(`Put ${proc.name} back to the way Roy ships (Royan's)?`)) return;
    setSaving(true);
    try { after(await api.hospitalSettings.resetWorkflow(key), "Back to the default workflow"); }
    catch (e: any) { toast.error("Not reset", { description: e?.message || "Try again." }); }
    finally { setSaving(false); }
  };
  const del = async () => {
    if (!window.confirm(`Delete the workflow ${proc.name}? Its steps are kept in the audit log.`)) return;
    setSaving(true);
    try { const out = await api.hospitalSettings.deleteWorkflow(key); qc.setQueryData(["workflows"], out); toast.success(`${proc.name} deleted`); onDeleted?.(); }
    catch (e: any) { toast.error("Not deleted", { description: e?.message || "Try again." }); setSaving(false); }
  };

  return (
    <div className="space-y-4" data-tour-id="settings-processes">
      {onBack && <Button variant="ghost" size="sm" className="-ml-2 gap-1" onClick={onBack}><ArrowLeft className="h-4 w-4" /> All workflows</Button>}
      <div className="rounded-lg border border-border bg-muted/30 p-3">
        {own ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1"><Label className="text-xs">Name</Label><Input className="h-8" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">What it is for</Label><Input className="h-8" value={about} maxLength={300} onChange={(e) => setAbout(e.target.value)} /></div>
          </div>
        ) : (
          <p className="text-base font-semibold text-foreground">{proc.name} <span className="text-sm font-normal text-muted-foreground">· {proc.about}</span></p>
        )}
        <p className="mt-2 text-sm text-foreground">{payLine(key, g)}{g.pharmacy_check ? " The pharmacy checks a private patient's drugs before the cashier." : ""}</p>
        {!own && !proc.changed && !changed && <p className="mt-1 text-xs text-muted-foreground">As Roy ships (Royan's way).</p>}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <Reorder.Group axis="y" values={draft} onReorder={setDraft} className="space-y-0">
          {draft.map((s, i) => (
            <StepBlock key={s.id} s={s} i={i} last={i === draft.length - 1} kind={byType[s.type]} open={open === s.id}
              from={!home.has(s.type) && s.type !== "custom" ? byType[s.type]?.source : undefined}
              onToggle={() => setOpen(open === s.id ? null : s.id)} onSet={(k, v) => set(s.id, k, v)}
              onUp={() => move(i, -1)} onDown={() => move(i, 1)} onRemove={() => remove(s.id)} />
          ))}
        </Reorder.Group>

        <div className="space-y-3">
          <div className="rounded-lg border border-border p-3">
            <p className="mb-2 text-sm font-semibold text-foreground">Add a step</p>
            <p className="mb-1.5 text-xs text-muted-foreground">This workflow's steps</p>
            <div className="flex flex-wrap gap-1.5">
              {addable.map((c) => (
                <Button key={c.type} size="sm" variant="outline" className={cn("h-8 gap-1 border-l-4", tone(c.type))} title={c.does}
                  onClick={() => insert({ id: newId(c.type), type: c.type, label: c.label, who: c.who, note: "" })}>
                  <Plus className="h-3.5 w-3.5" /> {c.label}
                </Button>
              ))}
              {!addable.length && <p className="text-xs text-muted-foreground">Every one of its steps is in the workflow.</p>}
            </div>
            {reusable.length > 0 && (
              <div className="mt-3 border-t border-border pt-3">
                <p className="mb-1.5 text-xs text-muted-foreground">Steps this hospital made</p>
                <div className="flex flex-wrap gap-1.5">
                  {reusable.map((s) => (
                    <Button key={s.id} size="sm" variant="outline" className={cn("h-8 gap-1 border-l-4", tone("custom"))} title={s.note || s.who}
                      onClick={() => insert({ ...s, id: newId("custom") })}><Plus className="h-3.5 w-3.5" /> {s.label}</Button>
                  ))}
                </div>
              </div>
            )}
            <div className="mt-3 border-t border-border pt-3">
              <button type="button" className="flex w-full items-center justify-between text-xs text-muted-foreground hover:text-foreground" onClick={() => setBrowse(!browse)} aria-expanded={browse}>
                <span>Steps from other workflows</span><ChevronDown className={cn("h-4 w-4 transition-transform", browse && "rotate-180")} />
              </button>
              {browse && (
                <div className="mt-2 space-y-2">
                  <Input className="h-8" placeholder="Find a step, e.g. Consent" value={find} onChange={(e) => setFind(e.target.value)} />
                  <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                    {Object.entries(bySource).map(([src, items]) => (
                      <div key={src}>
                        <p className="mb-1 text-xs font-medium text-foreground">{src}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {items.map((c) => (
                            <Button key={c.type} size="sm" variant="outline" className={cn("h-7 gap-1 border-l-4 text-xs", tone(c.type))} title={`${c.who ? c.who + ": " : ""}${c.does}`}
                              onClick={() => insert({ id: newId(c.type), type: c.type, label: c.label, who: c.who, note: "" })}><Plus className="h-3 w-3" /> {c.label}</Button>
                          ))}
                        </div>
                      </div>
                    ))}
                    {!others.length && <p className="text-xs text-muted-foreground">No step matches.</p>}
                  </div>
                </div>
              )}
            </div>
            <div className="mt-3 border-t border-border pt-3">
              {custom ? (
                <div className="space-y-2">
                  <Input className="h-8" placeholder="Name, e.g. Counselling" value={custom.label} maxLength={60} onChange={(e) => setCustom({ ...custom, label: e.target.value })} />
                  <Input className="h-8" placeholder="Who does it, e.g. Counsellor" value={custom.who} maxLength={60} onChange={(e) => setCustom({ ...custom, who: e.target.value })} />
                  <Input className="h-8" placeholder="What happens (optional)" value={custom.note} maxLength={300} onChange={(e) => setCustom({ ...custom, note: e.target.value })} />
                  <div className="flex gap-2">
                    <Button size="sm" className="h-8" disabled={!custom.label.trim()}
                      onClick={() => { insert({ id: newId("custom"), type: "custom", label: custom.label.trim(), who: custom.who.trim(), note: custom.note.trim() }); setCustom(null); }}>Add it</Button>
                    <Button size="sm" variant="ghost" className="h-8" onClick={() => setCustom(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <Button size="sm" variant="ghost" className="h-8 gap-1" onClick={() => setCustom({ label: "", who: "", note: "" })}><Sparkles className="h-4 w-4" /> A step of our own</Button>
              )}
            </div>
          </div>
          <div className="rounded-lg border border-border p-3 text-xs text-muted-foreground">
            {enforcedKinds.length ? (
              <>
                <p className="mb-1 font-medium text-foreground">Steps that change what Roy does</p>
                {enforcedKinds.map((c) => <p key={c.type} className="mt-1"><b>{c.label}</b>: {c.does}</p>)}
                <p className="mt-1">The other steps show staff and the assistant how this hospital works.</p>
              </>
            ) : (
              <>
                <p className="mb-1 font-medium text-foreground">Guidance</p>
                <p>These steps show staff and the assistant how this hospital works; Roy does not hold anyone at them. If a step must make Roy do something, ask for it: it is built once and switched on for this hospital.</p>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {problem ? <p className="text-sm text-destructive">{problem}</p> : changed ? <p className="text-sm text-muted-foreground">Not saved yet.</p> : null}
        <div className="ml-auto flex flex-wrap gap-2">
          {own && <Button size="sm" variant="ghost" className="gap-1 text-destructive" disabled={saving} onClick={del}><Trash2 className="h-4 w-4" /> Delete workflow</Button>}
          {!own && proc.changed && <Button size="sm" variant="ghost" className="gap-1" disabled={saving} onClick={reset}><RotateCcw className="h-4 w-4" /> Back to Roy's default</Button>}
          {changed && <Button size="sm" variant="outline" className="gap-1" disabled={saving}
            onClick={() => { setDraft(JSON.parse(savedJson)); setName(proc.name); setAbout(proc.about); }}><Undo2 className="h-4 w-4" /> Undo changes</Button>}
          <Button size="sm" disabled={!changed || !!problem || saving} onClick={save}>{saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save workflow</Button>
        </div>
      </div>
    </div>
  );
}

function StepBlock({ s, i, last, kind, from, open, onToggle, onSet, onUp, onDown, onRemove }: {
  s: WorkflowStep; i: number; last: boolean; kind?: WorkflowStepType; from?: string; open: boolean; onToggle: () => void;
  onSet: (k: keyof WorkflowStep, v: string) => void; onUp: () => void; onDown: () => void; onRemove: () => void;
}) {
  const drag = useDragControls();
  return (
    <Reorder.Item value={s} dragListener={false} dragControls={drag} className="list-none" whileDrag={{ scale: 1.02, zIndex: 10 }}>
      <div className={cn("rounded-lg border border-l-4 border-border bg-card shadow-sm", tone(s.type))}>
        <div className="flex items-center gap-2 p-2">
          <button type="button" className="cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted active:cursor-grabbing" aria-label={`Drag ${s.label}`}
            onPointerDown={(e) => drag.start(e)}><GripVertical className="h-4 w-4" /></button>
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">{i + 1}</span>
          <button type="button" className="min-w-0 flex-1 text-left" onClick={onToggle} aria-expanded={open}>
            <span className="block truncate text-sm font-medium text-foreground">{s.label}</span>
            <span className="block truncate text-xs text-muted-foreground">{s.who || "Anyone"}{s.type === "custom" ? " · our own step" : from ? ` · from ${from}` : ""}</span>
          </button>
          {kind?.enforced && <Badge variant="outline" className="hidden shrink-0 text-xs sm:inline-flex">Roy follows it</Badge>}
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onUp} disabled={i === 0} aria-label="Move up"><ArrowUp className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onDown} disabled={last} aria-label="Move down"><ArrowDown className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onToggle} aria-label="Edit the step"><ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} /></Button>
          {!kind?.required && <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={onRemove} aria-label={`Remove ${s.label}`}><Trash2 className="h-4 w-4" /></Button>}
        </div>
        {open && (
          <div className="grid gap-2 border-t border-border p-3 sm:grid-cols-2">
            <div className="space-y-1"><Label className="text-xs">Name</Label><Input className="h-8" value={s.label} maxLength={60} onChange={(e) => onSet("label", e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">Who does it</Label><Input className="h-8" value={s.who} maxLength={60} onChange={(e) => onSet("who", e.target.value)} /></div>
            <div className="space-y-1 sm:col-span-2"><Label className="text-xs">Note for staff</Label><Input className="h-8" value={s.note} maxLength={300} placeholder="Optional" onChange={(e) => onSet("note", e.target.value)} /></div>
            {kind && <p className="text-xs text-muted-foreground sm:col-span-2">{kind.does}</p>}
          </div>
        )}
      </div>
      {!last && <div className="flex justify-center py-0.5 text-muted-foreground" aria-hidden><ArrowDown className="h-4 w-4" /></div>}
    </Reorder.Item>
  );
}

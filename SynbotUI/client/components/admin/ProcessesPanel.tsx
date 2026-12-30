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
import {
  ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronRight, Copy, ExternalLink, GripVertical, Layers, Link2, Loader2, Plus, RotateCcw, Search, Sparkles,
  Trash2, TriangleAlert, Undo2, X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  api, type WorkflowCheck, type WorkflowFact, type WorkflowGates, type WorkflowList, type WorkflowPart, type WorkflowProcess, type WorkflowRules,
  type WorkflowStep, type WorkflowStepType,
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

/** A workflow in one line for its card: its parts if it has named ones, else its steps. */
export function partLine(p: WorkflowProcess): string {
  const parts = partsOf(p.steps);
  if (parts.length > 1 && parts.every((x) => x.name)) return parts.map((x) => x.name).join(" · ");
  return p.steps.map((s) => s.label).join(" → ");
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
  if (proc) return <WorkflowEditor key={proc.key} proc={proc} catalog={data.catalog} reuse={ownSteps(data.processes)} processes={data.processes} facts={data.facts ?? []}
    onBack={() => go(null)} onDeleted={() => go(null)} onOpen={go} />;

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
              <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">{partLine(p)}</p>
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

/** A workflow's parts: runs of steps that share a part name, and each workflow used as a part (mirrors workflows.analyse). */
export type DraftPart = { uid: string; name: string; link?: string; steps: WorkflowStep[] };
export function partsOf(steps: WorkflowStep[]): DraftPart[] {
  const out: (DraftPart & { rk: string })[] = [];
  for (const s of steps) {
    const rk = s.type === "link" ? `@${s.id}` : `#${s.part ?? ""}`;
    const last = out[out.length - 1];
    if (last && last.rk === rk) last.steps.push(s);
    else out.push({ rk, uid: s.id, name: s.type === "link" ? s.label : s.part ?? "", link: s.type === "link" ? s.link : undefined, steps: [s] });
  }
  return out.map(({ rk: _rk, ...p }) => p);
}
const flatOf = (parts: DraftPart[]) => parts.flatMap((p) => p.steps);

/** Where a step goes when it is added to a part: at the end of the part, but before the workflow's last step. */
export function addToPart(steps: WorkflowStep[], s: WorkflowStep, part: string, last: string | null): WorkflowStep[] {
  const idx = steps.map((x, i) => (x.type !== "link" && (x.part ?? "") === part ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return [...steps, { ...s, part: part || undefined }];
  let at = idx[idx.length - 1] + 1;
  if (last && steps[at - 1]?.type === last) at -= 1;
  const n = [...steps]; n.splice(at, 0, { ...s, part: part || undefined });
  return n;
}

function FactChip({ f, plain }: { f: WorkflowFact; plain?: boolean }) {
  const why = f.state === "later" ? `comes later, in ${f.by}` : f.state === "earlier" ? `from ${f.by}` : f.state === "before" ? "from before this workflow" : "";
  return (
    <span title={why ? `${f.label}: ${why}` : f.label}
      className={cn("inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
        f.state === "later" ? "border-destructive/50 bg-destructive/10 text-destructive"
          : f.state === "earlier" ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
            : plain ? "border-sky-500/40 bg-sky-500/10 text-sky-800 dark:text-sky-200" : "border-border bg-muted text-muted-foreground")}>
      {f.state === "later" ? <TriangleAlert className="h-3 w-3 shrink-0" /> : f.state === "earlier" ? <Check className="h-3 w-3 shrink-0" /> : null}
      <span className="truncate">{f.label}</span>{why && <span className="shrink-0 opacity-80">· {why}</span>}
    </span>
  );
}

function FactRow({ title, facts, plain }: { title: string; facts: WorkflowFact[]; plain?: boolean }) {
  if (!facts.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="mr-1 text-xs text-muted-foreground">{title}</span>
      {facts.map((f) => <FactChip key={f.fact} f={f} plain={plain} />)}
    </div>
  );
}

/** One workflow: its parts (the small workflows it is made of) as blocks, each with its steps. */
export function WorkflowEditor({ proc, catalog: all, reuse = [], processes = [], facts = [], onBack, onDeleted, onOpen }: {
  proc: WorkflowProcess; catalog: WorkflowStepType[]; reuse?: WorkflowStep[]; processes?: WorkflowProcess[]; facts?: string[];
  onBack?: () => void; onDeleted?: () => void; onOpen?: (key: string) => void;
}) {
  const qc = useQueryClient();
  const key = proc.key;
  const own = proc.kind === "custom";
  const [draft, setDraft] = useState<WorkflowStep[]>([]);
  const [name, setName] = useState(proc.name);
  const [about, setAbout] = useState(proc.about);
  const [open, setOpen] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [custom, setCustom] = useState<{ label: string; who: string; note: string } | null>(null);
  const [newPart, setNewPart] = useState<string | null>(null);
  const [linkTo, setLinkTo] = useState("");
  const [browse, setBrowse] = useState(false);
  const [find, setFind] = useState("");
  const [report, setReport] = useState<{ for: string; data: WorkflowCheck } | null>(null);
  const savedJson = JSON.stringify(proc.steps);
  const draftJson = JSON.stringify(draft);
  useEffect(() => { setDraft(JSON.parse(savedJson)); setOpen(null); setTarget(null); }, [savedJson]);
  useEffect(() => { setName(proc.name); setAbout(proc.about); }, [proc.name, proc.about]);
  // every change is checked by the server as you go: the parts, what each needs and gives, and the workflows this one is a part of
  useEffect(() => {
    if (!draft.length) return;
    if (draftJson === savedJson && proc.check) { setReport({ for: draftJson, data: proc.check }); return; }
    let live = true;
    const t = window.setTimeout(() => {
      api.hospitalSettings.checkWorkflow(key, draft).then((data) => live && setReport({ for: draftJson, data })).catch(() => live && setReport(null));
    }, 300);
    return () => { live = false; window.clearTimeout(t); };
  }, [draftJson]); // eslint-disable-line react-hooks/exhaustive-deps

  const catalog = useMemo(() => kindsFor(proc, all), [proc, all]);
  const byType = useMemo(() => Object.fromEntries(catalog.map((c) => [c.type, c])), [catalog]);
  const parts = useMemo(() => partsOf(draft), [draft]);
  const fresh = report?.for === draftJson ? report.data : null;
  const metaChanged = own && (name.trim() !== proc.name || about.trim() !== proc.about);
  const changed = draftJson !== savedJson || metaChanged;
  const local = problemOf(draft.filter((s) => s.type !== "link"), catalog, draft.some((s) => s.type === "link") ? { ...proc.rules, required: [], first: null } : proc.rules);
  const problem = (own && !name.trim() ? "A workflow needs a name." : "") || (fresh ? fresh.problem : local);
  const checking = !fresh && changed && !problem;
  const g = fresh?.gates ?? gatesOf(key, draft);
  const setParts = (p: DraftPart[]) => setDraft(flatOf(p));
  const set = (id: string, k: keyof WorkflowStep, v: any) => setDraft((d) => d.map((s) => (s.id === id ? { ...s, [k]: v } : s)));
  const remove = (id: string) => setDraft((d) => d.filter((s) => s.id !== id));
  const movePart = (i: number, by: number) => { const n = [...parts]; const j = i + by; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; setParts(n); };
  const moveStep = (pi: number, si: number, by: number) => {
    const n = parts.map((p) => ({ ...p, steps: [...p.steps] })); const st = n[pi].steps; const j = si + by;
    if (j < 0 || j >= st.length) return; [st[si], st[j]] = [st[j], st[si]]; setParts(n);
  };
  const renamePart = (p: DraftPart, v: string) => setDraft((d) => d.map((s) => (p.steps.some((x) => x.id === s.id) ? { ...s, part: v || undefined } : s)));
  const moveTo = (id: string, part: string) => setDraft((d) => {
    const s = d.find((x) => x.id === id); if (!s) return d;
    return addToPart(d.filter((x) => x.id !== id), s, part, proc.rules.last);
  });
  const targetPart = parts.find((p) => p.uid === target && !p.link);
  const insert = (s: WorkflowStep) => setDraft((d) => {
    if (targetPart) return addToPart(d, s, targetPart.name, proc.rules.last);
    const at = placeFor(d.filter((x) => x.type !== "link"), s, catalog, proc.rules);
    const real = d.filter((x) => x.type !== "link"); const before = real[at - 1];
    const pos = before ? d.indexOf(before) + 1 : 0;
    const n = [...d]; n.splice(pos, 0, { ...s, part: before?.part }); return n;
  });
  const beforeLast = (d: WorkflowStep[], s: WorkflowStep) => {
    const ps = partsOf(d); const end = ps[ps.length - 1];
    const keepLast = proc.rules.last && end && end.steps.some((x) => x.type === proc.rules.last) && ps.length > 1;
    return flatOf(keepLast ? [...ps.slice(0, -1), { uid: s.id, name: "", steps: [s] }, end] : [...ps, { uid: s.id, name: "", steps: [s] }]);
  };
  const addLink = () => {
    const w = processes.find((p) => p.key === linkTo); if (!w) return;
    const s: WorkflowStep = { id: newId("link"), type: "link", link: w.key, label: w.name, who: "", note: "" };
    setDraft((d) => beforeLast(d, s)); setLinkTo(""); setTarget(s.id);
  };
  const addPart = () => {
    const nm = (newPart || "").trim(); if (!nm) return;
    const s: WorkflowStep = { id: newId("custom"), type: "custom", label: "New step", who: "", note: "", part: nm };
    setDraft((d) => beforeLast(d, s)); setNewPart(null); setTarget(s.id); setOpen(s.id);
  };
  const free = (c: WorkflowStepType) => c.type !== "custom" && (c.repeat || !draft.some((s) => s.type === c.type));
  const home = new Set(proc.home);
  const addable = catalog.filter((c) => home.has(c.type) && free(c));
  const f = find.trim().toLowerCase();
  const others = catalog.filter((c) => !home.has(c.type) && free(c) && (!f || [c.label, c.who, c.source].some((x) => (x || "").toLowerCase().includes(f))));
  const bySource = others.reduce<Record<string, WorkflowStepType[]>>((m, c) => { (m[c.source || "Other"] ||= []).push(c); return m; }, {});
  const used = new Set(draft.map((s) => s.label.trim().toLowerCase()));
  const reusable = reuse.filter((s) => !used.has(s.label.trim().toLowerCase()));
  const enforcedKinds = catalog.filter((c) => c.enforced);
  const insideMe = new Set([key, ...proc.used_in.map((u) => u.key)]);
  const linkable = processes.filter((p) => !insideMe.has(p.key));
  const partNames = [...new Set(parts.filter((p) => !p.link && p.name).map((p) => p.name))];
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
    if (!window.confirm(`Put ${proc.name} back to the way Roy ships?`)) return;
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
  // a part made a workflow of its own: other workflows can then use it as a part, and a change to it reaches them all
  const makeOwn = async (p: DraftPart) => {
    setSaving(true);
    try {
      const out = await api.hospitalSettings.addWorkflow({ name: p.name, about: `A part of ${proc.name}.`, copy_from: null, steps: p.steps });
      qc.setQueryData(["workflows"], out);
      if (out.created) {
        const s: WorkflowStep = { id: newId("link"), type: "link", link: out.created, label: p.name, who: "", note: "" };
        setParts(parts.map((x) => (x.uid === p.uid ? { uid: s.id, name: p.name, link: out.created, steps: [s] } : x)));
      }
      toast.success(`${p.name} is now a workflow of its own`, { description: "Save this workflow to use it here as a part. Other workflows can use it too." });
    } catch (e: any) { toast.error("Not made", { description: e?.message || "Try again." }); }
    finally { setSaving(false); }
  };
  // a linked part's steps copied in, to change them here only
  const copyIn = (p: DraftPart, i: number) => {
    const rp = fresh?.parts[i]; if (!rp) return;
    const steps = rp.steps.map((s) => ({ id: newId(s.type), type: s.type, label: s.label, who: s.who, note: s.note, part: p.name, needs: s.needs, gives: s.gives }));
    setParts(parts.map((x) => (x.uid === p.uid ? { uid: steps[0].id, name: p.name, steps } : x)));
  };
  const removePart = (p: DraftPart) => {
    if (!p.link && p.steps.length > 1 && !window.confirm(`Remove the part ${p.name || "without a name"} and its ${p.steps.length} steps?`)) return;
    setParts(parts.filter((x) => x.uid !== p.uid));
  };

  return (
    <div className="space-y-4" data-tour-id="settings-processes">
      {onBack && <Button variant="ghost" size="sm" className="-ml-2 gap-1" onClick={onBack}><ArrowLeft className="h-4 w-4" /> All workflows</Button>}
      <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
        {own ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1"><Label className="text-xs">Name</Label><Input className="h-8" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">What it is for</Label><Input className="h-8" value={about} maxLength={300} onChange={(e) => setAbout(e.target.value)} /></div>
          </div>
        ) : (
          <p className="text-base font-semibold text-foreground">{proc.name} <span className="text-sm font-normal text-muted-foreground">· {proc.about}</span></p>
        )}
        <p className="text-sm text-foreground">{payLine(key, g)}{g.pharmacy_check ? " The pharmacy checks a private patient's drugs before the cashier." : ""}</p>
        {fresh && <FactRow title="Starts with" facts={fresh.starts_with} />}
        {proc.used_in.length > 0 && (
          <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"><Layers className="h-3.5 w-3.5" /> A part of
            {proc.used_in.map((u) => <button key={u.key} type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => onOpen?.(u.key)}>{u.name}</button>)}
            · a change here is checked against {proc.used_in.length === 1 ? "it" : "them"} before it is saved.</p>
        )}
        {!own && !proc.changed && !changed && <p className="text-xs text-muted-foreground">As Roy ships.</p>}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{parts.length} {parts.length === 1 ? "part" : "parts"}: drag a part to move it with all its steps. Click a part to add steps to it. Each part shows what it needs before it and what it gives the parts after it.</p>
          <datalist id="wf-facts">{facts.map((x) => <option key={x} value={x} />)}</datalist>
          <Reorder.Group axis="y" values={parts.map((p) => p.uid)} onReorder={(ids) => setParts(ids.map((id) => parts.find((p) => p.uid === id)!).filter(Boolean))} className="space-y-0">
            {parts.map((p, i) => (
              <PartBlock key={p.uid} p={p} i={i} last={i === parts.length - 1} rep={fresh?.parts[i]} selected={target === p.uid}
                onSelect={() => setTarget(target === p.uid ? null : p.uid)} onUp={() => movePart(i, -1)} onDown={() => movePart(i, 1)}
                onRename={(v) => renamePart(p, v)} onRemove={() => removePart(p)} onOpen={onOpen} busy={saving}
                onMakeOwn={() => makeOwn(p)} onCopyIn={() => copyIn(p, i)}
                onReorderSteps={(st) => setParts(parts.map((x) => (x.uid === p.uid ? { ...x, steps: st } : x)))}>
                {p.steps.map((s, si) => (
                  <StepBlock key={s.id} s={s} i={draft.indexOf(s)} first={si === 0} last={si === p.steps.length - 1} kind={byType[s.type]}
                    contract={proc.contracts?.[s.type]} open={open === s.id} parts={partNames} part={p.name}
                    from={!home.has(s.type) && s.type !== "custom" ? byType[s.type]?.source : undefined}
                    onToggle={() => setOpen(open === s.id ? null : s.id)} onSet={(k, v) => set(s.id, k, v)} onMoveTo={(nm) => moveTo(s.id, nm)}
                    onUp={() => moveStep(i, si, -1)} onDown={() => moveStep(i, si, 1)} onRemove={() => remove(s.id)} />
                ))}
              </PartBlock>
            ))}
          </Reorder.Group>
        </div>

        <div className="space-y-3">
          <div className="rounded-lg border border-border p-3">
            <p className="mb-2 text-sm font-semibold text-foreground">Add a part</p>
            {newPart !== null ? (
              <div className="flex gap-2">
                <Input className="h-8" autoFocus placeholder="Name, e.g. Counselling" value={newPart} maxLength={40} onChange={(e) => setNewPart(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addPart()} />
                <Button size="sm" className="h-8" disabled={!newPart.trim()} onClick={addPart}>Add</Button>
              </div>
            ) : <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => setNewPart("")}><Plus className="h-3.5 w-3.5" /> New part</Button>}
            <p className="mb-1.5 mt-3 text-xs text-muted-foreground">Or use a whole workflow as a part: its steps are read from it, so a change there reaches here.</p>
            <div className="flex gap-2">
              <select value={linkTo} onChange={(e) => setLinkTo(e.target.value)} aria-label="Workflow to use as a part"
                className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm text-foreground">
                <option value="">Choose a workflow…</option>
                {linkable.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
              </select>
              <Button size="sm" className="h-8" disabled={!linkTo} onClick={addLink}>Use</Button>
            </div>
          </div>
          <div className="rounded-lg border border-border p-3">
            <p className="mb-2 text-sm font-semibold text-foreground">Add a step{targetPart ? <span className="font-normal text-muted-foreground"> to {targetPart.name || "the selected part"}</span> : null}</p>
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
            <p className="mb-1 font-medium text-foreground">How the parts agree</p>
            <p>Each step needs some things done before it and gives some to the steps after it. A move that puts a step before what it needs is refused, and says why. Open a step to add what it needs or gives in your own words, e.g. "Consent signed".</p>
            {enforcedKinds.length ? (
              <>
                <p className="mb-1 mt-2 font-medium text-foreground">Steps that change what Roy does</p>
                {enforcedKinds.map((c) => <p key={c.type} className="mt-1"><b>{c.label}</b>: {c.does}</p>)}
              </>
            ) : (
              <p className="mt-2">These steps show staff and the assistant how this hospital works; Roy does not hold anyone at them. If a step must make Roy do something, ask for it: it is built once and switched on for this hospital.</p>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {problem ? <p className="flex items-start gap-1 text-sm text-destructive"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> {problem}</p>
          : checking ? <p className="text-sm text-muted-foreground">Checking…</p>
            : changed ? <p className="flex items-center gap-1 text-sm text-emerald-700 dark:text-emerald-300"><Check className="h-4 w-4" /> The parts agree. Not saved yet.</p> : null}
        <div className="ml-auto flex flex-wrap gap-2">
          {own && <Button size="sm" variant="ghost" className="gap-1 text-destructive" disabled={saving} onClick={del}><Trash2 className="h-4 w-4" /> Delete workflow</Button>}
          {!own && proc.changed && <Button size="sm" variant="ghost" className="gap-1" disabled={saving} onClick={reset}><RotateCcw className="h-4 w-4" /> Back to Roy's default</Button>}
          {changed && <Button size="sm" variant="outline" className="gap-1" disabled={saving}
            onClick={() => { setDraft(JSON.parse(savedJson)); setName(proc.name); setAbout(proc.about); }}><Undo2 className="h-4 w-4" /> Undo changes</Button>}
          <Button size="sm" disabled={!changed || !!problem || checking || saving} onClick={save}>{saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save workflow</Button>
        </div>
      </div>
    </div>
  );
}

function PartBlock({ p, i, last, rep, selected, busy, children, onSelect, onUp, onDown, onRename, onRemove, onOpen, onMakeOwn, onCopyIn, onReorderSteps }: {
  p: DraftPart; i: number; last: boolean; rep?: WorkflowPart; selected: boolean; busy: boolean; children: ReactNode;
  onSelect: () => void; onUp: () => void; onDown: () => void; onRename: (v: string) => void; onRemove: () => void;
  onOpen?: (key: string) => void; onMakeOwn: () => void; onCopyIn: () => void; onReorderSteps: (s: WorkflowStep[]) => void;
}) {
  const drag = useDragControls();
  const [shut, setShut] = useState(false);
  const bad = rep?.needs.some((n) => n.state === "later");
  return (
    <Reorder.Item value={p.uid} dragListener={false} dragControls={drag} className="list-none" whileDrag={{ scale: 1.01, zIndex: 10 }}>
      <div className={cn("rounded-xl border-2 bg-card shadow-sm transition", bad ? "border-destructive/60" : selected ? "border-primary" : "border-border")}>
        <div className="flex items-center gap-2 border-b border-border p-2" onClick={onSelect}>
          <button type="button" className="cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted active:cursor-grabbing" aria-label={`Drag the part ${p.name}`}
            onPointerDown={(e) => drag.start(e)}><GripVertical className="h-4 w-4" /></button>
          <span className="shrink-0 rounded-md bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">Part {i + 1}</span>
          {p.link ? (
            <span className="flex min-w-0 flex-1 items-center gap-1 text-sm font-semibold text-foreground"><Link2 className="h-4 w-4 shrink-0 text-primary" />
              <span className="truncate">{p.name}</span><span className="shrink-0 text-xs font-normal text-muted-foreground">· a workflow used as a part</span></span>
          ) : (
            <Input className="h-8 min-w-0 flex-1 border-transparent bg-transparent text-sm font-semibold shadow-none hover:border-input focus:border-input" value={p.name} maxLength={40}
              placeholder="Name this part" aria-label="Name of the part" onClick={(e) => e.stopPropagation()} onChange={(e) => onRename(e.target.value)} />
          )}
          <div className="flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
            {p.link && onOpen && <Button size="icon" variant="ghost" className="h-7 w-7" title={`Open ${p.name} to change it`} aria-label={`Open ${p.name}`} onClick={() => onOpen(p.link!)}><ExternalLink className="h-4 w-4" /></Button>}
            {p.link && <Button size="icon" variant="ghost" className="h-7 w-7" title="Copy its steps in, to change them here only" aria-label="Copy its steps in" onClick={onCopyIn} disabled={!rep}><Copy className="h-4 w-4" /></Button>}
            {!p.link && p.name.trim() && <Button size="icon" variant="ghost" className="h-7 w-7" title="Make it a workflow of its own, to use in other workflows" aria-label="Make it a workflow of its own" disabled={busy} onClick={onMakeOwn}><Layers className="h-4 w-4" /></Button>}
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onUp} disabled={i === 0} aria-label="Move the part up"><ArrowUp className="h-4 w-4" /></Button>
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onDown} disabled={last} aria-label="Move the part down"><ArrowDown className="h-4 w-4" /></Button>
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setShut(!shut)} aria-label={shut ? "Show its steps" : "Hide its steps"}><ChevronDown className={cn("h-4 w-4 transition-transform", !shut && "rotate-180")} /></Button>
            <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={onRemove} aria-label={`Remove the part ${p.name}`}><Trash2 className="h-4 w-4" /></Button>
          </div>
        </div>
        {rep && (rep.needs.length > 0 || rep.gives.length > 0) && (
          <div className="space-y-1 border-b border-border px-3 py-2">
            <FactRow title="Needs" facts={rep.needs} />
            <FactRow title="Gives" facts={rep.gives} plain />
          </div>
        )}
        {!shut && (
          <div className="p-2">
            {p.link ? (
              <ol className="space-y-1">
                {(rep?.steps ?? []).map((s, k) => (
                  <li key={s.id} className={cn("flex items-center gap-2 rounded-md border border-l-4 border-border bg-muted/30 px-2 py-1.5 text-sm", tone(s.type))}>
                    <span className="w-5 shrink-0 text-xs text-muted-foreground">{k + 1}</span>
                    <span className="min-w-0 flex-1 truncate text-foreground">{s.label}</span>
                    <span className="hidden shrink-0 truncate text-xs text-muted-foreground sm:inline">{s.within || s.who}</span>
                  </li>
                ))}
                {!rep && <li className="text-xs text-muted-foreground">Reading its steps…</li>}
              </ol>
            ) : (
              <Reorder.Group axis="y" values={p.steps} onReorder={onReorderSteps} className="space-y-0">{children}</Reorder.Group>
            )}
          </div>
        )}
      </div>
      {!last && <div className="flex justify-center py-1 text-muted-foreground" aria-hidden><ArrowDown className="h-4 w-4" /></div>}
    </Reorder.Item>
  );
}

function FactEditor({ title, fixed, extra, onChange }: { title: string; fixed: string[]; extra: string[]; onChange: (v: string[]) => void }) {
  const [v, setV] = useState("");
  const add = () => { const t = v.trim(); if (t && !extra.concat(fixed).some((x) => x.toLowerCase() === t.toLowerCase())) onChange([...extra, t].slice(0, 5)); setV(""); };
  return (
    <div className="space-y-1">
      <Label className="text-xs">{title}</Label>
      <div className="flex flex-wrap gap-1">
        {fixed.map((x) => <span key={x} className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground" title="Comes with this kind of step">{x}</span>)}
        {extra.map((x) => (
          <span key={x} className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs text-foreground">{x}
            <button type="button" aria-label={`Remove ${x}`} onClick={() => onChange(extra.filter((y) => y !== x))}><X className="h-3 w-3" /></button></span>
        ))}
        {!fixed.length && !extra.length && <span className="text-xs text-muted-foreground">Nothing yet.</span>}
      </div>
      {extra.length < 5 && (
        <div className="flex gap-1">
          <Input className="h-7 text-xs" list="wf-facts" placeholder="e.g. Consent signed" value={v} maxLength={40} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!v.trim()} onClick={add}>Add</Button>
        </div>
      )}
    </div>
  );
}

function StepBlock({ s, i, first, last, kind, contract, from, open, parts, part, onToggle, onSet, onMoveTo, onUp, onDown, onRemove }: {
  s: WorkflowStep; i: number; first: boolean; last: boolean; kind?: WorkflowStepType; contract?: [string[], string[]]; from?: string; open: boolean;
  parts: string[]; part: string; onToggle: () => void; onSet: (k: keyof WorkflowStep, v: any) => void; onMoveTo: (part: string) => void;
  onUp: () => void; onDown: () => void; onRemove: () => void;
}) {
  const drag = useDragControls();
  const [nm, setNm] = useState<string | null>(null);
  const needs = contract?.[0] ?? kind?.needs ?? [];
  const gives = contract?.[1] ?? kind?.gives ?? [];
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
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onUp} disabled={first} aria-label="Move up"><ArrowUp className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onDown} disabled={last} aria-label="Move down"><ArrowDown className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onToggle} aria-label="Edit the step"><ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} /></Button>
          {!kind?.required && <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={onRemove} aria-label={`Remove ${s.label}`}><Trash2 className="h-4 w-4" /></Button>}
        </div>
        {open && (
          <div className="grid gap-2 border-t border-border p-3 sm:grid-cols-2">
            <div className="space-y-1"><Label className="text-xs">Name</Label><Input className="h-8" value={s.label} maxLength={60} onChange={(e) => onSet("label", e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">Who does it</Label><Input className="h-8" value={s.who} maxLength={60} onChange={(e) => onSet("who", e.target.value)} /></div>
            <div className="space-y-1 sm:col-span-2"><Label className="text-xs">Note for staff</Label><Input className="h-8" value={s.note} maxLength={300} placeholder="Optional" onChange={(e) => onSet("note", e.target.value)} /></div>
            <div className="space-y-1 sm:col-span-2"><Label className="text-xs">Part</Label>
              {nm !== null ? (
                <div className="flex gap-1">
                  <Input className="h-8" autoFocus placeholder="Name of the new part" value={nm} maxLength={40} onChange={(e) => setNm(e.target.value)} />
                  <Button size="sm" className="h-8" disabled={!nm.trim()} onClick={() => { onMoveTo(nm.trim()); setNm(null); }}>Move</Button>
                  <Button size="sm" variant="ghost" className="h-8" onClick={() => setNm(null)}>Cancel</Button>
                </div>
              ) : (
                <select value={part} aria-label="Move the step to a part" onChange={(e) => (e.target.value === "\u0000new" ? setNm("") : onMoveTo(e.target.value))}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground">
                  {!part && <option value="">No name</option>}
                  {parts.map((x) => <option key={x} value={x}>{x}</option>)}
                  <option value={"\u0000new"}>A new part…</option>
                </select>
              )}
            </div>
            <FactEditor title="Needs done before it" fixed={needs} extra={s.needs ?? []} onChange={(v) => onSet("needs", v.length ? v : undefined)} />
            <FactEditor title="Gives the steps after it" fixed={gives} extra={s.gives ?? []} onChange={(v) => onSet("gives", v.length ? v : undefined)} />
            {kind && <p className="text-xs text-muted-foreground sm:col-span-2">{kind.does}</p>}
          </div>
        )}
      </div>
      {!last && <div className="flex justify-center py-0.5 text-muted-foreground" aria-hidden><ArrowDown className="h-4 w-4" /></div>}
    </Reorder.Item>
  );
}

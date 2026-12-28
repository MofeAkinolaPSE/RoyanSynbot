/**
 * Settings › Processes (administrators, 28 Dec 2026): the hospital's processes as blocks. Drag a step to another place
 * (or use the arrows), rename it, say who does it, remove it, add one from the list or create a step of the hospital's
 * own. Where the Payment steps stand decides when a private patient pays, and the Pharmacy check is a step: Roy follows
 * them as soon as they are saved. The other steps show staff and the assistant the hospital's way of working.
 * The rules a process must keep are checked here as you go and again on the server (services/workflows.py).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Reorder, useDragControls } from "framer-motion";
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, Loader2, Plus, RotateCcw, Sparkles, Trash2, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, type WorkflowGates, type WorkflowList, type WorkflowStep, type WorkflowStepType } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  register: "border-l-sky-500", vitals: "border-l-rose-400", pay: "border-l-amber-500", consult: "border-l-indigo-500",
  pharmacy_check: "border-l-emerald-500", services: "border-l-teal-500", review: "border-l-violet-500", checkout: "border-l-slate-400", custom: "border-l-fuchsia-500",
};
const newId = (t: string) => `${t}_${Math.random().toString(36).slice(2, 8)}`;

/** What the steps make Roy do (mirrors workflows.gates). */
export function gatesOf(steps: WorkflowStep[]): WorkflowGates {
  const t = steps.map((s) => s.type);
  const c = Math.max(0, t.indexOf("consult"));
  const sv = t.includes("services") ? t.indexOf("services") : t.length;
  return { pay_before_consult: t.slice(0, c).includes("pay"), pay_before_services: t.slice(c + 1, sv).includes("pay"),
    pay_at_end: t.slice(sv + 1).includes("pay"), pharmacy_check: t.includes("pharmacy_check") };
}

/** The rules a process keeps (mirrors workflows.validate); the first one broken, or "". */
export function problemOf(steps: WorkflowStep[], catalog: WorkflowStepType[]): string {
  const t = steps.map((s) => s.type);
  for (const c of catalog) {
    const n = t.filter((x) => x === c.type).length;
    if (c.required && !n) return `The process needs the step ${c.label}.`;
    if (!c.repeat && n > 1) return `${c.label} can be in the process only once.`;
  }
  if (steps.some((s) => !s.label.trim())) return "Every step needs a name.";
  if (t[0] !== "register") return "Registration is always the first step.";
  const c = t.indexOf("consult"), sv = t.indexOf("services");
  if (sv < c) return "Services come after Consultation: the doctor orders them.";
  if (t.includes("pharmacy_check") && !(c < t.indexOf("pharmacy_check") && t.indexOf("pharmacy_check") < sv)) return "The pharmacy check comes after Consultation and before Services.";
  if (t.includes("review") && t.indexOf("review") < sv) return "The results review comes after Services.";
  if (t.includes("checkout") && t.indexOf("checkout") !== t.length - 1) return "Visit closed is always the last step.";
  for (let i = 1; i < t.length; i++) if (t[i] === "pay" && t[i - 1] === "pay") return "Two payments in a row are one payment: remove one.";
  return "";
}

function payLine(g: WorkflowGates): string {
  if (g.pay_before_consult && g.pay_before_services) return "Private patients pay before the doctor, and before each test, scan or drug.";
  if (g.pay_before_consult) return g.pay_at_end ? "Private patients pay before the doctor, and the rest at the end." : "Private patients pay before the doctor; tests and drugs are not held for payment.";
  if (g.pay_before_services) return "Private patients see the doctor first, then pay before each test, scan or drug.";
  return g.pay_at_end ? "Private patients are served first and pay once, at the end." : "There is no Payment step: no private patient is held for payment.";
}

export function ProcessesPanel() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["workflows"], queryFn: () => api.hospitalSettings.workflows(), staleTime: 30_000 });
  const [key, setKey] = useState("outpatient_visit");
  const proc = data?.processes.find((p) => p.key === key) ?? data?.processes[0];
  const [draft, setDraft] = useState<WorkflowStep[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [custom, setCustom] = useState<{ label: string; who: string; note: string } | null>(null);
  const savedJson = JSON.stringify(proc?.steps ?? []);
  useEffect(() => { setDraft(JSON.parse(savedJson)); setOpen(null); }, [savedJson]);

  const catalog = data?.catalog ?? [];
  const byType = useMemo(() => Object.fromEntries(catalog.map((c) => [c.type, c])), [catalog]);
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data || !proc) return <p className="text-sm text-destructive">The processes could not be loaded. {(error as any)?.message ?? ""}</p>;

  const changed = JSON.stringify(draft) !== savedJson;
  const problem = problemOf(draft, catalog);
  const g = gatesOf(draft);
  const set = (id: string, k: keyof WorkflowStep, v: string) => setDraft((d) => d.map((s) => (s.id === id ? { ...s, [k]: v } : s)));
  const move = (i: number, by: number) => setDraft((d) => { const n = [...d]; const j = i + by; if (j < 0 || j >= n.length) return d; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const remove = (id: string) => setDraft((d) => d.filter((s) => s.id !== id));
  const insert = (s: WorkflowStep) => setDraft((d) => {
    // a new step goes where it can stand: before Services for a payment or the pharmacy check, else before "Visit closed"
    const t = d.map((x) => x.type);
    const at = s.type === "pharmacy_check" || s.type === "pay" ? (t.includes("services") ? t.indexOf("services") : d.length)
      : s.type === "vitals" ? (t.includes("consult") ? t.indexOf("consult") : 1)
      : t.includes("checkout") ? t.indexOf("checkout") : d.length;
    const n = [...d]; n.splice(at, 0, s); return n;
  });
  const addable = catalog.filter((c) => c.type !== "custom" && (c.repeat || !draft.some((s) => s.type === c.type)));
  const after = (out: WorkflowList, msg: string) => { qc.setQueryData(["workflows"], out); toast.success(msg, { description: out.processes.find((p) => p.key === key)?.summary }); };

  const save = async () => {
    setSaving(true);
    try { after(await api.hospitalSettings.saveWorkflow(key, draft), "Process saved: Roy follows it from now on"); }
    catch (e: any) { toast.error("Not saved", { description: e?.message || "Try again." }); }
    finally { setSaving(false); }
  };
  const reset = async () => {
    if (!window.confirm(`Put ${proc.name} back to the way Roy ships (Royan's)?`)) return;
    setSaving(true);
    try { after(await api.hospitalSettings.resetWorkflow(key), "Back to the default process"); }
    catch (e: any) { toast.error("Not reset", { description: e?.message || "Try again." }); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-4" data-tour-id="settings-processes">
      {data.processes.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {data.processes.map((p) => (
            <Button key={p.key} size="sm" variant={p.key === key ? "default" : "outline"} className="h-8" onClick={() => setKey(p.key)}>{p.name}</Button>
          ))}
        </div>
      )}
      <div className="rounded-lg border border-border bg-muted/30 p-3">
        <p className="text-sm font-medium text-foreground">{proc.name} <span className="font-normal text-muted-foreground">· {proc.about}</span></p>
        <p className="mt-1 text-sm text-foreground">{payLine(g)}{g.pharmacy_check ? " The pharmacy checks a private patient's drugs before the cashier." : ""}</p>
        {!proc.changed && !changed && <p className="mt-1 text-xs text-muted-foreground">As Roy ships (Royan's process).</p>}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <Reorder.Group axis="y" values={draft} onReorder={setDraft} className="space-y-0">
          {draft.map((s, i) => (
            <StepBlock key={s.id} s={s} i={i} last={i === draft.length - 1} kind={byType[s.type]} open={open === s.id}
              onToggle={() => setOpen(open === s.id ? null : s.id)} onSet={(k, v) => set(s.id, k, v)}
              onUp={() => move(i, -1)} onDown={() => move(i, 1)} onRemove={() => remove(s.id)} />
          ))}
        </Reorder.Group>

        <div className="space-y-3">
          <div className="rounded-lg border border-border p-3">
            <p className="mb-2 text-sm font-semibold text-foreground">Add a step</p>
            <div className="flex flex-wrap gap-1.5">
              {addable.map((c) => (
                <Button key={c.type} size="sm" variant="outline" className={cn("h-8 gap-1 border-l-4", TONE[c.type])} title={c.does}
                  onClick={() => insert({ id: newId(c.type), type: c.type, label: c.label, who: c.who, note: "" })}>
                  <Plus className="h-3.5 w-3.5" /> {c.label}
                </Button>
              ))}
              {!addable.length && <p className="text-xs text-muted-foreground">Every step is in the process.</p>}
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
            <p className="mb-1 font-medium text-foreground">Steps that change what Roy does</p>
            <p><b>Payment</b>: where it stands decides when a private patient pays. Emergencies, HMO and admitted patients are never held.</p>
            <p className="mt-1"><b>Pharmacy check</b>: a private patient's drugs are checked by the pharmacy before the cashier.</p>
            <p className="mt-1">The other steps show staff and the assistant how this hospital works.</p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {problem ? <p className="text-sm text-destructive">{problem}</p> : changed ? <p className="text-sm text-muted-foreground">Not saved yet.</p> : null}
        <div className="ml-auto flex flex-wrap gap-2">
          {proc.changed && <Button size="sm" variant="ghost" className="gap-1" disabled={saving} onClick={reset}><RotateCcw className="h-4 w-4" /> Back to Roy's default</Button>}
          {changed && <Button size="sm" variant="outline" className="gap-1" disabled={saving} onClick={() => setDraft(JSON.parse(savedJson))}><Undo2 className="h-4 w-4" /> Undo changes</Button>}
          <Button size="sm" disabled={!changed || !!problem || saving} onClick={save}>{saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save process</Button>
        </div>
      </div>
    </div>
  );
}

function StepBlock({ s, i, last, kind, open, onToggle, onSet, onUp, onDown, onRemove }: {
  s: WorkflowStep; i: number; last: boolean; kind?: WorkflowStepType; open: boolean; onToggle: () => void;
  onSet: (k: keyof WorkflowStep, v: string) => void; onUp: () => void; onDown: () => void; onRemove: () => void;
}) {
  const drag = useDragControls();
  return (
    <Reorder.Item value={s} dragListener={false} dragControls={drag} className="list-none" whileDrag={{ scale: 1.02, zIndex: 10 }}>
      <div className={cn("rounded-lg border border-l-4 border-border bg-card shadow-sm", TONE[s.type])}>
        <div className="flex items-center gap-2 p-2">
          <button type="button" className="cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted active:cursor-grabbing" aria-label={`Drag ${s.label}`}
            onPointerDown={(e) => drag.start(e)}><GripVertical className="h-4 w-4" /></button>
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">{i + 1}</span>
          <button type="button" className="min-w-0 flex-1 text-left" onClick={onToggle} aria-expanded={open}>
            <span className="block truncate text-sm font-medium text-foreground">{s.label}</span>
            <span className="block truncate text-xs text-muted-foreground">{s.who || "Anyone"}{s.type === "custom" ? " · our own step" : ""}</span>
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

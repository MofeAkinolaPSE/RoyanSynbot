/**
 * Daily inspections (8.2): rounds due today, the checklist itself (pass / fail / not applicable, with "before" photos
 * from the phone's camera), findings followed until fixed and checked (with "after" photos), history, and the set-up
 * of checklists and rounds. q&S requirement.txt s2 and s5.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, Camera, CheckCircle2, ClipboardCheck, ClipboardList, Loader2, Play, Plus, Trash2, Wrench, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { RaiseCapaButton } from "@/pages/CAPA";
import { RequestToFinanceButton } from "@/pages/FinanceRequests";

const MANAGE = ["admin", "quality_assurance"];
const d = (v?: string | null) => (v ? new Date(v.length <= 10 ? v + "T00:00:00" : v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const dt = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
const lagosToday = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10);

const invalidateAll = (qc: ReturnType<typeof useQueryClient>) => {
  for (const k of ["qi-today", "qi-inspection", "qi-findings", "qi-finding", "qi-history", "qi-rounds", "qi-checklists", "qa-dashboard", "qa-issues"])
    void qc.invalidateQueries({ queryKey: [k] });
};

/** Shrink a camera photo before upload: about 1600 px on the long side, JPEG. A 4 MB phone picture becomes ~300 KB. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.8));
    return blob ?? file;
  } catch {
    return file; // a format the browser cannot draw (e.g. HEIC outside Safari): send as taken
  }
}

function Photo({ id, onRemove }: { id: number; onRemove?: () => void }) {
  const q = useQuery({ queryKey: ["qi-photo", id], queryFn: () => api.qaInspections.photo(id), staleTime: Infinity });
  const url = useMemo(() => (q.data ? URL.createObjectURL(q.data) : null), [q.data]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const [big, setBig] = useState(false);
  return (
    <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-md border bg-muted">
      {url ? <img src={url} alt="" className="h-full w-full cursor-zoom-in object-cover" onClick={() => setBig(true)} />
        : <Loader2 className="m-auto mt-7 h-5 w-5 animate-spin text-muted-foreground" />}
      {onRemove && (
        <button className="absolute right-0.5 top-0.5 rounded-full bg-background/90 p-0.5" onClick={onRemove} aria-label="Remove photo">
          <X className="h-3 w-3" />
        </button>
      )}
      <Dialog open={big} onOpenChange={setBig}>
        <DialogContent className="max-w-4xl p-2">{url && <img src={url} alt="" className="max-h-[85vh] w-full object-contain" />}</DialogContent>
      </Dialog>
    </div>
  );
}

function PhotoButton({ onFile, busy, label = "Photo" }: { onFile: (f: File) => void; busy?: boolean; label?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept="image/*" capture="environment" className="hidden"
             onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
      <Button type="button" size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Camera className="mr-1 h-3.5 w-3.5" />} {label}
      </Button>
    </>
  );
}

function ScoreBadge({ score }: { score?: number | string | null }) {
  if (score == null) return <span className="text-muted-foreground">-</span>;
  const n = Number(score);
  return <span className={cn("font-medium tabular-nums", n >= 90 ? "text-green-700 dark:text-green-300" : n >= 75 ? "text-amber-700 dark:text-amber-300" : "text-red-700 dark:text-red-300")}>{n}%</span>;
}

// ---------------------------------------------------------------------------
// The inspection itself
// ---------------------------------------------------------------------------

function InspectionSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["qi-inspection", id], queryFn: () => api.qaInspections.get(id!), enabled: !!id });
  const ins = q.data;
  const [answers, setAnswers] = useState<Record<string, { result: string | null; comment: string }>>({});
  const [notes, setNotes] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const shown = useRef("");
  const rev = useRef(0);          // goes up with every answer: a save only settles what it carried
  useEffect(() => {
    if (!ins) return;
    // the same inspection read again never replaces answers still being saved
    const same = shown.current === `${ins.id}:${ins.status}`;
    if (same && dirty) return;
    shown.current = `${ins.id}:${ins.status}`;
    setAnswers(Object.fromEntries(ins.results.map((r: any) => [r.id, { result: r.result, comment: r.comment ?? "" }])));
    setNotes(ins.notes ?? "");
    setDirty(false);
  }, [ins?.id, ins?.status, ins?.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const editable = !!ins?.can_edit;
  const payload = () => ({ results: Object.entries(answers).map(([iid, a]) => ({ id: iid, ...a })), notes });
  // Closed and opened again, a half-done inspection used to come back blank, and the next answer then saved the blanks
  // over it; closed at once, the last answers were lost (quality, 21 Dec 2026). What is saved is now also what is shown.
  type Saving = { id: string; rev: number; body: ReturnType<typeof payload> };
  const save = useMutation({
    mutationFn: (v: Saving) => api.qaInspections.save(v.id, v.body),
    onMutate: (v) => {
      const by = Object.fromEntries(v.body.results.map((r) => [r.id, r]));
      qc.setQueryData(["qi-inspection", v.id], (old: any) => old && { ...old, notes: v.body.notes, results: old.results.map((r: any) => ({ ...r, ...by[r.id] })) });
    },
    onSuccess: (_r, v) => {
      if (rev.current === v.rev) setDirty(false);
      for (const k of ["qi-today", "qi-checklists"]) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: any) => { if (!/has been submitted/.test(e?.message ?? "")) toast.error("Not saved", { description: e?.message }); },
  });
  const saveNow = () => save.mutate({ id: id!, rev: rev.current, body: payload() });
  const close = () => { if (dirty && editable) saveNow(); onClose(); };
  // autosave: a phone can lock or lose signal half-way round the ward
  useEffect(() => {
    if (!dirty || !editable) return;
    const t = setTimeout(saveNow, 1500);
    return () => clearTimeout(t);
  }, [answers, notes, dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = useMutation({
    mutationFn: () => api.qaInspections.submit(id!, payload()),
    onMutate: () => setDirty(false),                 // submitting carries every answer: nothing left to save after it
    onSuccess: (r: any) => {
      toast.success(`${r.ref} submitted: ${r.score ?? "-"}%`, { description: r.failed ? `${r.failed} finding(s) raised${r.critical_failed ? `, ${r.critical_failed} on safety items` : ""}` : "Everything passed" });
      invalidateAll(qc);
    },
    onError: (e: any) => { setDirty(true); toast.error("Not submitted", { description: e?.message }); },
  });
  const discard = useMutation({
    mutationFn: () => api.qaInspections.discard(id!),
    onSuccess: () => { toast.success("Draft discarded"); invalidateAll(qc); onClose(); },
    onError: (e: any) => toast.error("Not discarded", { description: e?.message }),
  });
  const upload = async (itemId: string, f: File) => {
    setBusyItem(itemId);
    try {
      await api.qaInspections.uploadPhoto(id!, await shrink(f), { item_id: itemId, stage: "before" });
      void qc.invalidateQueries({ queryKey: ["qi-inspection", id] });
    } catch (e: any) { toast.error("Photo not saved", { description: e?.message }); }
    setBusyItem(null);
  };
  const removePhoto = async (pid: number) => {
    try { await api.qaInspections.deletePhoto(pid); void qc.invalidateQueries({ queryKey: ["qi-inspection", id] }); }
    catch (e: any) { toast.error("Not removed", { description: e?.message }); }
  };
  const set = (iid: string, patch: Partial<{ result: string | null; comment: string }>) => {
    rev.current += 1;
    setAnswers((a) => ({ ...a, [iid]: { ...a[iid], ...patch } }));
    setDirty(true);
  };
  const sections = useMemo(() => {
    const out: [string, any[]][] = [];
    for (const r of ins?.results ?? []) {
      const s = r.section || "General";
      const last = out[out.length - 1];
      if (last && last[0] === s) last[1].push(r); else out.push([s, [r]]);
    }
    return out;
  }, [ins?.results]);
  const answered = Object.values(answers).filter((a) => a.result).length;
  const total = ins?.results?.length ?? 0;
  const photosFor = (itemId: string, stage = "before") => (ins?.photos ?? []).filter((p: any) => p.item_id === itemId && p.stage === stage);
  const findingFor = (itemId: string) => (ins?.findings ?? []).find((f: any) => f.item_id === itemId);

  return (
    <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && close()} icon={ClipboardCheck}
                 title={ins ? `${ins.checklist_name}: ${ins.area}` : "Inspection"}
                 description={ins ? (ins.status === "draft" ? `In progress · ${ins.inspector_name} · ${d(ins.inspected_on)}` : `${ins.ref} · ${ins.inspector_name} · submitted ${dt(ins.submitted_at)}`) : undefined}
                 footer={editable ? (
                   <div className="flex w-full flex-wrap items-center justify-between gap-2">
                     <span className="text-sm text-muted-foreground">{answered} of {total} answered{save.isPending ? " · saving…" : dirty ? "" : " · saved"}</span>
                     <div className="flex gap-2">
                       <Button variant="ghost" disabled={discard.isPending} onClick={() => { if (confirm("Discard this draft? The answers and photos are deleted.")) { setDirty(false); discard.mutate(); } }}>Discard</Button>
                       <Button disabled={submit.isPending} onClick={() => answered < total ? toast.error(`${total - answered} item${total - answered === 1 ? " is" : "s are"} not answered yet`, { description: "Press Pass, Fail or N/A on each, or Mark the rest as passed. Then submit." }) : submit.mutate()}>
                         {submit.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Submit inspection
                       </Button>
                     </div>
                   </div>
                 ) : undefined}>
      {q.isLoading || !ins ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <>
          {ins.status === "submitted" && (
            <div className="flex flex-wrap gap-4 rounded-md border p-3 text-sm">
              <span>Score <ScoreBadge score={ins.score} /></span>
              <span>{ins.passed} passed</span><span>{ins.failed} failed{ins.critical_failed ? ` (${ins.critical_failed} safety)` : ""}</span>
              <span>{ins.not_applicable} not applicable</span>
            </div>
          )}
          {ins.status === "draft" && !editable && <p className="text-sm text-muted-foreground">This inspection is being done by {ins.inspector_name}.</p>}
          {editable && answered < total && (
            <div className="flex justify-end">
              <Button size="sm" variant="outline" onClick={() => { for (const r of ins.results) if (!answers[r.id]?.result) set(r.id, { result: "pass" }); }}>
                Mark the rest as passed
              </Button>
            </div>
          )}
          {sections.map(([section, items]) => (
            <div key={section} className="space-y-2">
              <h3 className="text-sm font-semibold">{section}</h3>
              {items.map((it: any) => {
                const a = answers[it.id] ?? { result: it.result, comment: it.comment ?? "" };
                const f = findingFor(it.id);
                return (
                  <div key={it.id} className={cn("rounded-md border p-3", a.result === "fail" && "border-red-500/40 bg-red-500/5")}>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <p className="text-sm">{it.text} {it.critical && <Badge variant="outline" className="ml-1 border-red-500/50 text-[10px] text-red-700 dark:text-red-300">Safety</Badge>}</p>
                      {editable ? (
                        <div className="flex shrink-0 gap-1">
                          {([["pass", "Pass"], ["fail", "Fail"], ["na", "N/A"]] as const).map(([k, label]) => (
                            <Button key={k} type="button" size="sm" variant={a.result === k ? "default" : "outline"}
                                    className={cn("h-9 w-16", a.result === k && k === "fail" && "bg-red-600 hover:bg-red-700", a.result === k && k === "pass" && "bg-green-700 hover:bg-green-800")}
                                    onClick={() => set(it.id, { result: a.result === k ? null : k })}>{label}</Button>
                          ))}
                        </div>
                      ) : (
                        <span className={cn("shrink-0 text-sm font-medium", a.result === "fail" ? "text-red-700 dark:text-red-300" : a.result === "pass" ? "text-green-700 dark:text-green-300" : "text-muted-foreground")}>
                          {a.result === "pass" ? "Pass" : a.result === "fail" ? "Fail" : a.result === "na" ? "N/A" : "Not answered"}
                        </span>
                      )}
                    </div>
                    {(a.result === "fail" || (editable && a.comment) || (!editable && a.comment)) && (
                      editable ? (
                        <Input className="mt-2" placeholder={a.result === "fail" ? "What is wrong? (required)" : "Comment"} value={a.comment}
                               onChange={(e) => set(it.id, { comment: e.target.value })} />
                      ) : <p className="mt-1 text-sm text-muted-foreground">{a.comment}</p>
                    )}
                    {(editable && a.result === "fail") || photosFor(it.id).length ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {photosFor(it.id).map((p: any) => <Photo key={p.id} id={p.id} onRemove={editable ? () => removePhoto(p.id) : undefined} />)}
                        {editable && <PhotoButton busy={busyItem === it.id} onFile={(file) => upload(it.id, file)} label="Before photo" />}
                      </div>
                    ) : null}
                    {f && (
                      <p className="mt-2 text-xs text-muted-foreground">Finding: {f.status_label}{f.assigned_to ? ` · ${f.assigned_to}` : ""} · due {d(f.due_on)}{f.overdue ? " (overdue)" : ""}</p>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">General notes</h3>
            {editable ? <Textarea rows={3} value={notes} onChange={(e) => { rev.current += 1; setNotes(e.target.value); setDirty(true); }} placeholder="Anything else seen on the round" />
              : <p className="whitespace-pre-wrap text-sm text-muted-foreground">{ins.notes || "None"}</p>}
          </div>
        </>
      )}
    </DetailSheet>
  );
}

// ---------------------------------------------------------------------------
// One finding
// ---------------------------------------------------------------------------

function FindingSheet({ id, onClose, manager, onInspection }: { id: string | null; onClose: () => void; manager: boolean; onInspection: (id: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["qi-finding", id], queryFn: () => api.qaInspections.finding(id!), enabled: !!id });
  const f = q.data;
  const [mode, setMode] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setMode(null); setForm({}); }, [id]);
  const act = useMutation({
    mutationFn: (body: Record<string, any>) => api.qaInspections.updateFinding(id!, body),
    onSuccess: () => { toast.success("Saved"); setMode(null); setForm({}); invalidateAll(qc); },
    onError: (e: any) => toast.error("Not saved", { description: e?.message }),
  });
  const after = async (file: File) => {
    setBusy(true);
    try {
      await api.qaInspections.uploadPhoto(f.inspection_id, await shrink(file), { stage: "after", finding_id: f.id });
      void qc.invalidateQueries({ queryKey: ["qi-finding", id] });
    } catch (e: any) { toast.error("Photo not saved", { description: e?.message }); }
    setBusy(false);
  };
  const removePhoto = async (pid: number) => {
    try { await api.qaInspections.deletePhoto(pid); void qc.invalidateQueries({ queryKey: ["qi-finding", id] }); }
    catch (e: any) { toast.error("Not removed", { description: e?.message }); }
  };
  const before = (f?.photos ?? []).filter((p: any) => p.stage === "before");
  const afterP = (f?.photos ?? []).filter((p: any) => p.stage === "after");
  return (
    <DetailSheet open={!!id} onOpenChange={(o) => !o && onClose()} icon={Wrench} title="Inspection finding"
                 description={f ? `${f.area} · ${f.checklist_name} · ${f.inspection_ref ?? ""} · ${d(f.inspected_on)}` : undefined}>
      {q.isLoading || !f ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{f.status_label}</Badge>
            <Badge variant="outline" className={cn("capitalize", f.severity === "high" && "border-red-500/50 text-red-700 dark:text-red-300")}>{f.severity}{f.critical ? " · safety item" : ""}</Badge>
            {f.overdue && <Badge variant="outline" className="border-red-500/50 text-red-700 dark:text-red-300">Overdue</Badge>}
            <RaiseCapaButton kind="finding" id={f.id} className="ml-auto h-7 text-xs" />
            <RequestToFinanceButton sourceType="finding" sourceId={f.id} className="h-7 text-xs" />
          </div>
          <Card><CardContent className="space-y-1 pt-4 text-sm">
            <p className="font-medium">{f.item_text}</p>
            <p className="text-muted-foreground">{f.comment}</p>
            <p className="text-xs text-muted-foreground">Found by {f.inspector_name} · {f.assigned_to ? `with ${f.assigned_to}` : "not assigned"} · due {d(f.due_on)}</p>
            {f.fix_note && <p className="border-t pt-2"><span className="font-medium">Fixed: </span>{f.fix_note} <span className="text-xs text-muted-foreground">({f.fixed_by}, {dt(f.fixed_at)})</span></p>}
            {f.verified_by && <p className="text-xs text-muted-foreground">Checked by {f.verified_by}, {dt(f.verified_at)}</p>}
          </CardContent></Card>
          <div className="grid gap-4 sm:grid-cols-2">
            <div><h3 className="mb-2 text-sm font-semibold">Before</h3>
              <div className="flex flex-wrap gap-2">{before.length ? before.map((p: any) => <Photo key={p.id} id={p.id} />) : <span className="text-sm text-muted-foreground">No photo taken</span>}</div></div>
            <div><h3 className="mb-2 text-sm font-semibold">After</h3>
              <div className="flex flex-wrap items-center gap-2">
                {afterP.map((p: any) => <Photo key={p.id} id={p.id} onRemove={f.status !== "verified" ? () => removePhoto(p.id) : undefined} />)}
                {f.status !== "verified" && <PhotoButton busy={busy} onFile={after} label="After photo" />}
              </div></div>
          </div>
          <div className="flex flex-wrap gap-2">
            {f.status === "open" && <Button size="sm" variant={mode === "assign" ? "default" : "outline"} onClick={() => { setMode("assign"); setForm({ assigned_to: f.assigned_to ?? "", due_on: f.due_on ?? "" }); }}>Assign</Button>}
            {f.status === "open" && <Button size="sm" variant={mode === "fix" ? "default" : "outline"} onClick={() => { setMode("fix"); setForm({}); }}>Mark as fixed</Button>}
            {f.status === "fixed" && manager && <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ action: "verify" })}><CheckCircle2 className="mr-1 h-4 w-4" />Checked - close it</Button>}
            {f.status !== "open" && manager && <Button size="sm" variant={mode === "reopen" ? "default" : "outline"} onClick={() => { setMode("reopen"); setForm({}); }}>Not fixed - reopen</Button>}
            <Button size="sm" variant={mode === "note" ? "default" : "outline"} onClick={() => { setMode("note"); setForm({}); }}>Add a note</Button>
            <Button size="sm" variant="ghost" onClick={() => onInspection(String(f.inspection_id))}>Open the inspection</Button>
          </div>
          {mode && (
            <Card><CardContent className="space-y-3 pt-4">
              {mode === "assign" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1"><label className="text-xs text-muted-foreground">Who will fix it</label>
                    <Input value={form.assigned_to ?? ""} onChange={(e) => setForm({ ...form, assigned_to: e.target.value })} placeholder="e.g. Maintenance - Mr Ade" /></div>
                  <div className="space-y-1"><label className="text-xs text-muted-foreground">Fix by</label>
                    <Input type="date" value={form.due_on ?? ""} onChange={(e) => setForm({ ...form, due_on: e.target.value })} /></div>
                </div>
              ) : (
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">{mode === "fix" ? "What was done to put it right (add an after photo above)" : mode === "reopen" ? "Why the fix is not good enough" : "Note"}</label>
                  <Textarea rows={3} value={form.note ?? ""} onChange={(e) => setForm({ ...form, note: e.target.value })} />
                </div>
              )}
              <div className="flex gap-2">
                <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ action: mode, ...form })}>{act.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save</Button>
                <Button size="sm" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
              </div>
            </CardContent></Card>
          )}
          <div>
            <h3 className="mb-2 text-sm font-semibold">Trail</h3>
            <ol className="space-y-2 border-l pl-4 text-sm">
              <li><span className="font-medium">Found</span> <span className="text-muted-foreground">by {f.inspector_name}, {dt(f.created_at)}</span></li>
              {(f.events ?? []).map((e: any, i: number) => (
                <li key={i}><span className="font-medium capitalize">{e.action}</span> <span className="text-muted-foreground">by {e.by_name || "-"}, {dt(e.at)}</span>
                  {e.note && <p className="whitespace-pre-wrap text-muted-foreground">{e.note}</p>}</li>
              ))}
            </ol>
          </div>
        </>
      )}
    </DetailSheet>
  );
}

// ---------------------------------------------------------------------------
// Start an inspection that is not on a round
// ---------------------------------------------------------------------------

function StartDialog({ open, checklistId, manager, onClose, onStarted }: { open: boolean; checklistId?: string; manager: boolean; onClose: () => void; onStarted: (id: string) => void }) {
  const ks = useQuery({ queryKey: ["qi-checklists"], queryFn: () => api.qaInspections.checklists(), enabled: open });
  const ar = useQuery({ queryKey: ["qi-areas"], queryFn: () => api.qaInspections.areas(), enabled: open, staleTime: 600_000 });
  const [f, setF] = useState<{ checklist_id: string; area: string; department: string }>({ checklist_id: "", area: "", department: "" });
  const [repeat, setRepeat] = useState("once");
  useEffect(() => { if (!open) return; setF({ checklist_id: checklistId ?? "", area: "", department: "" }); setRepeat("once"); }, [open, checklistId]);
  const qc = useQueryClient();
  const go = useMutation({
    mutationFn: () => api.qaInspections.start({ checklist_id: Number(f.checklist_id), area: f.area, department: f.department || undefined, repeat: repeat === "once" ? undefined : repeat }),
    onSuccess: (r: any) => { invalidateAll(qc); onClose(); onStarted(String(r.id)); },
    onError: (e: any) => toast.error("Not started", { description: e?.message }),
  });
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Start an inspection</DialogTitle>
          <DialogDescription>For a spot check or an area that has no round. Rounds that are due are listed on the Today tab.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1"><label className="text-xs text-muted-foreground">Checklist</label>
            <Select value={f.checklist_id || undefined} onValueChange={(v) => setF({ ...f, checklist_id: v })}>
              <SelectTrigger><SelectValue placeholder="Choose a checklist" /></SelectTrigger>
              <SelectContent>{(ks.data?.checklists ?? []).map((k: any) => <SelectItem key={k.id} value={String(k.id)}>{k.name}</SelectItem>)}</SelectContent>
            </Select></div>
          <div className="space-y-1"><label className="text-xs text-muted-foreground">Where</label>
            <Input list="qi-areas" value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} placeholder="Ward, toilet or department, e.g. Ground Floor ward, OPD female toilet" />
            <datalist id="qi-areas">{(ar.data?.areas ?? []).map((a: string) => <option key={a} value={a} />)}</datalist></div>
          <div className="space-y-1"><label className="text-xs text-muted-foreground">Department responsible (optional)</label>
            <Select value={f.department || undefined} onValueChange={(v) => setF({ ...f, department: v })}>
              <SelectTrigger><SelectValue placeholder="Choose a department" /></SelectTrigger>
              <SelectContent>{(ar.data?.departments ?? []).map((x: string) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
            </Select></div>
          {manager && <div className="space-y-1"><label className="text-xs text-muted-foreground">Is this place inspected regularly?</label>
            <Select value={repeat} onValueChange={setRepeat}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="once">No, only this once</SelectItem><SelectItem value="daily">Yes, every day (adds a round)</SelectItem>
                <SelectItem value="weekly">Yes, every week (adds a round)</SelectItem><SelectItem value="monthly">Yes, every month (adds a round)</SelectItem></SelectContent>
            </Select></div>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={go.isPending} onClick={() => !f.checklist_id ? toast.error("Choose a checklist first") : !f.area.trim() ? toast.error("Write where you are inspecting") : go.mutate()}>{go.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Start</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Set-up: rounds and checklists (QA and admin)
// ---------------------------------------------------------------------------

function ChecklistEditor({ checklist, onClose, onInspect }: { checklist: any | null; onClose: () => void; onInspect: (checklistId: string) => void }) {
  const qc = useQueryClient();
  const isNew = checklist && !checklist.id;
  const [name, setName] = useState("");
  const [areaType, setAreaType] = useState("department");
  const [desc, setDesc] = useState("");
  const [items, setItems] = useState<any[]>([]);
  const [active, setActive] = useState(true);
  useEffect(() => {
    if (!checklist) return;
    setName(checklist.name ?? ""); setAreaType(checklist.area_type ?? "department"); setDesc(checklist.description ?? "");
    setItems((checklist.items ?? []).map((i: any) => ({ ...i }))); setActive(checklist.active ?? true);
  }, [checklist]);
  const save = useMutation({
    mutationFn: () => api.qaInspections.saveChecklist(checklist?.id ?? null, { name, area_type: areaType, description: desc, items, active }),
    onSuccess: () => { toast.success("Questions saved", { description: "This is not an inspection. To do one, press Inspect beside the checklist." }); invalidateAll(qc); onClose(); },
    onError: (e: any) => toast.error("Not saved", { description: e?.message }),
  });
  const upd = (i: number, p: any) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const move = (i: number, by: number) => setItems((xs) => { const ys = [...xs]; const [x] = ys.splice(i, 1); ys.splice(i + by, 0, x); return ys; });
  return (
    <DetailSheet size="wide" open={!!checklist} onOpenChange={(o) => !o && onClose()} icon={ClipboardList} title={isNew ? "New checklist" : `Edit the questions: ${checklist?.name ?? ""}`}
                 description="Changes apply to inspections started from now on; past inspections keep the questions they were asked."
                 footer={<div className="flex gap-2"><Button variant="outline" onClick={onClose}>Cancel</Button>
                   <Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save the questions</Button></div>}>
      {/* taken for the inspection itself, and every Safety box ticked as an answer (client, 21 Dec 2026) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
        <span>Here you change the questions only. Nothing on this page counts as an inspection.</span>
        {!isNew && checklist?.active && <Button size="sm" onClick={() => { onClose(); onInspect(String(checklist.id)); }}><Play className="mr-1 h-4 w-4" />Do an inspection</Button>}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1 sm:col-span-2"><label className="text-xs text-muted-foreground">Name</label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="space-y-1"><label className="text-xs text-muted-foreground">For</label>
          <Select value={areaType} onValueChange={setAreaType}><SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries({ ward: "Ward", toilet: "Toilet / washroom", department: "Department", theatre: "Theatre", any: "Any area" }).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
          </Select></div>
        <div className="space-y-1 sm:col-span-3"><label className="text-xs text-muted-foreground">Description</label><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
      </div>
      <Table>
        <TableHeader><TableRow><TableHead className="w-40">Section</TableHead><TableHead>Item</TableHead><TableHead className="w-28">Safety item?</TableHead><TableHead className="w-28" /></TableRow></TableHeader>
        <TableBody>
          {items.map((it, i) => (
            <TableRow key={i}>
              <TableCell><Input className="h-8" value={it.section} onChange={(e) => upd(i, { section: e.target.value })} /></TableCell>
              <TableCell><Input className="h-8" value={it.text} onChange={(e) => upd(i, { text: e.target.value })} /></TableCell>
              <TableCell><input type="checkbox" checked={!!it.critical} onChange={(e) => upd(i, { critical: e.target.checked })} aria-label="Safety item" /></TableCell>
              <TableCell className="whitespace-nowrap">
                <Button size="icon" variant="ghost" className="h-7 w-7" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                <Button size="icon" variant="ghost" className="h-7 w-7" disabled={i === items.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="outline" onClick={() => setItems((xs) => [...xs, { section: xs[xs.length - 1]?.section ?? "General", text: "", critical: false }])}><Plus className="mr-1 h-4 w-4" />Add an item</Button>
        {!isNew && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />In use</label>}
      </div>
      <p className="text-xs text-muted-foreground">A safety item that fails becomes a high-priority finding, due the next day, and management is told.</p>
    </DetailSheet>
  );
}

function Setup({ onInspect, onStartRound }: { onInspect: (checklistId: string) => void; onStartRound: (roundId: number) => void }) {
  const qc = useQueryClient();
  const rq = useQuery({ queryKey: ["qi-rounds", "all"], queryFn: () => api.qaInspections.rounds(true) });
  const kq = useQuery({ queryKey: ["qi-checklists", "all"], queryFn: () => api.qaInspections.checklists(true) });
  const ar = useQuery({ queryKey: ["qi-areas"], queryFn: () => api.qaInspections.areas(), staleTime: 600_000 });
  const [nr, setNr] = useState({ checklist_id: "", area: "", department: "", frequency: "daily" });
  const [edit, setEdit] = useState<any | null>(null);
  const add = useMutation({
    mutationFn: () => api.qaInspections.addRound({ ...nr, checklist_id: Number(nr.checklist_id) }),
    onSuccess: () => { toast.success("Round added"); setNr({ ...nr, area: "" }); invalidateAll(qc); },
    onError: (e: any) => toast.error("Not added", { description: e?.message }),
  });
  const upd = useMutation({
    mutationFn: ({ id, p }: { id: number; p: any }) => api.qaInspections.updateRound(id, p),
    onSuccess: () => invalidateAll(qc), onError: (e: any) => toast.error("Not saved", { description: e?.message }),
  });
  const ks = (kq.data?.checklists ?? []) as any[];
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Inspection rounds</CardTitle>
          <p className="text-sm text-muted-foreground">Which checklist is done where, and how often. A round with no inspection in its period shows as due on the Today tab and on the QA dashboard.</p></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 md:grid-cols-[2fr_2fr_2fr_1fr_auto]">
            <Select value={nr.checklist_id || undefined} onValueChange={(v) => setNr({ ...nr, checklist_id: v })}>
              <SelectTrigger><SelectValue placeholder="Checklist" /></SelectTrigger>
              <SelectContent>{ks.filter((k) => k.active).map((k) => <SelectItem key={k.id} value={String(k.id)}>{k.name}</SelectItem>)}</SelectContent>
            </Select>
            <Input list="qi-areas-setup" placeholder="Where (e.g. Ground Floor ward)" value={nr.area} onChange={(e) => setNr({ ...nr, area: e.target.value })} />
            <datalist id="qi-areas-setup">{(ar.data?.areas ?? []).map((a: string) => <option key={a} value={a} />)}</datalist>
            <Select value={nr.department || undefined} onValueChange={(v) => setNr({ ...nr, department: v })}>
              <SelectTrigger><SelectValue placeholder="Department responsible" /></SelectTrigger>
              <SelectContent>{(ar.data?.departments ?? []).map((x: string) => <SelectItem key={x} value={x}>{x}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={nr.frequency} onValueChange={(v) => setNr({ ...nr, frequency: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="daily">Daily</SelectItem><SelectItem value="weekly">Weekly</SelectItem><SelectItem value="monthly">Monthly</SelectItem></SelectContent>
            </Select>
            <Button disabled={add.isPending} onClick={() => !nr.checklist_id ? toast.error("Choose a checklist first") : !nr.area.trim() ? toast.error("Write where, for example Ground Floor ward") : add.mutate()}><Plus className="mr-1 h-4 w-4" />Add round</Button>
          </div>
          {(rq.data?.rounds ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No rounds yet. Add one for each ward, toilet block and department to be inspected.</p> : (
            <Table>
              <TableHeader><TableRow><TableHead>Where</TableHead><TableHead>Checklist</TableHead><TableHead>Department</TableHead><TableHead>How often</TableHead>
                <TableHead>Last inspected</TableHead><TableHead>Next due</TableHead><TableHead>In use</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {(rq.data?.rounds ?? []).map((r: any) => (
                  <TableRow key={r.id} className={cn(!r.active && "opacity-50")}>
                    <TableCell className="font-medium">{r.area}</TableCell>
                    <TableCell className="text-sm">{r.checklist}</TableCell>
                    <TableCell className="text-sm">{r.department || "-"}</TableCell>
                    <TableCell>
                      <Select value={r.frequency} onValueChange={(v) => upd.mutate({ id: r.id, p: { frequency: v } })}>
                        <SelectTrigger className="h-8 w-28"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="daily">Daily</SelectItem><SelectItem value="weekly">Weekly</SelectItem><SelectItem value="monthly">Monthly</SelectItem></SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="text-sm">{r.last_on ? <>{d(r.last_on)} · <ScoreBadge score={r.last_score} /></> : "Never"}</TableCell>
                    <TableCell className={cn("text-sm", r.overdue && "font-medium text-red-700 dark:text-red-300")}>{r.active ? (r.done ? d(r.due_on) : r.overdue ? `Overdue since ${d(r.due_on)}` : "Today") : "-"}</TableCell>
                    <TableCell><input type="checkbox" checked={r.active} onChange={(e) => upd.mutate({ id: r.id, p: { active: e.target.checked } })} aria-label="In use" /></TableCell>
                    <TableCell className="text-right">{r.active && <Button size="sm" onClick={() => onStartRound(r.id)}><Play className="mr-1 h-3.5 w-3.5" />Inspect</Button>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><div className="flex items-center justify-between"><CardTitle className="text-base">Checklists</CardTitle>
          <Button size="sm" variant="outline" onClick={() => setEdit({ name: "", area_type: "department", items: [{ section: "General", text: "", critical: false }] })}><Plus className="mr-1 h-4 w-4" />New checklist</Button></div></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Checklist</TableHead><TableHead className="text-right">Items</TableHead><TableHead className="text-right">Safety items</TableHead>
              <TableHead className="text-right">Rounds</TableHead><TableHead className="text-right">Inspections</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {ks.map((k) => (
                <TableRow key={k.id} className={cn(k.active && "cursor-pointer", !k.active && "opacity-50")} onClick={() => k.active && onInspect(String(k.id))}>
                  <TableCell><span className="font-medium">{k.name}</span><div className="text-xs text-muted-foreground">{k.description}</div></TableCell>
                  <TableCell className="text-right tabular-nums">{k.items.length}</TableCell>
                  <TableCell className="text-right tabular-nums">{k.items.filter((i: any) => i.critical).length}</TableCell>
                  <TableCell className="text-right tabular-nums">{k.rounds}</TableCell>
                  <TableCell className="text-right tabular-nums">{k.inspections}{k.in_progress ? <div className="whitespace-nowrap text-xs text-amber-700 dark:text-amber-300">{k.in_progress} not submitted yet</div> : null}</TableCell>
                  <TableCell className="whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                    {k.active ? <Button size="sm" onClick={() => onInspect(String(k.id))}><Play className="mr-1 h-3.5 w-3.5" />Inspect</Button> : <span className="text-sm text-muted-foreground">Stopped</span>}
                    <Button size="sm" variant="outline" className="ml-2" onClick={() => setEdit(k)}>Edit questions</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <ChecklistEditor checklist={edit} onClose={() => setEdit(null)} onInspect={onInspect} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export default function Inspections() {
  const { roles } = useAuth();
  const manager = (roles ?? []).some((r: string) => MANAGE.includes(r));
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "today";
  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };
  const [startOpen, setStartOpen] = useState(false);
  const [startWith, setStartWith] = useState<string | undefined>();   // the checklist Inspect was pressed on
  const [fStatus, setFStatus] = useState("open");
  const [fSearch, setFSearch] = useState("");
  const [from, setFrom] = useState(() => new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10));
  const [to, setTo] = useState(lagosToday());

  const tq = useQuery({ queryKey: ["qi-today"], queryFn: () => api.qaInspections.today(), refetchInterval: 120_000 });
  const fq = useQuery({ queryKey: ["qi-findings", fStatus, fSearch], queryFn: () => api.qaInspections.findings({ status: fStatus, search: fSearch }), enabled: tab === "findings" });
  const hq = useQuery({ queryKey: ["qi-history", from, to], queryFn: () => api.qaInspections.list({ from, to }), enabled: tab === "history" });
  const start = useMutation({
    mutationFn: (roundId: number) => api.qaInspections.start({ round_id: roundId }),
    onSuccess: (r: any) => { invalidateAll(qc); setParam("inspection", String(r.id)); },
    onError: (e: any) => toast.error("Not started", { description: e?.message }),
  });
  const t = tq.data;
  const counts = fq.data?.counts ?? {};

  return (
    <div className="space-y-6 p-4 md:p-6">
      <PageHeader icon={ClipboardCheck} title="Inspections"
                  subtitle="Daily ward, toilet and department inspections against standard checklists, with photos, and every finding followed until it is fixed"
                  actions={<Button onClick={() => { setStartWith(undefined); setStartOpen(true); }}><Play className="mr-1 h-4 w-4" />Start an inspection</Button>} />

      {t && (
        <KpiStrip tourId="inspections-kpis" items={[
          { label: "Due now", value: t.due.length, icon: ClipboardList, tone: t.due.some((r: any) => r.overdue) ? "danger" : t.due.length ? "warning" : "success",
            sub: t.rounds ? `${t.due.filter((r: any) => r.overdue).length} overdue · ${t.rounds} round(s) set up` : "No rounds set up yet", onClick: () => setParam("tab", "today") },
          { label: "Done today", value: t.done.length, icon: CheckCircle2, tone: "success",
            sub: t.done.length ? `${t.done.reduce((a: number, r: any) => a + (r.failed ?? 0), 0)} finding(s) raised` : "None yet" },
          { label: "Open findings", value: t.findings.open, icon: AlertTriangle, tone: t.findings.overdue ? "danger" : t.findings.open ? "warning" : "success",
            sub: `${t.findings.overdue} overdue`, onClick: () => { setFStatus("open"); setParam("tab", "findings"); } },
          { label: "Fixed, to check", value: t.findings.to_verify, icon: Wrench, sub: "QA checks each fix",
            onClick: () => { setFStatus("fixed"); setParam("tab", "findings"); } },
        ]} />
      )}

      <Tabs value={tab} onValueChange={(v) => setParam("tab", v)}>
        <TabsList data-tour-id="inspections-tabs">
          <TabsTrigger value="today">Today</TabsTrigger>
          <TabsTrigger value="findings">Findings</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          {manager && <TabsTrigger value="setup">Rounds and checklists</TabsTrigger>}
        </TabsList>

        <TabsContent value="today" className="mt-4 space-y-4">
          {tq.isLoading || !t ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
            <>
              {t.drafts.length > 0 && (
                <Card><CardHeader className="pb-2"><CardTitle className="text-base">In progress</CardTitle></CardHeader>
                  <CardContent className="space-y-2">
                    {t.drafts.map((r: any) => (
                      <div key={r.id} className="flex items-center justify-between gap-3 rounded-md border p-3">
                        <div className="min-w-0"><p className="font-medium">{r.area}</p>
                          <p className="text-xs text-muted-foreground">{r.checklist_name} · {r.inspector_name} · {r.answered} of {r.items} answered · {d(r.inspected_on)}</p></div>
                        <Button size="sm" onClick={() => setParam("inspection", String(r.id))}>Continue</Button>
                      </div>
                    ))}
                  </CardContent></Card>
              )}
              <Card><CardHeader className="pb-2"><CardTitle className="text-base">Due now</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  {t.due.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t.rounds ? "Every round is done for now." : manager ? "No rounds are set up yet. Add them on the Rounds and checklists tab: one for each ward, toilet block and department to inspect." : "No rounds are set up yet - quality assurance adds them."}</p>
                  ) : t.due.map((r: any) => (
                    <div key={r.id} className={cn("flex items-center justify-between gap-3 rounded-md border p-3", r.overdue && "border-red-500/40")}>
                      <div className="min-w-0">
                        <p className="font-medium">{r.area}</p>
                        <p className="text-xs text-muted-foreground">{r.checklist} · {r.frequency_label}{r.department ? ` · ${r.department}` : ""} · {r.last_on ? `last ${d(r.last_on)}` : "never inspected"}
                          {r.overdue && <span className="font-medium text-red-700 dark:text-red-300"> · overdue</span>}</p>
                      </div>
                      <Button size="sm" disabled={start.isPending} onClick={() => (r.draft_id ? setParam("inspection", String(r.draft_id)) : start.mutate(r.id))}>
                        {r.draft_id ? "Continue" : "Start"}
                      </Button>
                    </div>
                  ))}
                </CardContent></Card>
              <Card><CardHeader className="pb-2"><CardTitle className="text-base">Done today</CardTitle></CardHeader>
                <CardContent>
                  {t.done.length === 0 ? <p className="text-sm text-muted-foreground">No inspection submitted today yet.</p> : (
                    <Table><TableHeader><TableRow><TableHead>Where</TableHead><TableHead>Checklist</TableHead><TableHead>By</TableHead><TableHead className="text-right">Score</TableHead><TableHead className="text-right">Findings</TableHead></TableRow></TableHeader>
                      <TableBody>{t.done.map((r: any) => (
                        <TableRow key={r.id} className="cursor-pointer" onClick={() => setParam("inspection", String(r.id))}>
                          <TableCell className="font-medium">{r.area}</TableCell><TableCell className="text-sm">{r.checklist_name}</TableCell>
                          <TableCell className="text-sm">{r.inspector_name}</TableCell><TableCell className="text-right"><ScoreBadge score={r.score} /></TableCell>
                          <TableCell className="text-right tabular-nums">{r.failed || "-"}{r.critical_failed ? ` (${r.critical_failed} safety)` : ""}</TableCell>
                        </TableRow>))}</TableBody></Table>
                  )}
                </CardContent></Card>
            </>
          )}
        </TabsContent>

        <TabsContent value="findings" className="mt-4">
          <Card>
            <CardHeader className="pb-2">
              <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                <CardTitle className="text-base">Findings</CardTitle>
                <div className="flex flex-wrap items-center gap-1">
                  {([["open", "Not closed", (counts.open ?? 0) + (counts.fixed ?? 0)], ["fixed", "Fixed, to check", counts.fixed ?? 0], ["verified", "Closed", counts.verified ?? 0], ["all", "All", Object.values(counts).reduce((a: number, b: any) => a + Number(b), 0)]] as [string, string, number][]).map(([k, l, n]) => (
                    <Button key={k} size="sm" className="h-7" variant={fStatus === k ? "default" : "outline"} onClick={() => setFStatus(k)}>{l} ({n})</Button>
                  ))}
                  <Input className="h-7 w-52" placeholder="Search item, area, person…" value={fSearch} onChange={(e) => setFSearch(e.target.value)} />
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {fq.isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (fq.data?.rows ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No findings here.</p> : (
                <Table>
                  <TableHeader><TableRow><TableHead>Where</TableHead><TableHead>What was found</TableHead><TableHead>Found</TableHead><TableHead>With</TableHead><TableHead>Due</TableHead><TableHead>Photos</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {(fq.data?.rows ?? []).map((f: any) => (
                      <TableRow key={f.id} className="cursor-pointer" onClick={() => setParam("finding", String(f.id))}>
                        <TableCell className="text-sm font-medium">{f.area}<div className="text-xs font-normal text-muted-foreground">{f.department ?? ""}</div></TableCell>
                        <TableCell className="max-w-[360px] text-sm">{f.item_text}<div className="text-xs text-muted-foreground">{f.comment}</div></TableCell>
                        <TableCell className="whitespace-nowrap text-sm">{d(f.inspected_on)}</TableCell>
                        <TableCell className="text-sm">{f.assigned_to || <span className="text-muted-foreground">Not assigned</span>}</TableCell>
                        <TableCell className={cn("whitespace-nowrap text-sm", f.overdue && "font-medium text-red-700 dark:text-red-300")}>{d(f.due_on)}{f.overdue ? " · overdue" : ""}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{f.before_photos} before · {f.after_photos} after</TableCell>
                        <TableCell className="whitespace-nowrap text-sm">{f.status_label}{f.severity === "high" && <Badge variant="outline" className="ml-1 border-red-500/50 text-red-700 dark:text-red-300">High</Badge>}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="history" className="mt-4">
          <Card>
            <CardHeader className="pb-2">
              <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                <CardTitle className="text-base">Inspections</CardTitle>
                <div className="flex items-center gap-2 text-sm">
                  <Input type="date" className="h-8 w-40" value={from} onChange={(e) => setFrom(e.target.value)} /> to
                  <Input type="date" className="h-8 w-40" value={to} onChange={(e) => setTo(e.target.value)} />
                </div>
              </div>
              {hq.data && <p className="text-sm text-muted-foreground">{hq.data.summary.inspections} inspection(s) · average score {hq.data.summary.average_score ?? "-"}% · {hq.data.summary.findings} finding(s), {hq.data.summary.critical} on safety items</p>}
            </CardHeader>
            <CardContent>
              {hq.isLoading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (hq.data?.rows ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No inspections in these dates.</p> : (
                <Table>
                  <TableHeader><TableRow><TableHead>Ref</TableHead><TableHead>Date</TableHead><TableHead>Where</TableHead><TableHead>Checklist</TableHead><TableHead>By</TableHead>
                    <TableHead className="text-right">Score</TableHead><TableHead className="text-right">Findings</TableHead><TableHead className="text-right">Still open</TableHead><TableHead className="text-right">Photos</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {(hq.data?.rows ?? []).map((r: any) => (
                      <TableRow key={r.id} className="cursor-pointer" onClick={() => setParam("inspection", String(r.id))}>
                        <TableCell className="font-mono text-xs">{r.ref ?? "Draft"}</TableCell>
                        <TableCell className="whitespace-nowrap text-sm">{d(r.inspected_on)}</TableCell>
                        <TableCell className="text-sm font-medium">{r.area}</TableCell>
                        <TableCell className="text-sm">{r.checklist_name}</TableCell>
                        <TableCell className="text-sm">{r.inspector_name}</TableCell>
                        <TableCell className="text-right"><ScoreBadge score={r.score} /></TableCell>
                        <TableCell className="text-right tabular-nums">{r.failed ?? "-"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.open_findings || "-"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.photos || "-"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {manager && <TabsContent value="setup" className="mt-4"><Setup onInspect={(k) => { setStartWith(k); setStartOpen(true); }} onStartRound={(r) => start.mutate(r)} /></TabsContent>}
      </Tabs>

      <InspectionSheet id={params.get("inspection")} onClose={() => setParam("inspection", null)} />
      <FindingSheet id={params.get("finding")} onClose={() => setParam("finding", null)} manager={manager}
                    onInspection={(iid) => { const p = new URLSearchParams(params); p.delete("finding"); p.set("inspection", iid); setParams(p, { replace: true }); }} />
      <StartDialog open={startOpen} checklistId={startWith} manager={manager} onClose={() => setStartOpen(false)} onStarted={(iid) => setParam("inspection", iid)} />
    </div>
  );
}

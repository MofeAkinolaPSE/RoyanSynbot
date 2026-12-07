/**
 * Training records (8.5) - "track staff training and attendance" (q&S requirement.txt s2).
 * Who is up to date with the training required of them, sessions and attendance, training done elsewhere with its
 * certificate, and the topic catalogue (renewal period, who must have it). Everyone sees their own under "My training".
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, CheckCircle2, GraduationCap, Loader2, Paperclip, Plus, Search, TriangleAlert, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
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

const VIEW_ROLES = ["admin", "quality_assurance", "management", "hr", "ops"];
const MANAGE_ROLES = ["admin", "quality_assurance", "management", "hr"];
const d = (v?: string | null) => (v ? new Date(v.length <= 10 ? v + "T00:00:00" : v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const errText = (e: any) => e?.message || "Something went wrong";
const today = () => new Date().toISOString().slice(0, 10);
const STATE: Record<string, [string, string]> = {
  current: ["Up to date", "border-emerald-500/50 text-emerald-700 dark:text-emerald-300"],
  due: ["Due soon", "border-amber-500/50 text-amber-700 dark:text-amber-300"],
  expired: ["Expired", "border-red-500/50 text-red-700 dark:text-red-300"],
  never: ["Not done", "border-red-500/50 text-red-700 dark:text-red-300"],
};
const ATTEND: Record<string, string> = { invited: "Invited", attended: "Attended", absent: "Absent", excused: "Excused" };

function State({ s, short }: { s: string; short?: boolean }) {
  const [label, tone] = STATE[s] ?? [s, ""];
  return <Badge variant="outline" className={cn("whitespace-nowrap", tone)}>{short ? label.split(" ")[0] : label}</Badge>;
}

async function openCertificate(id: number) {
  try {
    const b = await api.qaTraining.certificate(id);
    window.open(URL.createObjectURL(b), "_blank", "noopener");
  } catch (e) { toast.error(errText(e)); }
}

/** A person: someone on the staff register, or (most nurses and support staff, for now) a typed name. */
function PersonPicker({ onPick, placeholder = "Search the staff register, or type a name" }: {
  onPick: (p: { staff_id?: string; person_name: string; department?: string }) => void; placeholder?: string;
}) {
  const [term, setTerm] = useState("");
  const q = useQuery({ queryKey: ["training-staff", term], queryFn: () => api.qaTraining.staff(term), enabled: term.trim().length >= 2 });
  const list: any[] = q.data ?? [];
  const pick = (p: any) => { onPick(p); setTerm(""); };
  return (
    <div className="relative">
      <Input value={term} onChange={(e) => setTerm(e.target.value)} placeholder={placeholder}
             onKeyDown={(e) => { if (e.key === "Enter" && term.trim().length >= 2) { e.preventDefault(); pick({ person_name: term.trim() }); } }} />
      {term.trim().length >= 2 && (
        <div className="absolute z-50 mt-1 max-h-60 w-full overflow-auto rounded-md border bg-popover shadow-md">
          {list.map((s) => (
            <button key={s.id} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-muted"
                    onClick={() => pick({ staff_id: s.id, person_name: s.full_name, department: s.department })}>
              <div className="font-medium">{s.full_name}</div>
              <div className="text-xs text-muted-foreground">{[s.designation, s.department].filter(Boolean).join(" · ")}</div>
            </button>
          ))}
          <button type="button" className="block w-full border-t px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => pick({ person_name: term.trim() })}>
            Add "{term.trim()}" <span className="text-xs text-muted-foreground">(not on the staff register)</span>
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

function SessionDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (id: number) => void }) {
  const tq = useQuery({ queryKey: ["training-topics"], queryFn: () => api.qaTraining.topics(), enabled: open });
  const blank = { topic_id: "", title: "", held_on: today(), start_time: "", hours: "", facilitator: "", venue: "", audience: "" };
  const [f, setF] = useState<any>(blank);
  useEffect(() => { if (open) setF(blank); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.qaTraining.addSession({ ...f, topic_id: Number(f.topic_id) }),
    onSuccess: (r: any) => { toast.success(`${r.ref} added`); qc.invalidateQueries({ queryKey: ["training"] }); onOpenChange(false); onCreated(r.id); },
    onError: (e) => toast.error(errText(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Training session</DialogTitle>
          <DialogDescription>A session already held, or one being planned. Add who attended (or is invited) next.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label>Topic</Label>
            <Select value={f.topic_id || undefined} onValueChange={(v) => set("topic_id", v)}>
              <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{(tq.data ?? []).map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2"><Label>Title <span className="text-muted-foreground">(optional)</span></Label>
            <Input value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="Defaults to the topic" /></div>
          <div className="space-y-1"><Label>Date</Label><Input type="date" value={f.held_on} onChange={(e) => set("held_on", e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1"><Label>Time</Label><Input type="time" value={f.start_time} onChange={(e) => set("start_time", e.target.value)} /></div>
            <div className="space-y-1"><Label>Hours</Label><Input type="number" min="0.5" step="0.5" value={f.hours} onChange={(e) => set("hours", e.target.value)} /></div>
          </div>
          <div className="space-y-1"><Label>Facilitator</Label><Input value={f.facilitator} onChange={(e) => set("facilitator", e.target.value)} /></div>
          <div className="space-y-1"><Label>Venue</Label><Input value={f.venue} onChange={(e) => set("venue", e.target.value)} /></div>
          <div className="space-y-1 sm:col-span-2"><Label>For</Label><Input value={f.audience} onChange={(e) => set("audience", e.target.value)} placeholder="e.g. All nurses, Ward 2 staff" /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !f.topic_id || !f.held_on}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SessionSheet({ id, manage, onClose }: { id: number | null; manage: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["training", "session", id], queryFn: () => api.qaTraining.session(id!), enabled: !!id });
  const s = q.data;
  const after = (r: any) => { qc.setQueryData(["training", "session", id], r); qc.invalidateQueries({ queryKey: ["training", "sessions"] }); qc.invalidateQueries({ queryKey: ["training", "overview"] }); };
  const people = useMutation({ mutationFn: (p: any) => api.qaTraining.people(id!, p), onSuccess: after, onError: (e) => toast.error(errText(e)) });
  const upd = useMutation({ mutationFn: (p: any) => api.qaTraining.updateSession(id!, p), onSuccess: after, onError: (e) => toast.error(errText(e)) });
  const list: any[] = s?.people ?? [];
  const isFuture = s && s.held_on > today();
  return (
    <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && onClose()} icon={CalendarDays}
                 title={s ? `${s.ref}: ${s.title}` : "Training session"}
                 description={s ? [s.topic, d(s.held_on), s.hours && `${s.hours} h`, s.facilitator, s.venue].filter(Boolean).join(" · ") : undefined}>
      {q.isLoading || !s ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="outline" className="capitalize">{s.status}</Badge>
            <span className="text-muted-foreground">{list.filter((p) => p.status === "attended").length} attended · {list.filter((p) => p.status === "absent").length} absent · {list.length} listed</span>
            {s.audience && <span className="text-muted-foreground">· for {s.audience}</span>}
            {manage && (
              <span className="ml-auto flex gap-2">
                {s.status === "planned" && !isFuture && <Button size="sm" onClick={() => upd.mutate({ action: "held" })}>Mark as held</Button>}
                {s.status === "planned" && <Button size="sm" variant="ghost" className="text-muted-foreground"
                  onClick={() => { if (confirm("Cancel this session?")) upd.mutate({ action: "cancel" }); }}>Cancel session</Button>}
              </span>
            )}
          </div>
          {s.status === "planned" && !isFuture && manage && (
            <p className="text-sm text-muted-foreground">Mark absences first: "Mark as held" counts everyone still invited as attended.</p>
          )}
          {manage && s.status !== "cancelled" && (
            <div className="space-y-1">
              <Label>{s.status === "held" ? "Add someone who attended" : "Invite or add someone"}</Label>
              <PersonPicker onPick={(p) => people.mutate({ people: [p] })} />
            </div>
          )}
          <Table>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Department</TableHead><TableHead>Attendance</TableHead><TableHead>Score</TableHead><TableHead>Valid until</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {list.map((p) => (
                <TableRow key={p.id}>
                  <TableCell><div className="font-medium">{p.person_name}</div>{!p.staff_id && <div className="text-xs text-muted-foreground">Not on the staff register</div>}</TableCell>
                  <TableCell>{p.department || "-"}</TableCell>
                  <TableCell>
                    {manage && s.status !== "cancelled" ? (
                      <Select value={p.status} onValueChange={(v) => people.mutate({ people: [{ id: p.id, status: v }] })}>
                        <SelectTrigger className="h-8 w-32"><SelectValue /></SelectTrigger>
                        <SelectContent>{Object.entries(ATTEND).filter(([k]) => k !== "invited" || s.status === "planned").map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                      </Select>
                    ) : ATTEND[p.status]}
                  </TableCell>
                  <TableCell>
                    {manage && p.status === "attended" ? (
                      <Input className="h-8 w-20" type="number" defaultValue={p.score ?? ""} placeholder="%"
                             onBlur={(e) => { if (e.target.value !== String(p.score ?? "")) people.mutate({ people: [{ id: p.id, status: p.status, score: e.target.value }] }); }} />
                    ) : p.score ?? "-"}
                  </TableCell>
                  <TableCell>{p.status === "attended" ? (p.valid_until ? d(p.valid_until) : "No expiry") : "-"}</TableCell>
                  <TableCell>{manage && <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Remove" onClick={() => people.mutate({ remove: [p.id] })}><X className="h-4 w-4" /></Button>}</TableCell>
                </TableRow>
              ))}
              {list.length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">Nobody listed yet.</TableCell></TableRow>}
            </TableBody>
          </Table>
          {s.notes && <p className="text-sm"><span className="text-muted-foreground">Notes: </span>{s.notes}</p>}
        </div>
      )}
    </DetailSheet>
  );
}

function Sessions({ manage, onOpen }: { manage: boolean; onOpen: (id: number) => void }) {
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");
  const q = useQuery({ queryKey: ["training", "sessions", status, search], queryFn: () => api.qaTraining.sessions({ status, search }) });
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
          <SelectContent>{[["all", "All"], ["upcoming", "Coming up"], ["held", "Held"], ["planned", "Planned"], ["cancelled", "Cancelled"]].map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
        </Select>
        <div className="relative"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 w-56 pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Title, facilitator, audience" /></div>
        {manage && <Button className="ml-auto" onClick={() => setOpen(true)}><Plus className="mr-1 h-4 w-4" />Session</Button>}
      </div>
      <Card><CardContent className="p-0">
        {(q.data?.rows ?? []).length === 0 ? <p className="p-6 text-sm text-muted-foreground">{q.isLoading ? "Loading…" : "No sessions recorded yet."}</p> : (
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Session</TableHead><TableHead>Facilitator</TableHead><TableHead>Status</TableHead><TableHead>Attended</TableHead></TableRow></TableHeader>
            <TableBody>
              {q.data.rows.map((s: any) => (
                <TableRow key={s.id} className="cursor-pointer" onClick={() => onOpen(s.id)}>
                  <TableCell className="whitespace-nowrap">{d(s.held_on)}</TableCell>
                  <TableCell><div className="font-medium">{s.title}</div><div className="text-xs text-muted-foreground">{[s.ref, s.topic !== s.title && s.topic, s.audience].filter(Boolean).join(" · ")}</div></TableCell>
                  <TableCell>{s.facilitator || "-"}</TableCell>
                  <TableCell className="capitalize">{s.status}</TableCell>
                  <TableCell>{s.status === "held" ? `${s.attended} of ${s.listed}` : s.listed ? `${s.listed} invited` : "-"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>
      <SessionDialog open={open} onOpenChange={setOpen} onCreated={onOpen} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Training done elsewhere
// ---------------------------------------------------------------------------

function RecordDialog({ open, onOpenChange, preset }: { open: boolean; onOpenChange: (o: boolean) => void; preset?: { staff_id?: string; person_name: string } }) {
  const tq = useQuery({ queryKey: ["training-topics"], queryFn: () => api.qaTraining.topics(), enabled: open });
  const [who, setWho] = useState<{ staff_id?: string; person_name: string } | null>(null);
  const [f, setF] = useState<any>({ topic_id: "", completed_on: today(), valid_until: "", provider: "", score: "", notes: "" });
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => { if (open) { setWho(preset ?? null); setF({ topic_id: "", completed_on: today(), valid_until: "", provider: "", score: "", notes: "" }); setFile(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.qaTraining.addRecord({ ...f, ...who, topic_id: Number(f.topic_id) }, file),
    onSuccess: () => { toast.success("Training recorded"); qc.invalidateQueries({ queryKey: ["training"] }); onOpenChange(false); },
    onError: (e) => toast.error(errText(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Record training done elsewhere</DialogTitle>
          <DialogDescription>For example BLS at a teaching hospital, with the certificate.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label>Who</Label>
            {who ? <div className="flex items-center gap-2 text-sm"><span className="font-medium">{who.person_name}</span>
              {!preset && <Button size="sm" variant="ghost" className="h-7" onClick={() => setWho(null)}>Change</Button>}</div>
              : <PersonPicker onPick={setWho} />}
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label>Topic</Label>
            <Select value={f.topic_id || undefined} onValueChange={(v) => set("topic_id", v)}>
              <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{(tq.data ?? []).map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label>Completed on</Label><Input type="date" max={today()} value={f.completed_on} onChange={(e) => set("completed_on", e.target.value)} /></div>
          <div className="space-y-1"><Label>Valid until <span className="text-muted-foreground">(optional)</span></Label>
            <Input type="date" value={f.valid_until} onChange={(e) => set("valid_until", e.target.value)} /></div>
          <div className="space-y-1"><Label>Where / provider</Label><Input value={f.provider} onChange={(e) => set("provider", e.target.value)} /></div>
          <div className="space-y-1"><Label>Score <span className="text-muted-foreground">(optional)</span></Label><Input type="number" value={f.score} onChange={(e) => set("score", e.target.value)} /></div>
          <div className="space-y-1 sm:col-span-2"><Label>Certificate <span className="text-muted-foreground">(PDF or photo, up to 6 MB)</span></Label>
            <Input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
        </div>
        <p className="text-xs text-muted-foreground">If "valid until" is left empty it is worked out from how often the topic must be renewed.</p>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !who || !f.topic_id || !f.completed_on}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PersonSheet({ who, manage, onClose }: { who: { staff_id?: string; name?: string } | null; manage: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ["training", "person", who], queryFn: () => api.qaTraining.person({ staff_id: who!.staff_id, name: who!.name }), enabled: !!who });
  const [add, setAdd] = useState(false);
  const qc = useQueryClient();
  const del = useMutation({ mutationFn: (id: number) => api.qaTraining.deleteRecord(id), onSuccess: () => qc.invalidateQueries({ queryKey: ["training"] }), onError: (e) => toast.error(errText(e)) });
  const p = q.data;
  return (
    <DetailSheet open={!!who} onOpenChange={(o) => !o && onClose()} icon={GraduationCap} title={p?.full_name ?? "Training record"}
                 description={p ? [p.designation, p.department].filter(Boolean).join(" · ") || undefined : undefined}>
      {!p ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-3">
          {manage && <Button size="sm" variant="outline" onClick={() => setAdd(true)}><Plus className="mr-1 h-4 w-4" />Training done elsewhere</Button>}
          <TrainingList records={p.records} manage={manage} onDelete={(id) => del.mutate(id)} />
          <RecordDialog open={add} onOpenChange={setAdd} preset={{ staff_id: p.id ?? undefined, person_name: p.full_name }} />
        </div>
      )}
    </DetailSheet>
  );
}

function TrainingList({ records, manage, onDelete }: { records: any[]; manage?: boolean; onDelete?: (id: number) => void }) {
  if (!records.length) return <p className="text-sm text-muted-foreground">No training recorded.</p>;
  const t = today();
  return (
    <Table>
      <TableHeader><TableRow><TableHead>Training</TableHead><TableHead>Date</TableHead><TableHead>Valid until</TableHead><TableHead>From</TableHead><TableHead /></TableRow></TableHeader>
      <TableBody>
        {records.map((r) => (
          <TableRow key={r.id}>
            <TableCell><div className="font-medium">{r.topic}</div>{r.status !== "attended" && <div className="text-xs text-muted-foreground">{ATTEND[r.status]}</div>}</TableCell>
            <TableCell className="whitespace-nowrap">{d(r.completed_on)}</TableCell>
            <TableCell className={cn("whitespace-nowrap", r.valid_until && r.valid_until < t && "text-red-700 dark:text-red-300")}>{r.status === "attended" ? (r.valid_until ? d(r.valid_until) : "No expiry") : "-"}</TableCell>
            <TableCell className="text-sm">{r.session_ref ?? r.provider ?? "-"}</TableCell>
            <TableCell className="whitespace-nowrap">
              {r.has_certificate && <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Certificate" onClick={() => openCertificate(r.id)}><Paperclip className="h-4 w-4" /></Button>}
              {manage && !r.session_id && onDelete && <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Remove" onClick={() => { if (confirm("Remove this record?")) onDelete(r.id); }}><X className="h-4 w-4" /></Button>}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// ---------------------------------------------------------------------------
// Who is up to date
// ---------------------------------------------------------------------------

function Compliance({ onPerson }: { onPerson: (w: { staff_id?: string; name?: string }) => void }) {
  const [role, setRole] = useState("");
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState(false);
  const roles = useQuery({ queryKey: ["training-roles"], queryFn: () => api.qaTraining.roles() });
  const q = useQuery({ queryKey: ["training", "compliance", role, search], queryFn: () => api.qaTraining.compliance({ role, search }) });
  const c = q.data;
  const topics: any[] = c?.topics ?? [];
  const rows: any[] = (c?.rows ?? []).filter((r: any) => !only || r.up_to_date < r.required);
  if (c && !topics.length) {
    return <Card><CardContent className="pt-6 text-sm text-muted-foreground">No training is required of anyone yet. On the Topics tab, tick who must have each topic (for example hand hygiene: everyone; BLS: doctors and nurses). This page then shows who is up to date.</CardContent></Card>;
  }
  return (
    <div className="space-y-3">
      {c && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {(c.by_topic ?? []).map((t: any) => {
            const ok = t.current + t.due;
            return (
              <div key={t.topic} className="rounded-md border p-3">
                <div className="text-sm font-medium">{t.topic}</div>
                <div className="text-2xl font-semibold tabular-nums">{t.required ? Math.round((100 * ok) / t.required) : 0}%</div>
                <div className="text-xs text-muted-foreground">{ok} of {t.required} up to date · {t.expired} expired · {t.never} not done</div>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={role || "all"} onValueChange={(v) => setRole(v === "all" ? "" : v)}>
          <SelectTrigger className="h-9 w-40"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Every role</SelectItem>{(roles.data ?? []).map((r: string) => <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>)}</SelectContent>
        </Select>
        <div className="relative"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 w-56 pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name" /></div>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={only} onCheckedChange={(v) => setOnly(!!v)} />Only people behind</label>
      </div>
      <Card><CardContent className="overflow-x-auto p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Staff</TableHead><TableHead>Up to date</TableHead>
            {topics.map((t) => <TableHead key={t.id} className="whitespace-nowrap">{t.name}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className="cursor-pointer" onClick={() => onPerson({ staff_id: r.id })}>
                <TableCell><div className="font-medium">{r.full_name}</div><div className="text-xs text-muted-foreground">{[r.designation, r.department].filter(Boolean).join(" · ")}</div></TableCell>
                <TableCell className={cn("font-medium", r.pct < 100 && "text-red-700 dark:text-red-300")}>{r.pct}%</TableCell>
                {topics.map((t) => {
                  const cell = r.cells[String(t.id)];
                  return <TableCell key={t.id}>{cell ? <span title={cell.valid_until ? `Valid until ${d(cell.valid_until)}` : undefined}><State s={cell.status} short /></span> : <span className="text-muted-foreground">-</span>}</TableCell>;
                })}
              </TableRow>
            ))}
            {rows.length === 0 && <TableRow><TableCell colSpan={2 + topics.length} className="text-sm text-muted-foreground">{q.isLoading ? "Loading…" : "Nobody here."}</TableCell></TableRow>}
          </TableBody>
        </Table>
      </CardContent></Card>
      <p className="text-xs text-muted-foreground">Built from the staff register. People recorded by name only (not on the register) count in attendance but not here.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------

function TopicDialog({ topic, onClose }: { topic: any | null | undefined; onClose: () => void }) {
  const roles = useQuery({ queryKey: ["training-roles"], queryFn: () => api.qaTraining.roles(), enabled: topic !== undefined });
  const cats = useQuery({ queryKey: ["training", "overview"], queryFn: () => api.qaTraining.overview(), enabled: topic !== undefined });
  const [f, setF] = useState<any>({});
  useEffect(() => { if (topic !== undefined) setF(topic ?? { name: "", category: "mandatory", renew_months: "12", required_for: [], description: "", active: true }); }, [topic]);
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const req: string[] = f.required_for ?? [];
  const toggle = (r: string) => set("required_for", req.includes(r) ? req.filter((x) => x !== r) : [...req.filter((x) => r === "all" ? false : x !== "all"), r]);
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => api.qaTraining.saveTopic(topic?.id ?? null, { ...f, renew_months: f.renew_months === "" || f.renew_months == null ? null : Number(f.renew_months) }),
    onSuccess: () => { toast.success("Saved"); qc.invalidateQueries({ queryKey: ["training"] }); qc.invalidateQueries({ queryKey: ["training-topics"] }); onClose(); },
    onError: (e) => toast.error(errText(e)),
  });
  return (
    <Dialog open={topic !== undefined} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{topic ? topic.name : "New training topic"}</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2"><Label>Name</Label><Input value={f.name ?? ""} onChange={(e) => set("name", e.target.value)} /></div>
          <div className="space-y-1"><Label>Category</Label>
            <Select value={f.category ?? "mandatory"} onValueChange={(v) => set("category", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(cats.data?.categories ?? {}).map(([k, v]) => <SelectItem key={k} value={k}>{v as string}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label>Renew every (months)</Label>
            <Input type="number" min="1" value={f.renew_months ?? ""} onChange={(e) => set("renew_months", e.target.value)} placeholder="Empty: once is enough" /></div>
          <div className="space-y-1 sm:col-span-2"><Label>Required for</Label>
            <div className="flex flex-wrap gap-3">
              {["all", ...(roles.data ?? [])].map((r) => (
                <label key={r} className="flex items-center gap-1.5 text-sm capitalize"><Checkbox checked={req.includes(r)} onCheckedChange={() => toggle(r)} />{r === "all" ? "Everyone" : r}</label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">Roles as recorded on the staff register. None ticked: optional training, not checked.</p>
          </div>
          <div className="space-y-1 sm:col-span-2"><Label>Description</Label><Textarea rows={2} value={f.description ?? ""} onChange={(e) => set("description", e.target.value)} /></div>
          <label className="flex items-center gap-2 text-sm"><Switch checked={f.active ?? true} onCheckedChange={(v) => set("active", v)} />In use</label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || (f.name ?? "").trim().length < 3}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Topics({ manage }: { manage: boolean }) {
  const q = useQuery({ queryKey: ["training", "topics", "all"], queryFn: () => api.qaTraining.topics(true) });
  const [edit, setEdit] = useState<any | null | undefined>(undefined);
  return (
    <div className="space-y-3">
      {manage && <Button size="sm" onClick={() => setEdit(null)}><Plus className="mr-1 h-4 w-4" />Topic</Button>}
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Topic</TableHead><TableHead>Renew</TableHead><TableHead>Required for</TableHead><TableHead>Records</TableHead><TableHead>Last held</TableHead></TableRow></TableHeader>
          <TableBody>
            {(q.data ?? []).map((t: any) => (
              <TableRow key={t.id} className={cn(manage && "cursor-pointer", !t.active && "opacity-60")} onClick={() => manage && setEdit(t)}>
                <TableCell><div className="font-medium">{t.name}</div><div className="text-xs text-muted-foreground">{t.description}</div></TableCell>
                <TableCell className="whitespace-nowrap">{t.renew_months ? `Every ${t.renew_months} months` : "Once"}</TableCell>
                <TableCell className="capitalize">{t.required_for.length ? t.required_for.map((r: string) => (r === "all" ? "Everyone" : r)).join(", ") : <span className="normal-case text-muted-foreground">Optional</span>}</TableCell>
                <TableCell>{t.records}</TableCell>
                <TableCell>{d(t.last_held)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
      <TopicDialog topic={edit} onClose={() => setEdit(undefined)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Mine
// ---------------------------------------------------------------------------

function Mine() {
  const q = useQuery({ queryKey: ["training", "mine"], queryFn: () => api.qaTraining.mine() });
  const m = q.data;
  if (q.isLoading || !m) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  if (!m.linked) return <Card><CardContent className="pt-6 text-sm text-muted-foreground">Your login is not linked to a staff record yet, so your training cannot be shown. Ask HR to link it.</CardContent></Card>;
  return (
    <div className="space-y-3">
      <Card>
        <CardHeader><CardTitle className="text-base">Required of you</CardTitle></CardHeader>
        <CardContent>
          {m.due.length === 0 ? <p className="flex items-center gap-2 text-sm"><CheckCircle2 className="h-4 w-4 text-emerald-600" />You are up to date with all required training.</p> : (
            <ul className="space-y-1 text-sm">
              {m.due.map((x: any) => <li key={x.topic_id} className="flex items-center gap-2"><State s={x.status} />{x.topic}{x.valid_until && <span className="text-muted-foreground">· valid until {d(x.valid_until)}</span>}</li>)}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card><CardHeader><CardTitle className="text-base">Your training</CardTitle></CardHeader><CardContent><TrainingList records={m.records} /></CardContent></Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function Training() {
  const { roles } = useAuth();
  const rs: string[] = roles ?? [];
  const view = rs.some((r) => VIEW_ROLES.includes(r));
  const manage = rs.some((r) => MANAGE_ROLES.includes(r));
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || (view ? "compliance" : "mine");
  const setTab = (t: string) => { const p = new URLSearchParams(params); p.set("tab", t); setParams(p, { replace: true }); };
  const sessionId = params.get("session") ? Number(params.get("session")) : null;
  const setSession = (v: number | null) => { const p = new URLSearchParams(params); if (v) p.set("session", String(v)); else p.delete("session"); setParams(p, { replace: true }); };
  const [person, setPerson] = useState<{ staff_id?: string; name?: string } | null>(null);
  const [record, setRecord] = useState(false);
  const ov = useQuery({ queryKey: ["training", "overview"], queryFn: () => api.qaTraining.overview(), enabled: view });
  const o = ov.data;
  const behind = useMemo(() => (o?.totals ? o.totals.expired + o.totals.never : 0), [o]);
  return (
    <div className="space-y-4">
      <PageHeader icon={GraduationCap} title="Training records"
                  subtitle={view ? "Who has had the training required of them, sessions and attendance, and certificates" : "Your training and what is due"}
                  actions={manage ? <Button variant="outline" onClick={() => setRecord(true)}><Paperclip className="mr-1 h-4 w-4" />Training done elsewhere</Button> : undefined} />
      {view && o && (
        <KpiStrip tourId="training-kpis" items={[
          { label: "Up to date", value: o.compliance_pct == null ? "-" : `${o.compliance_pct}%`, icon: CheckCircle2, tone: o.compliance_pct == null ? "default" : o.compliance_pct >= 90 ? "success" : o.compliance_pct >= 75 ? "warning" : "danger",
            sub: o.required_topics ? `Required training across ${o.required_topics} topic(s)` : "No training marked as required yet", onClick: () => setTab("compliance") },
          { label: "Expired or not done", value: behind, icon: TriangleAlert, tone: behind ? "danger" : "success", sub: `${o.totals?.due ?? 0} more due within 30 days`, onClick: () => setTab("compliance") },
          { label: "Sessions (12 months)", value: o.sessions_12m, icon: CalendarDays, sub: `${o.upcoming} coming up`, onClick: () => setTab("sessions") },
          { label: "Attendance", value: o.attendance_pct == null ? "-" : `${o.attendance_pct}%`, icon: Users, sub: `${o.attended} attended, ${o.absent} absent · ${Number(o.hours)} hours`, onClick: () => setTab("sessions") },
        ]} />
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList data-tour-id="training-tabs">
          {view && <TabsTrigger value="compliance">Who is up to date</TabsTrigger>}
          {view && <TabsTrigger value="sessions">Sessions</TabsTrigger>}
          {view && <TabsTrigger value="topics">Topics</TabsTrigger>}
          <TabsTrigger value="mine">My training</TabsTrigger>
        </TabsList>
        {view && <TabsContent value="compliance"><Compliance onPerson={setPerson} /></TabsContent>}
        {view && <TabsContent value="sessions"><Sessions manage={manage} onOpen={setSession} /></TabsContent>}
        {view && <TabsContent value="topics"><Topics manage={manage} /></TabsContent>}
        <TabsContent value="mine"><Mine /></TabsContent>
      </Tabs>
      {view && <SessionSheet id={sessionId} manage={manage} onClose={() => setSession(null)} />}
      {view && <PersonSheet who={person} manage={manage} onClose={() => setPerson(null)} />}
      {manage && <RecordDialog open={record} onOpenChange={setRecord} />}
    </div>
  );
}

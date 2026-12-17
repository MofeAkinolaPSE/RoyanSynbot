/**
 * Patient feedback forms (item 8.8, brought forward for Quality & Safety, 5 Dec).
 *
 * Q&S writes a short form (stars, multiple choice, yes/no, comments), sends it to one patient here or to many as a
 * bulk campaign ("Attach a feedback form"), and the answers land below, not in an email inbox. Each patient's link is
 * one-time and expires after 30 days; the public page is rate-limited so it cannot be used to flood the system.
 * A 1- or 2-star answer alerts Quality & Safety straight away.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Loader2, MessageSquareHeart, Pencil, Plus, Send, Star, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type QType = "stars" | "choice" | "yesno" | "text";
type Question = { id: string; type: QType; label: string; options?: string[]; required?: boolean };
const TYPE_LABEL: Record<QType, string> = { stars: "1-5 stars", choice: "Multiple choice", yesno: "Yes / No", text: "Comment" };
const ALL = "__all__";

export function Stars({ n, size = "h-3.5 w-3.5" }: { n: number | null | undefined; size?: string }) {
  if (n == null) return <span className="text-xs text-muted-foreground">-</span>;
  return (
    <span className="inline-flex">
      {[1, 2, 3, 4, 5].map((i) => <Star key={i} className={cn(size, i <= Math.round(Number(n)) ? "fill-amber-400 text-amber-400" : "text-muted-foreground/30")} />)}
    </span>
  );
}

const answerText = (q: Question | undefined, v: any) => {
  if (v == null || v === "") return "-";
  if (q?.type === "yesno" || typeof v === "boolean") return v === true || v === "yes" ? "Yes" : "No";
  return String(v);
};

export function FeedbackForms() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [formId, setFormId] = useState<string>(ALL);
  const [status, setStatus] = useState<string>("new");
  const [lowOnly, setLowOnly] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [sending, setSending] = useState<any | null>(null);
  const [open, setOpen] = useState<any | null>(null);

  const forms = useQuery({ queryKey: ["feedback-forms"], queryFn: () => api.feedback.forms() });
  const res = useQuery({
    queryKey: ["feedback-responses", formId, status, lowOnly],
    queryFn: () => api.feedback.responses({ form_id: formId === ALL ? undefined : Number(formId), status: status === ALL ? undefined : status, max_rating: lowOnly ? 2 : undefined }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const sync = useMutation({
    mutationFn: () => api.feedback.sync(),
    onSuccess: (r) => {
      if (r?.error) toast({ title: "Could not collect answers", description: r.error, variant: "destructive" });
      else toast({ title: r?.collected ? `${r.collected} new answer${r.collected === 1 ? "" : "s"}` : "No new answers" });
      void qc.invalidateQueries({ queryKey: ["feedback-forms"] });
      void qc.invalidateQueries({ queryKey: ["feedback-responses"] });
    },
    onError: (e: any) => toast({ title: "Could not collect answers", description: e?.message, variant: "destructive" }),
  });
  const review = useMutation({
    mutationFn: (p: { id: number; status: string; note?: string }) => api.feedback.review(p.id, p.status, p.note),
    onSuccess: () => { setOpen(null); void qc.invalidateQueries({ queryKey: ["feedback-responses"] }); },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });

  const list: any[] = forms.data?.forms ?? [];
  const s = res.data?.summary ?? {};
  const dist: any[] = res.data?.distribution ?? [];
  const distMax = Math.max(1, ...dist.map((d) => d.n));
  const rows: any[] = res.data?.responses ?? [];

  return (
    <div className="space-y-4">
      {forms.data && !forms.data.public_url_set && (
        <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          Feedback links are switched off. Patients get a separate, feedback-only address - never this app's address - and IT has not set it yet
          (<span className="font-mono">FEEDBACK_PUBLIC_URL</span>). You can still write forms and read answers.
        </p>
      )}
      {forms.data?.relay?.configured && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <span>Patients answer on Google, not on this system. Answers are collected every 2 minutes.</span>
          {forms.data.relay.synced_at && !forms.data.relay.last_error && (
            <span>Last collected {new Date(forms.data.relay.synced_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.</span>
          )}
          {forms.data.relay.last_error && (
            <span className="text-red-600">
              Last collection failed{forms.data.relay.synced_at ? ` (${new Date(forms.data.relay.synced_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})` : ""}: {forms.data.relay.last_error}
            </span>
          )}
          <Button size="sm" variant="outline" className="ml-auto h-7" disabled={sync.isPending} onClick={() => sync.mutate()}>
            {sync.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}Collect answers now
          </Button>
        </div>
      )}

      <DischargeQueue forms={list.filter((f) => f.active)} linksOn={!!forms.data?.public_url_set} />

      {/* Forms */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><MessageSquareHeart className="h-4 w-4" /> Forms</CardTitle>
          <Button size="sm" variant="outline" onClick={() => setEditing({ title: "", intro: "", questions: [{ id: "overall", type: "stars", label: "Overall, how was your visit?", required: true }], active: true })}>
            <Plus className="mr-1 h-3.5 w-3.5" />New form
          </Button>
        </CardHeader>
        <CardContent className="space-y-2">
          {list.map((f) => (
            <div key={f.id} className={cn("flex flex-wrap items-center gap-3 rounded-md border p-3", !f.active && "opacity-60")}>
              <div className="min-w-[200px] flex-1">
                <p className="text-sm font-medium">{f.title} {!f.active && <Badge variant="outline" className="ml-1 text-[10px]">Off</Badge>}</p>
                <p className="text-xs text-muted-foreground">{f.questions.length} question{f.questions.length === 1 ? "" : "s"}</p>
              </div>
              <div className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
                <span><b className="text-foreground">{f.sent}</b> sent</span>
                <span><b className="text-foreground">{f.opened}</b> opened</span>
                <span><b className="text-foreground">{f.responses}</b> answered</span>
                <span className="flex items-center gap-1"><Stars n={f.avg_rating} /> {f.avg_rating ?? ""}</span>
              </div>
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" className="h-7" onClick={() => setEditing(f)}><Pencil className="h-3.5 w-3.5" /></Button>
                <Button size="sm" className="h-7" disabled={!f.active} onClick={() => setSending(f)}><Send className="mr-1 h-3.5 w-3.5" />Send to a patient</Button>
              </div>
            </div>
          ))}
          <p className="text-[11px] text-muted-foreground">To send a form to many patients, use Bulk messages and choose "Attach a feedback form".</p>
        </CardContent>
      </Card>

      {/* Results */}
      <div className="grid gap-3 md:grid-cols-[1fr_1fr_1fr_1.4fr]">
        {[["Sent", s.sent], ["Answered", s.answered, s.sent ? `${Math.round((100 * (s.answered || 0)) / s.sent)}% of sent` : ""], ["To review", s.unreviewed]].map(([k, v, sub]) => (
          <Card key={k as string}><CardContent className="p-4">
            <p className="text-xs text-muted-foreground">{k}</p>
            <p className="text-2xl font-semibold">{Number(v ?? 0).toLocaleString()}</p>
            {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
          </CardContent></Card>
        ))}
        <Card><CardContent className="p-4">
          <div className="mb-1 flex items-center justify-between">
            <p className="text-xs text-muted-foreground">Average rating</p>
            <span className="flex items-center gap-1 text-sm font-semibold">{s.avg_rating ?? "-"} <Stars n={s.avg_rating} /></span>
          </div>
          {[5, 4, 3, 2, 1].map((st) => {
            const n = dist.find((d) => d.stars === st)?.n ?? 0;
            return (
              <div key={st} className="flex items-center gap-2 text-[11px]">
                <span className="w-3 text-right">{st}</span>
                <div className="h-2 flex-1 rounded bg-muted"><div className={cn("h-2 rounded", st <= 2 ? "bg-red-400" : st === 3 ? "bg-amber-400" : "bg-green-500")} style={{ width: `${(100 * n) / distMax}%` }} /></div>
                <span className="w-6 text-right text-muted-foreground">{n}</span>
              </div>
            );
          })}
        </CardContent></Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center gap-2 pb-3">
          <CardTitle className="mr-auto text-base">Answers</CardTitle>
          <Select value={formId} onValueChange={setFormId}>
            <SelectTrigger className="h-8 w-52 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All forms</SelectItem>
              {list.map((f) => <SelectItem key={f.id} value={String(f.id)}>{f.title}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="new">To review</SelectItem>
              <SelectItem value="reviewed">Reviewed</SelectItem>
              <SelectItem value="actioned">Actioned</SelectItem>
              <SelectItem value={ALL}>All</SelectItem>
            </SelectContent>
          </Select>
          <label className="flex items-center gap-1.5 text-xs"><Switch checked={lowOnly} onCheckedChange={setLowOnly} />1-2 stars only</label>
        </CardHeader>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">{res.isLoading ? "Loading…" : "No answers here yet."}</p>
          ) : rows.map((r) => (
            <button key={r.id} onClick={() => setOpen(r)} className="flex w-full items-start gap-3 border-t px-4 py-3 text-left hover:bg-muted/40">
              <div className="w-24 shrink-0"><Stars n={r.rating} /></div>
              <div className="min-w-0 flex-1">
                <p className="text-sm">{r.comment ? <span className="line-clamp-2">{r.comment}</span> : <span className="italic text-muted-foreground">No comment</span>}</p>
                <p className="text-[11px] text-muted-foreground">
                  {r.patient_name || "Patient"} {r.mrn && `· ${r.mrn}`} · {r.form} · {new Date(r.submitted_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                </p>
              </div>
              <Badge variant="outline" className={cn("shrink-0 text-[10px]", r.status === "new" ? "border-blue-300 text-blue-600" : r.status === "actioned" ? "border-green-300 text-green-700" : "")}>
                {r.status === "new" ? "To review" : r.status === "reviewed" ? "Reviewed" : "Actioned"}
              </Badge>
            </button>
          ))}
        </CardContent>
      </Card>

      {open && <ResponseDialog r={open} onClose={() => setOpen(null)} onSave={(st, note) => review.mutate({ id: open.id, status: st, note })} saving={review.isPending} />}
      {editing && <FormEditor form={editing} onClose={() => setEditing(null)} />}
      {sending && <SendDialog form={sending} onClose={() => setSending(null)} />}
    </div>
  );
}

function ResponseDialog({ r, onClose, onSave, saving }: { r: any; onClose: () => void; onSave: (status: string, note?: string) => void; saving: boolean }) {
  const [note, setNote] = useState(r.staff_note ?? "");
  const qs: Question[] = r.questions ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{r.form}</DialogTitle>
          <DialogDescription>
            {r.mrn ? (
              <Link to={`/hospital/patients/${r.mrn}`} className="text-primary hover:underline">{r.patient_name} · <Mrn v={r.mrn} /></Link>
            ) : "Patient not linked"} · {new Date(r.submitted_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {qs.map((q) => (
            <div key={q.id}>
              <p className="text-xs text-muted-foreground">{q.label}</p>
              {q.type === "stars" ? <Stars n={r.answers?.[q.id]} size="h-4 w-4" /> : <p className="whitespace-pre-wrap text-sm">{answerText(q, r.answers?.[q.id])}</p>}
            </div>
          ))}
          <div className="space-y-1 border-t pt-3">
            <Label className="text-xs">Note for the team (what was done)</Label>
            <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Called the patient; spoke to the pharmacy about waiting times" />
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={saving} onClick={() => onSave("reviewed", note)}>Mark reviewed</Button>
          <Button disabled={saving} onClick={() => onSave("actioned", note)}>Action taken</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FormEditor({ form, onClose }: { form: any; onClose: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [title, setTitle] = useState(form.title ?? "");
  const [intro, setIntro] = useState(form.intro ?? "");
  const [active, setActive] = useState(form.active ?? true);
  const [qs, setQs] = useState<Question[]>(() => (form.questions ?? []).map((q: Question) => ({ ...q, options: q.options ?? [] })));
  const answered = Number(form.responses ?? 0) > 0;
  const upd = (i: number, p: Partial<Question>) => setQs((a) => a.map((q, j) => (j === i ? { ...q, ...p } : q)));
  const move = (i: number, d: number) => setQs((a) => { const b = [...a]; const [x] = b.splice(i, 1); b.splice(i + d, 0, x); return b; });
  const add = () => setQs((a) => [...a, { id: `q${Date.now().toString(36)}`, type: "stars", label: "", required: false, options: [] }]);
  const save = useMutation({
    mutationFn: () => api.feedback.saveForm(form.id ?? null, {
      title, intro, active,
      questions: qs.map((q) => ({ ...q, options: q.type === "choice" ? (q.options ?? []).map((o) => o.trim()).filter(Boolean) : undefined })),
    }),
    onSuccess: () => { toast({ title: "Form saved" }); void qc.invalidateQueries({ queryKey: ["feedback-forms"] }); onClose(); },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{form.id ? "Edit form" : "New feedback form"}</DialogTitle>
          <DialogDescription>Keep it short - five questions or fewer get the most answers. The first star question is the one averaged.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1"><Label className="text-xs">Title *</Label><Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. How was your visit?" /></div>
          <div className="space-y-1"><Label className="text-xs">Opening line</Label><Textarea rows={2} value={intro} onChange={(e) => setIntro(e.target.value)} /></div>
          {answered && <p className="text-[11px] text-amber-700">This form has answers already: you can reword questions and add new ones, but not remove or change the type of answered ones.</p>}
          {qs.map((q, i) => (
            <div key={q.id} className="space-y-2 rounded-md border p-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">{i + 1}.</span>
                <Input className="h-8 flex-1 text-sm" value={q.label} onChange={(e) => upd(i, { label: e.target.value })} placeholder="Question" />
                <Select value={q.type} onValueChange={(v) => upd(i, { type: v as QType })}>
                  <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{(Object.keys(TYPE_LABEL) as QType[]).map((t) => <SelectItem key={t} value={t}>{TYPE_LABEL[t]}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {q.type === "choice" && (
                <Textarea rows={3} className="text-xs" value={(q.options ?? []).join("\n")} onChange={(e) => upd(i, { options: e.target.value.split("\n") })} placeholder="One choice per line" />
              )}
              <div className="flex items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5"><Switch checked={!!q.required} onCheckedChange={(v) => upd(i, { required: v })} />Must answer</label>
                <div className="ml-auto flex gap-1">
                  <Button size="icon" variant="ghost" className="h-7 w-7" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                  <Button size="icon" variant="ghost" className="h-7 w-7" disabled={i === qs.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                  <Button size="icon" variant="ghost" className="h-7 w-7 text-red-600" onClick={() => setQs((a) => a.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
              </div>
            </div>
          ))}
          <Button size="sm" variant="outline" disabled={qs.length >= 15} onClick={add}><Plus className="mr-1 h-3.5 w-3.5" />Add question</Button>
          <label className="flex items-center gap-2 text-sm"><Switch checked={active} onCheckedChange={setActive} />In use (switch off to stop new links; links already sent stop working too)</label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!title.trim() || qs.length === 0 || qs.some((q) => !q.label.trim()) || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SendDialog({ form, onClose }: { form: any; onClose: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [dq, setDq] = useState("");
  const [patient, setPatient] = useState<any | null>(null);
  const [channel, setChannel] = useState<"sms" | "email">("sms");
  useEffect(() => { const t = setTimeout(() => setDq(search.trim()), 350); return () => clearTimeout(t); }, [search]);
  const found = useQuery({ queryKey: ["fb-patient-search", dq], queryFn: () => api.hospital.patients.search(dq), enabled: !patient && dq.length >= 2 });
  const results: any[] = useMemo(() => (Array.isArray(found.data) ? found.data : ((found.data as any)?.patients ?? [])).slice(0, 8), [found.data]);
  useEffect(() => { if (patient) setChannel(patient.phone ? "sms" : patient.email ? "email" : "sms"); }, [patient]);
  const contact = patient ? (channel === "sms" ? patient.phone : patient.email) : null;
  const send = useMutation({
    mutationFn: () => api.feedback.send({ form_id: form.id, patient_id: patient.id, channel }),
    onSuccess: (r: any) => { toast({ title: "Form sent", description: `To ${r.to}` }); void qc.invalidateQueries({ queryKey: ["feedback-forms"] }); onClose(); },
    onError: (e: any) => toast({ title: "Not sent", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Send "{form.title}"</DialogTitle>
          <DialogDescription>The patient gets a one-time link to the form, using the phone or email on their record.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {patient ? (
            <div className="flex items-center justify-between rounded-md border p-2 text-sm">
              <span>{patient.first_name} {patient.middle_name} {patient.last_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={patient.mrn} /></span></span>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setPatient(null)}>Change</Button>
            </div>
          ) : (
            <div className="space-y-1">
              <Input autoFocus placeholder="Patient name, MRN or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
              {results.map((p) => (
                <button key={p.id} onClick={() => setPatient(p)} className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted">
                  {p.first_name} {p.middle_name} {p.last_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={p.mrn} /></span>
                  <span className="ml-2 text-xs text-muted-foreground">{[p.phone, p.email].filter(Boolean).join(" · ") || "no contact on file"}</span>
                </button>
              ))}
              {found.isFetching && <p className="text-xs text-muted-foreground">Searching…</p>}
            </div>
          )}
          {patient && (
            <div className="flex gap-2">
              {(["sms", "email"] as const).map((c) => (
                <button key={c} onClick={() => setChannel(c)} className={cn("flex-1 rounded-md border p-2 text-left text-xs", channel === c && "border-primary bg-primary/5")}>
                  <p className="font-medium">{c === "sms" ? "SMS" : "Email"}</p>
                  <p className="truncate text-muted-foreground">{(c === "sms" ? patient.phone : patient.email) || "none on file"}</p>
                </button>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!patient || !contact || send.isPending} onClick={() => send.mutate()}>
            {send.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1 h-3.5 w-3.5" />}Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * After-discharge queue (user, 6 Dec): once a visit is discharged, the patient appears here. Q&S sends the form to one
 * patient (by SMS or email, whichever the record has) or to everyone not sent yet in one go - one message each, SMS
 * when there is a mobile number, otherwise email.
 */
function DischargeQueue({ forms, linksOn }: { forms: any[]; linksOn: boolean }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [period, setPeriod] = useState<"today" | "yesterday" | "7d">("today");
  const [formId, setFormId] = useState<string>("");
  const fid = formId || (forms[0] ? String(forms[0].id) : "");
  const qq = useQuery({ queryKey: ["feedback-queue", period], queryFn: () => api.feedback.queue(period), refetchInterval: 60_000 });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["feedback-queue"] }); void qc.invalidateQueries({ queryKey: ["feedback-forms"] }); };
  const one = useMutation({
    mutationFn: (p: { patient_id: number; channel: string }) => api.feedback.send({ form_id: Number(fid), patient_id: p.patient_id, channel: p.channel }),
    onSuccess: (r: any) => { toast({ title: "Form sent", description: `By ${r.channel === "sms" ? "SMS" : "email"} to ${r.to}` }); refresh(); },
    onError: (e: any) => toast({ title: "Not sent", description: e?.message, variant: "destructive" }),
  });
  const all = useMutation({
    mutationFn: () => api.feedback.sendQueue({ form_id: Number(fid), period }),
    onSuccess: (r) => { toast({ title: `Sending to ${r.queued} patient${r.queued === 1 ? "" : "s"}`, description: "One message each, in batches. Follow it under Bulk messages > Campaigns." }); refresh(); },
    onError: (e: any) => toast({ title: "Not sent", description: e?.message, variant: "destructive" }),
  });
  const d = qq.data;
  const rows: any[] = d?.rows ?? [];
  const busy = one.isPending || all.isPending;
  const when = (s: string) => new Date(s).toLocaleString("en-GB", period === "today" ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Send className="h-4 w-4" /> Discharged - ready for feedback</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={period} onValueChange={(v) => setPeriod(v as any)}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="today">Discharged today</SelectItem>
              <SelectItem value="yesterday">Yesterday</SelectItem>
              <SelectItem value="7d">Last 7 days</SelectItem>
            </SelectContent>
          </Select>
          {forms.length > 1 && (
            <Select value={fid} onValueChange={setFormId}>
              <SelectTrigger className="h-8 w-48 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>{forms.map((f) => <SelectItem key={f.id} value={String(f.id)}>{f.title}</SelectItem>)}</SelectContent>
            </Select>
          )}
          <Button size="sm" className="h-8" disabled={!linksOn || !fid || !d?.waiting || busy}
            onClick={() => { if (window.confirm(`Send "${forms.find((f) => String(f.id) === fid)?.title ?? "the form"}" to the ${d?.waiting} patient(s) not sent yet? One message each: SMS if they have a mobile number, otherwise email.`)) all.mutate(); }}>
            {all.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1 h-3.5 w-3.5" />}
            Send to all not sent ({d?.waiting ?? 0})
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {d && (
          <p className="text-xs text-muted-foreground">
            {d.total} discharged · {d.sent} sent · {d.answered} answered · {d.waiting} waiting
            {d.no_contact > 0 && <> · <span className="text-amber-700 dark:text-amber-400">{d.no_contact} with no phone or email on file</span></>}
          </p>
        )}
        <div className="max-h-[340px] overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
              <tr><th className="p-2 text-left">Patient</th><th className="hidden p-2 text-left md:table-cell">Clinic</th><th className="p-2 text-left">Discharged</th><th className="p-2 text-left">Feedback</th><th className="p-2 text-right">Send</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.patient_id} className="border-t">
                  <td className="p-2"><p className="font-medium">{r.name}</p><p className="font-mono text-xs text-muted-foreground"><Mrn v={r.mrn} /></p></td>
                  <td className="hidden p-2 text-xs md:table-cell">{r.department || r.encounter_type || "-"}</td>
                  <td className="p-2 text-xs">{when(r.discharge_at)}</td>
                  <td className="p-2 text-xs">
                    {r.submitted_at ? <Badge variant="outline" className="border-0 bg-green-500/15 text-green-700 dark:text-green-400">Answered</Badge>
                      : r.sent_at ? <span className="text-muted-foreground">Sent by {r.sent_by === "sms" ? "SMS" : "email"}{r.opened_at ? " · opened" : ""}</span>
                      : r.queued ? <span className="text-muted-foreground">Sending…</span>
                      : !r.has_sms && !r.has_email ? <span className="text-amber-700 dark:text-amber-400">No phone or email</span>
                      : <span className="font-medium">Not sent</span>}
                  </td>
                  <td className="p-2 text-right">
                    {!r.sent_at && !r.queued && (
                      <div className="flex justify-end gap-1">
                        {r.has_sms && <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!linksOn || !fid || busy} onClick={() => one.mutate({ patient_id: r.patient_id, channel: "sms" })}>SMS</Button>}
                        {r.has_email && <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!linksOn || !fid || busy} onClick={() => one.mutate({ patient_id: r.patient_id, channel: "email" })}>Email</Button>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={5} className="p-6 text-center text-sm text-muted-foreground">
                  {qq.isLoading ? "Loading…" : period === "today" ? "Nobody discharged yet today. Patients appear here as soon as their visit is discharged." : "Nobody discharged in this period."}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

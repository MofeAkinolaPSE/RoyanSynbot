import { Mrn } from "@/components/shared/Mrn";
import { useState, useMemo, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import {
  ClipboardList, Loader2, Lock, Clock, CheckCircle2, PhoneCall, Activity, AlertTriangle,
  Plus, Search, FlaskConical, ScanLine, X, Settings as SettingsIcon, Wallet, Send, FileStack, PhoneOff,
} from "lucide-react";
import { CatalogCombobox } from "@/components/shared/CatalogCombobox";
import { NotifyPatientDialog } from "@/components/notifications/NotifyPatientDialog";
import { PageHeader } from "@/components/workspace/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { ResultReportSheet, printReport } from "@/components/reports/ResultReport";
import { LetterheadSwitch, type Brand } from "@/components/reports/LetterheadSwitch";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { brand } from "@/lib/identity";

/**
 * Clinical Follow-up — dashboard + episode workspace (Phase 2).
 *
 * The queues are driven entirely by the backend. An episode sits in "Waiting for results" until every required
 * investigation is finalised; only the server moves it to "Ready for review". The UI shows the derived readiness
 * but never decides it.
 */

const QUEUES = [
  { key: "waiting", label: "Waiting for results", icon: Clock },
  { key: "ready", label: "Ready for review", icon: CheckCircle2 },
  { key: "awaiting_contact", label: "Awaiting contact", icon: PhoneCall },
  { key: "unreached", label: "Unable to reach", icon: PhoneOff },
  { key: "contacted", label: "Contacted", icon: PhoneCall },
  { key: "unassigned", label: "Unassigned", icon: AlertTriangle },
  { key: "open", label: "All open", icon: Activity },
] as const;

const EP_STATUS: Record<string, string> = {
  draft: "bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-500/30",
  waiting_for_results: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30",
  ready_for_review: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  awaiting_contact: "bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/30",
  contacted: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border-indigo-500/30",
  completed: "bg-slate-500/10 text-slate-600 border-slate-500/30",
};
const INV_STATUS: Record<string, string> = {
  ordered: "text-slate-500", received: "text-blue-600", processing: "text-blue-600",
  preliminary: "text-amber-600", finalised: "text-emerald-600 font-medium",
  cancelled: "text-slate-400 line-through", rejected: "text-rose-600", recollection_required: "text-rose-600",
};
const pretty = (s?: string) => String(s ?? "").replace(/_/g, " ");
const shortDate = (s?: string) => (s ? new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
/** A one-line preview of a result for the investigation list — the full text lives in the View report. */
const shortResult = (s?: string) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > 90 ? `${t.slice(0, 90)}…` : t;
};

function Stat({ icon: Icon, label, value, tone }: { icon: any; label: string; value: number; tone?: "warn" | "bad" | "good" }) {
  return (
    <Card>
      <CardContent className="flex items-center gap-3 p-4">
        <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg",
          tone === "bad" ? "bg-rose-500/10 text-rose-600" : tone === "warn" ? "bg-amber-500/10 text-amber-600"
          : tone === "good" ? "bg-emerald-500/10 text-emerald-600" : "bg-primary/10 text-primary")}>
          <Icon className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
          <p className="text-xl font-bold tabular-nums">{value}</p>
        </div>
      </CardContent>
    </Card>
  );
}

export default function ClinicalFollowup() {
  const qc = useQueryClient();
  const { toast } = useToast();
  // The urology dashboard's tiles open a list straight away (?view=stents&stents=overdue, ?queue=ready), 22 Dec 2026
  const [params] = useSearchParams();
  const [view, setView] = useState<"episodes" | "stents">(params.get("view") === "stents" ? "stents" : "episodes");
  const [queue, setQueue] = useState<string>(() => QUEUES.some((x) => x.key === params.get("queue")) ? params.get("queue")! : "waiting");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  // "Add to follow-up" on the patient's page and the urology queue opens here with the patient chosen (?new=, ?stent=)
  const newFor = Number(params.get("new") ?? 0) || undefined;
  const stentFor = Number(params.get("stent") ?? 0) || undefined;
  const [newOpen, setNewOpen] = useState(!!newFor);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const dashQ = useQuery({ queryKey: ["cf-dashboard"], queryFn: () => api.clinicalFollowup.dashboard(), retry: false });
  const finQ = useQuery({ queryKey: ["cf-finance"], queryFn: () => api.clinicalFollowup.finance.summary(), retry: false });
  const postMut = useMutation({
    mutationFn: () => api.clinicalFollowup.finance.postToLedger(),
    onSuccess: (d: any) => { toast({ title: d.posted > 0 ? `Posted ${d.posted} charge(s) to Urology Books` : "Nothing new to post", description: d.posted > 0 ? `₦${Number(d.total).toLocaleString()}` : undefined }); qc.invalidateQueries({ queryKey: ["cf-finance"] }); },
    onError: (e: any) => toast({ title: "Could not post", description: e.message, variant: "destructive" }),
  });
  const denied = (dashQ.error as any)?.status === 403;
  const epListQ = useQuery({
    queryKey: ["cf-episodes", queue, search],
    queryFn: () => api.clinicalFollowup.episodes.list({ queue, q: search || undefined }),
    enabled: !denied,
  });

  if (denied) {
    return (
      <div className="mx-auto max-w-lg py-16">
        <Card><CardContent className="flex flex-col items-center gap-3 p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted"><Lock className="h-6 w-6 text-muted-foreground" /></div>
          <p className="text-lg font-semibold">The Urology department is not open to your account</p>
          <p className="text-sm text-muted-foreground">
            It is switched on for each person on the User Access page. Ask an administrator to give it to you.
            Holding the admin role alone does not open it.
          </p>
        </CardContent></Card>
      </div>
    );
  }

  const ep = dashQ.data?.episodes ?? {};
  const st = dashQ.data?.stents ?? {};
  const episodes: any[] = epListQ.data?.episodes ?? [];

  return (
    <div className="space-y-5">
      <PageHeader icon={ClipboardList} title="Urology follow-up & stents"
        subtitle={dashQ.data?.tenant?.organisation ? `${dashQ.data.tenant.organisation} · investigations, results & stents` : "Investigations, results & stents"}
        actions={<div className="flex items-center gap-2">
          <ShowMeHow only={["clinical-followup"]} />
          <Button size="sm" variant="outline" onClick={() => setSettingsOpen(true)} title="Module settings"><SettingsIcon className="h-4 w-4" /></Button>
          <Button size="sm" onClick={() => setNewOpen(true)}><Plus className="mr-1.5 h-4 w-4" />New follow-up</Button>
        </div>} />

      <div data-tour-id="cf-stats" className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-6">
        <Stat icon={Clock} label="Waiting" value={Number(ep.waiting ?? 0)} tone="warn" />
        <Stat icon={CheckCircle2} label="Ready" value={Number(ep.ready ?? 0)} tone="good" />
        <Stat icon={PhoneCall} label="Awaiting contact" value={Number(ep.awaiting_contact ?? 0)} />
        <Stat icon={Activity} label="Open" value={Number(ep.open_total ?? 0)} />
        <Stat icon={Activity} label="Stents in situ" value={Number(st.in_situ ?? 0)} />
        <Stat icon={Clock} label="Stents due soon" value={Number(st.due_soon ?? 0)} tone="warn" />
        <Stat icon={AlertTriangle} label="Stents overdue" value={Number(st.overdue ?? 0)} tone="bad" />
      </div>

      {finQ.data && (
        <Card className="border-primary/20 bg-primary/[0.03]">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex items-center gap-2 text-sm">
              <ClipboardList className="h-4 w-4 text-primary" />
              <span className="font-semibold">Follow-up charges</span>
              <span className="text-xs text-muted-foreground">· in Urology Books ({finQ.data.entity}), {brand("apart from Royan & Scancare")}</span>
            </div>
            <div className="flex flex-wrap items-center gap-6 text-sm">
              <div><span className="text-xs text-muted-foreground">Billed </span><span className="font-semibold tabular-nums">₦{Number(finQ.data.billed ?? 0).toLocaleString()}</span></div>
              <div><span className="text-xs text-muted-foreground">Paid </span><span className="font-semibold tabular-nums">₦{Number(finQ.data.paid ?? 0).toLocaleString()}</span></div>
              <div><span className="text-xs text-muted-foreground">Outstanding </span><span className={cn("font-semibold tabular-nums", Number(finQ.data.outstanding ?? 0) > 0 && "text-amber-600")}>₦{Number(finQ.data.outstanding ?? 0).toLocaleString()}</span></div>
              <Button size="sm" variant="outline" className="h-8" disabled={postMut.isPending} onClick={() => postMut.mutate()} title="Post billed charges into Urology's books">
                {postMut.isPending ? "Posting…" : "Post to books"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div data-tour-id="cf-view-toggle" className="inline-flex rounded-md border p-0.5 text-xs">
        <button onClick={() => setView("episodes")} className={cn("rounded px-3 py-1", view === "episodes" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>Follow-ups</button>
        <button onClick={() => setView("stents")} className={cn("rounded px-3 py-1", view === "stents" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>Stent registry</button>
      </div>

      {view === "stents" ? <StentRegistry initial={params.get("stents") ?? undefined} newFor={stentFor} /> : (<>
      <div className="flex flex-wrap items-center gap-2">
        {QUEUES.map((qd) => (
          <button key={qd.key} onClick={() => setQueue(qd.key)}
            className={cn("flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
              queue === qd.key ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
            <qd.icon className="h-3 w-3" /> {qd.label}
          </button>
        ))}
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search patient or MRN…" className="h-8 pl-8 text-sm" />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {epListQ.isLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : episodes.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">No follow-up episodes in this queue.</p>
          ) : (
            <div className="divide-y">
              {episodes.map((e) => (
                <button key={e.episode_id} onClick={() => setOpenId(e.episode_id)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{e.patient_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={e.mrn} /></span></p>
                    <p className="truncate text-xs text-muted-foreground">{e.title || "Follow-up"}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {Number(e.overdue) > 0 && <Badge className="bg-rose-600 text-xs text-white hover:bg-rose-600">{e.overdue} late</Badge>}
                    {["no_answer", "wrong_number"].includes(e.last_call) && <span className="text-xs font-medium text-amber-700 dark:text-amber-400">Not reached</span>}
                    <span className="text-xs tabular-nums text-muted-foreground">{e.required_final}/{e.required_total} final</span>
                    <Badge variant="outline" className={cn("text-xs capitalize", EP_STATUS[e.status])}>{pretty(e.status)}</Badge>
                  </div>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      </>)}

      {openId != null && <EpisodePanel episodeId={openId} onClose={() => { setOpenId(null); qc.invalidateQueries({ queryKey: ["cf-episodes"] }); qc.invalidateQueries({ queryKey: ["cf-dashboard"] }); }} />}
      {newOpen && <NewFollowup patientId={newFor} onClose={() => setNewOpen(false)} onCreated={(id) => { setNewOpen(false); setOpenId(id); qc.invalidateQueries({ queryKey: ["cf-episodes"] }); }} />}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["cf-settings"], queryFn: () => api.clinicalFollowup.settings.get() });
  const [days, setDays] = useState("");
  const [window, setWindow] = useState("");
  const [overdueDaily, setOverdueDaily] = useState(true);
  const [whatsapp, setWhatsapp] = useState(false);
  const [loaded, setLoaded] = useState(false);
  if (q.data && !loaded) {
    setDays((q.data.stent_reminder_days_before ?? []).join(", "));
    setWindow(String(q.data.stent_due_soon_window ?? 14));
    setOverdueDaily(!!q.data.stent_overdue_daily);
    setWhatsapp((q.data.external_channels ?? []).includes("whatsapp"));
    setLoaded(true);
  }
  const save = useMutation({
    mutationFn: (approve: boolean) => api.clinicalFollowup.settings.update({
      stent_reminder_days_before: days.split(",").map((d) => parseInt(d.trim(), 10)).filter((n) => !isNaN(n)),
      stent_due_soon_window: parseInt(window, 10) || 14,
      stent_overdue_daily: overdueDaily,
      external_channels: whatsapp ? ["whatsapp"] : [],
      approve_reminders: approve,
    }),
    onSuccess: () => { toast({ title: "Settings saved" }); onClose(); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Urology follow-up settings</DialogTitle></DialogHeader>
        {q.isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
          <div className="space-y-3 py-1">
            <div className="space-y-1"><Label className="text-xs">Stent reminder days before removal</Label>
              <Input value={days} onChange={(e) => setDays(e.target.value)} placeholder="e.g. 14, 7, 1" />
              <p className="text-xs text-muted-foreground">Comma-separated. A reminder is raised at each of these, on the due date, then {overdueDaily ? "daily once overdue" : "once overdue"}.</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label className="text-xs">"Due soon" window (days)</Label><Input type="number" value={window} onChange={(e) => setWindow(e.target.value)} /></div>
              <label className="flex items-center gap-2 pt-5 text-sm"><input type="checkbox" checked={overdueDaily} onChange={(e) => setOverdueDaily(e.target.checked)} /> Daily when overdue</label>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} /> Also send reminders by WhatsApp (needs provider + patient consent)</label>
            <div className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
              {q.data?.reminders_approved_at ? <>Reminder schedule signed off {new Date(q.data.reminders_approved_at).toLocaleDateString()}.</> : <>The reminder schedule is not yet clinically signed off.</>}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate(false)}>Save</Button>
          <Button disabled={save.isPending} onClick={() => save.mutate(true)} title="Save and record clinical sign-off">Save &amp; sign off</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EpisodePanel({ episodeId, onClose }: { episodeId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["cf-episode", episodeId], queryFn: () => api.clinicalFollowup.episodes.get(episodeId) });
  const chargesQ = useQuery({ queryKey: ["cf-episode-charges", episodeId], queryFn: () => api.clinicalFollowup.finance.episodeCharges(episodeId) });
  const [addOpen, setAddOpen] = useState(false);
  const [resultFor, setResultFor] = useState<any | null>(null);
  const [chargeOpen, setChargeOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [action, setAction] = useState<null | "review" | "contact" | "early" | "complete">(null);
  const [waiveFor, setWaiveFor] = useState<any | null>(null);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [viewFor, setViewFor] = useState<any | null>(null);
  const staffQ = useQuery({ queryKey: ["cf-staff"], queryFn: () => api.clinicalFollowup.staff(), staleTime: 300_000 });
  const staffMap = useMemo(() => Object.fromEntries((staffQ.data?.staff ?? []).map((s: any) => [s.id, s.email.split("@")[0]])), [staffQ.data]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["cf-episode", episodeId] }); qc.invalidateQueries({ queryKey: ["cf-dashboard"] }); qc.invalidateQueries({ queryKey: ["cf-episodes"] }); };
  const refreshCharges = () => { qc.invalidateQueries({ queryKey: ["cf-episode-charges", episodeId] }); qc.invalidateQueries({ queryKey: ["cf-finance"] }); };
  const charges: any[] = chargesQ.data?.charges ?? [];

  const e = q.data?.episode; const patient = q.data?.patient; const invs: any[] = q.data?.investigations ?? []; const r = q.data?.readiness;
  const contacts: any[] = q.data?.contacts ?? []; const reviews: any[] = q.data?.reviews ?? [];
  const status = e?.status;

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-2xl lg:max-w-[52vw]">
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle className="text-base">{patient?.name ?? "Episode"} <span className="font-mono text-xs text-muted-foreground"><Mrn v={patient?.mrn} /></span></SheetTitle>
          {e && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Badge variant="outline" className={cn("text-xs capitalize", EP_STATUS[e.status])}>{pretty(e.status)}</Badge>
              <span className="text-xs text-muted-foreground">{e.title || "Follow-up"}</span>
              <span className="text-xs text-muted-foreground">· Owner: <span className="font-medium text-foreground">{e.owner_team || staffMap[e.owner_user_id] || (e.owner_user_id ? "assigned" : "unassigned")}</span></span>
              <button onClick={() => setReassignOpen(true)} className="text-xs text-primary hover:underline">Reassign</button>
            </div>
          )}
        </SheetHeader>

        {q.isLoading ? <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
          <div className="space-y-4 px-5 py-4">
            {/* Readiness banner — derived by the backend */}
            {r && (
              <div className={cn("rounded-lg border px-3 py-2.5 text-sm",
                r.all_required_final ? "border-emerald-500/40 bg-emerald-500/10" : "border-amber-500/40 bg-amber-500/10")}>
                {r.required_total === 0 ? "No required investigations yet — add the tests this follow-up depends on."
                  : r.all_required_final ? <span className="font-medium text-emerald-700 dark:text-emerald-400">All {r.required_total} required results are final — ready for review.</span>
                  : <span><span className="font-medium text-amber-700 dark:text-amber-400">{r.required_final} of {r.required_total} required results final.</span> Waiting for: {r.outstanding.map((o: any) => o.test_name).join(", ")}.</span>}
              </div>
            )}

            {/* Status-driven actions — the backend owns the transitions */}
            <div className="flex flex-wrap gap-2">
              {status === "ready_for_review" && <Button size="sm" onClick={() => setAction("review")}>Review</Button>}
              {(status === "waiting_for_results" || status === "draft") && <Button size="sm" variant="outline" onClick={() => setAction("early")}>Contact early…</Button>}
              {(status === "awaiting_contact" || status === "contacted") && <Button size="sm" onClick={() => setAction("contact")}><PhoneCall className="mr-1.5 h-3.5 w-3.5" />Log contact</Button>}
              {(status === "awaiting_contact" || status === "contacted") && <Button size="sm" variant="outline" onClick={() => setAction("complete")}>Complete</Button>}
              {/* Reach the patient directly — SMS/email via Termii, editable preview, then send. */}
              {patient?.patient_id && <Button size="sm" variant="outline" onClick={() => setNotifyOpen(true)}><Send className="mr-1.5 h-3.5 w-3.5" />Notify patient</Button>}
            </div>

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Investigations</h3>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setAddOpen(true)}><Plus className="mr-1 h-3 w-3" />Add</Button>
              </div>
              {invs.length === 0 ? <p className="py-3 text-center text-xs text-muted-foreground">No investigations yet.</p> : (
                <div className="divide-y rounded-md border">
                  {invs.map((i) => (
                    <div key={i.investigation_id} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 text-sm">
                          {i.type === "radiology" ? <ScanLine className="h-3.5 w-3.5 text-muted-foreground" /> : <FlaskConical className="h-3.5 w-3.5 text-muted-foreground" />}
                          <span className="truncate">{i.test_name}</span>
                          {i.required_for_readiness && i.membership_status === "active" && <span className="text-xs text-muted-foreground">· required</span>}
                        </p>
                        <p className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className={cn("capitalize", INV_STATUS[i.status])}>{pretty(i.status)}{i.membership_status !== "active" ? ` · ${i.membership_status}` : ""}</span>
                          {i.source_table && <Badge variant="outline" className="h-5 px-1.5 text-[11px]">{i.source_table === "royan_lab_orders" ? brand("Royan lab") : brand("Scancare")}</Badge>}
                          {i.done_outside && <Badge variant="outline" className="h-5 px-1.5 text-[11px]">Done elsewhere</Badge>}
                          {i.status !== "finalised" && i.expected_by && <span className="text-muted-foreground">expected by {shortDate(i.expected_by)}</span>}
                          {i.overdue && <Badge className="h-5 bg-rose-600 px-1.5 text-[11px] text-white hover:bg-rose-600">Late</Badge>}
                        </p>
                        {i.result_summary && <p className="truncate text-xs text-muted-foreground" title={i.result_summary}>{shortResult(i.result_summary)}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {i.membership_status === "active" && i.required_for_readiness && i.status !== "finalised" && (
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" onClick={() => setWaiveFor(i)}>Waive</Button>
                        )}
                        {i.status === "finalised" && i.result_summary && (
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setViewFor(i)}>View</Button>
                        )}
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setResultFor(i)}>
                          {i.status === "finalised" ? "Amend" : "Result"}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Charges — the module's own books (CLF), kept out of Royan's and Scancare's. */}
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Charges <span className="font-normal text-muted-foreground">· Urology Books</span></h3>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setPayOpen(true)}><Wallet className="mr-1 h-3 w-3" />Record payment</Button>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setChargeOpen(true)}><Plus className="mr-1 h-3 w-3" />Record charge</Button>
                </div>
              </div>
              {charges.length === 0 ? <p className="py-2 text-center text-xs text-muted-foreground">No charges on this episode.</p> : (
                <div className="divide-y rounded-md border">
                  {charges.map((c) => (
                    <div key={c.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                      <span className={cn("min-w-0 truncate", c.status === "void" && "text-muted-foreground line-through")}>{c.description}</span>
                      <span className="shrink-0 tabular-nums">₦{Number(c.amount).toLocaleString()} <Badge variant="outline" className="ml-1 text-xs capitalize">{pretty(c.status)}</Badge></span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {(contacts.length > 0 || reviews.length > 0) && (
              <section>
                <h3 className="mb-1.5 text-sm font-semibold">History</h3>
                <div className="space-y-1.5">
                  {reviews.map((rv) => (
                    <div key={`rv${rv.id}`} className="flex items-start gap-2 text-xs">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <span><span className="font-medium">Review:</span> {pretty(rv.outcome)}{rv.notes ? ` — ${rv.notes}` : ""} <span className="text-muted-foreground">· {new Date(rv.reviewed_at).toLocaleString()}</span></span>
                    </div>
                  ))}
                  {contacts.map((c) => (
                    <div key={`ct${c.id}`} className="flex items-start gap-2 text-xs">
                      <PhoneCall className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", c.outcome === "reached" ? "text-emerald-600" : "text-muted-foreground")} />
                      <span><span className="font-medium capitalize">{pretty(c.method)}:</span> {pretty(c.outcome)}{c.notes ? ` — ${c.notes}` : ""} <span className="text-muted-foreground">· {new Date(c.attempted_at).toLocaleString()}</span></span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {patient && (
              <section>
                <h3 className="mb-1.5 text-sm font-semibold">Patient</h3>
                <div className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
                  <div>MRN <Mrn v={patient.mrn} /> · {patient.gender ?? "—"}{patient.date_of_birth ? ` · DOB ${new Date(patient.date_of_birth).toLocaleDateString()}` : ""}</div>
                  {patient.hmo_provider && <div>HMO: {patient.hmo_provider}</div>}
                </div>
              </section>
            )}
          </div>
        )}
      </SheetContent>

      {addOpen && <AddInvestigation episodeId={episodeId} patientId={patient?.patient_id} onClose={() => setAddOpen(false)} onDone={() => { setAddOpen(false); refresh(); }} />}
      {patient?.patient_id && (
        <NotifyPatientDialog
          open={notifyOpen}
          onOpenChange={setNotifyOpen}
          patientId={patient.patient_id}
          patientName={patient.name}
          testName={r?.outstanding?.[0]?.test_name}
        />
      )}
      {resultFor && <ResultDialog inv={resultFor} onClose={() => setResultFor(null)} onDone={() => { setResultFor(null); refresh(); qc.invalidateQueries({ queryKey: ["cf-dashboard"] }); }} />}
      {viewFor && <ResultView inv={viewFor} patient={patient} episode={e} onClose={() => setViewFor(null)} />}
      {chargeOpen && <RecordCharge episodeId={episodeId} onClose={() => setChargeOpen(false)} onDone={() => { setChargeOpen(false); refreshCharges(); }} />}
      {payOpen && patient && <PayDialog patientId={patient.patient_id} onClose={() => setPayOpen(false)} onDone={() => { setPayOpen(false); refreshCharges(); }} />}
      {action && <ActionDialog kind={action} episodeId={episodeId} onClose={() => setAction(null)} onDone={() => { setAction(null); refresh(); }} />}
      {waiveFor && <WaiveDialog episodeId={episodeId} inv={waiveFor} onClose={() => setWaiveFor(null)} onDone={() => { setWaiveFor(null); refresh(); }} />}
      {reassignOpen && <ReassignDialog episodeId={episodeId} staff={staffQ.data?.staff ?? []} onClose={() => setReassignOpen(false)} onDone={() => { setReassignOpen(false); refresh(); }} />}
    </Sheet>
  );
}

function ReassignDialog({ episodeId, staff, onClose, onDone }: { episodeId: number; staff: any[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [mode, setMode] = useState<"clinician" | "team">("clinician");
  const [owner, setOwner] = useState("");
  const [team, setTeam] = useState("");
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => api.clinicalFollowup.episodes.reassign(episodeId, mode === "clinician"
      ? { owner_user_id: owner, reason: reason.trim() }
      : { owner_team: team.trim(), reason: reason.trim() }),
    onSuccess: () => { toast({ title: "Episode reassigned" }); onDone(); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  const ready = reason.trim().length >= 3 && (mode === "clinician" ? !!owner : team.trim().length > 0);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Reassign episode</DialogTitle></DialogHeader>
        <div className="space-y-3 py-1">
          <div className="inline-flex rounded-md border p-0.5 text-xs">
            <button onClick={() => setMode("clinician")} className={cn("rounded px-3 py-1", mode === "clinician" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>A clinician</button>
            <button onClick={() => setMode("team")} className={cn("rounded px-3 py-1", mode === "team" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>A team</button>
          </div>
          {mode === "clinician" ? (
            <div className="space-y-1"><Label className="text-xs">Clinician</Label>
              <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={owner} onChange={(e) => setOwner(e.target.value)}>
                <option value="">Select…</option>
                {staff.map((s) => <option key={s.id} value={s.id}>{s.email} ({s.roles.join(", ")})</option>)}
              </select></div>
          ) : (
            <div className="space-y-1"><Label className="text-xs">Team</Label><Input value={team} onChange={(e) => setTeam(e.target.value)} placeholder="e.g. Follow-up Coordinators" /></div>
          )}
          <div className="space-y-1"><Label className="text-xs">Reason (required)</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why reassign" /></div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Reassign"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ActionDialog({ kind, episodeId, onClose, onDone }: { kind: "review" | "contact" | "early" | "complete"; episodeId: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [reviewOutcome, setReviewOutcome] = useState("contact_patient");
  const [method, setMethod] = useState("phone");
  const [outcome, setOutcome] = useState("reached");
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const title = { review: "Doctor review", contact: "Log a contact attempt", early: "Contact before all results", complete: "Complete episode" }[kind];
  const m = useMutation({
    mutationFn: () => {
      if (kind === "review") return api.clinicalFollowup.episodes.review(episodeId, { outcome: reviewOutcome, notes: notes.trim() || undefined });
      if (kind === "contact") return api.clinicalFollowup.episodes.contact(episodeId, { method, outcome, notes: notes.trim() || undefined });
      if (kind === "early") return api.clinicalFollowup.episodes.earlyContact(episodeId, reason.trim());
      return api.clinicalFollowup.episodes.complete(episodeId, reason.trim() || "completed");
    },
    onSuccess: () => { toast({ title: "Saved" }); onDone(); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  const ready = kind === "early" ? reason.trim().length >= 3 : true;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="space-y-3 py-1">
          {kind === "review" && (
            <div className="space-y-1"><Label className="text-xs">Outcome</Label>
              <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={reviewOutcome} onChange={(e) => setReviewOutcome(e.target.value)}>
                <option value="contact_patient">Contact the patient</option><option value="no_action">No action — close</option>
                <option value="repeat_test">Repeat a test</option><option value="refer">Refer</option><option value="close">Close</option><option value="other">Other</option>
              </select></div>
          )}
          {kind === "contact" && (<>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label className="text-xs">Method</Label>
                <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={method} onChange={(e) => setMethod(e.target.value)}>
                  {["phone", "sms", "whatsapp", "email", "in_person", "other"].map((x) => <option key={x} value={x} className="capitalize">{x.replace("_", " ")}</option>)}
                </select></div>
              <div className="space-y-1"><Label className="text-xs">Outcome</Label>
                <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                  {["reached", "no_answer", "wrong_number", "callback_requested", "declined", "other"].map((x) => <option key={x} value={x}>{x.replace("_", " ")}</option>)}
                </select></div>
            </div>
            <p className="text-xs text-muted-foreground">Only <span className="font-medium">reached</span> moves the episode to contacted; other outcomes keep it in the queue.</p>
          </>)}
          {(kind === "early") && (
            <div className="space-y-1"><Label className="text-xs">Reason (required)</Label>
              <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why contact before all results are final" />
              <p className="text-xs text-muted-foreground">This is an audited exception. It does not change any test's status; the outstanding tests stay pending.</p>
            </div>
          )}
          {kind === "complete" && (
            <div className="space-y-1"><Label className="text-xs">Note (optional)</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Closing note" /></div>
          )}
          {(kind === "review" || kind === "contact") && (
            <div className="space-y-1"><Label className="text-xs">Notes</Label><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WaiveDialog({ episodeId, inv, onClose, onDone }: { episodeId: number; inv: any; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => api.clinicalFollowup.episodes.setRequirement(episodeId, { investigation_id: inv.investigation_id, membership_status: "waived", reason: reason.trim() }),
    onSuccess: () => { toast({ title: "Investigation waived" }); onDone(); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Waive “{inv.test_name}”</DialogTitle></DialogHeader>
        <div className="space-y-2 py-1">
          <Label className="text-xs">Reason (required)</Label>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this test is no longer required" />
          <p className="text-xs text-muted-foreground">It stays on record (waived, with this reason) but no longer blocks readiness.</p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Waive"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Chosen = { key: string; type: "laboratory" | "radiology"; test_name: string; source_table?: string; source_id?: number };
const daysFromNow = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

/**
 * Add tests and scans (UroFollow minutes, 22 Dec 2026): several at once. Ordered at Royan: the patient's lab tests and
 * scans ordered on their visits (last week's start ticked); each completes by itself when the laboratory verifies its
 * result or Scancare reports the scan. Done elsewhere: search and pick; each waits until its result is entered by hand.
 * Every test has the date its result is expected by, so a late one shows in red.
 */
function AddInvestigation({ episodeId, patientId, onClose, onDone }: { episodeId: number; patientId?: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [tab, setTab] = useState<"royan" | "outside">("royan");
  const [kind, setKind] = useState<"laboratory" | "radiology">("laboratory");
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState<Chosen[]>([]);
  const [expected, setExpected] = useState(daysFromNow(7));
  const [required, setRequired] = useState(true);
  const ordersQ = useQuery({ queryKey: ["cf-royan-orders", patientId], queryFn: () => api.clinicalFollowup.patients.royanOrders(patientId!), enabled: !!patientId });
  const orders: any[] = ordersQ.data?.orders ?? [];
  const fromOrder = (o: any): Chosen => ({ key: `${o.source_table}:${o.source_id}`, type: o.type, test_name: o.test_name, source_table: o.source_table, source_id: o.source_id });
  useEffect(() => {
    if (!ordersQ.data) return;
    const week = Date.now() - 7 * 864e5;
    const recent = orders.filter((o) => !o.tracked && new Date(o.ordered_at).getTime() >= week).map(fromOrder);
    setChosen((c) => (c.length ? c : recent));
    if (!orders.some((o) => !o.tracked)) setTab("outside");
  }, [ordersQ.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const has = (k: string) => chosen.some((c) => c.key === k);
  const toggle = (c: Chosen) => setChosen((s) => (has(c.key) ? s.filter((x) => x.key !== c.key) : [...s, c]));
  const m = useMutation({
    mutationFn: () => api.clinicalFollowup.episodes.addInvestigations(episodeId, chosen.map((c) => ({
      type: c.type, test_name: c.test_name, source_table: c.source_table, source_id: c.source_id, done_outside: !c.source_table,
      expected_by: expected || undefined, required_for_readiness: required }))),
    onSuccess: (d: any) => {
      toast({ title: `${d?.added ?? chosen.length} added to the follow-up`,
        description: chosen.some((c) => c.source_table) ? brand("Royan's tests complete by themselves when their results are ready.") : "Enter each result when the patient brings it." });
      onDone();
    },
    onError: (e: any) => toast({ title: "Not added", description: e.message, variant: "destructive" }),
  });
  const tabBtn = (k: "royan" | "outside", label: string) => (
    <button onClick={() => setTab(k)} className={cn("flex-1 rounded-md border px-3 py-1.5 text-sm", tab === k ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>{label}</button>
  );
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Add tests and scans</DialogTitle></DialogHeader>
        <div className="space-y-3 py-1">
          <div className="flex gap-2">{tabBtn("royan", brand("Ordered at Royan"))}{tabBtn("outside", "Done elsewhere")}</div>
          {tab === "royan" ? (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">Tick the ones to follow. Each completes by itself when its result is ready. Not ordered yet? Order it on the visit (Order lab or Order scan); it then shows here.</p>
              {ordersQ.isLoading ? <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
                : !orders.length ? <p className="rounded-md border px-3 py-4 text-center text-sm text-muted-foreground">{brand("No lab tests or scans ordered at Royan in the last four months.")}</p>
                : <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">{orders.map((o) => {
                    const c = fromOrder(o);
                    return (
                      <li key={c.key}>
                        <label className={cn("flex items-center gap-2.5 px-3 py-2 text-sm", o.tracked ? "opacity-60" : "cursor-pointer hover:bg-muted/50")}>
                          <input type="checkbox" className="h-4 w-4" disabled={o.tracked} checked={has(c.key)} onChange={() => toggle(c)} />
                          {o.type === "radiology" ? <ScanLine className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <FlaskConical className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                          <span className="min-w-0 flex-1 truncate">{o.test_name}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{shortDate(o.ordered_at)}</span>
                          <span className={cn("shrink-0 text-xs font-medium", o.tracked ? "text-muted-foreground" : o.result_ready ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>
                            {o.tracked ? "Already followed" : o.result_ready ? "Result ready" : "Waiting"}</span>
                        </label>
                      </li>
                    );
                  })}</ul>}
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">The patient has it done elsewhere and brings the result. Pick as many as needed; enter each result with Result when it comes.</p>
              <div className="flex gap-2">
                {(["laboratory", "radiology"] as const).map((t) => (
                  <button key={t} onClick={() => setKind(t)} className={cn("rounded-full border px-3 py-1 text-xs", kind === t ? "border-primary bg-primary/10 font-semibold text-primary" : "border-input bg-card text-foreground hover:border-primary")}>{t === "laboratory" ? "Lab test" : "Scan"}</button>
                ))}
              </div>
              <CatalogCombobox
                key={kind}
                value={text}
                onChange={setText}
                onSelect={(o) => { const c: Chosen = { key: `out:${kind}:${o.label}`, type: kind, test_name: o.label }; if (!has(c.key)) setChosen((s) => [...s, c]); setText(""); }}
                queryKey={`cf-add-${kind}`}
                fetcher={(q) => kind === "laboratory" ? api.hospital.lab.searchCatalog(q) : api.hospital.clinical.searchRadiologyCatalog(q)}
                mapResults={(d) => (d?.tests ?? []).map((t: any) => ({ id: t.id, label: t.name }))}
                placeholder={kind === "laboratory" ? "Search lab tests (e.g. PSA)" : "Search scans (e.g. KUB ultrasound)"}
              />
            </div>
          )}
          {chosen.length > 0 && (
            <div className="space-y-1">
              <Label className="text-xs">Chosen ({chosen.length})</Label>
              <div className="flex flex-wrap gap-1.5">{chosen.map((c) => (
                <span key={c.key} className="inline-flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pl-2.5 pr-1 text-xs">
                  {c.test_name}<span className="text-muted-foreground">· {c.source_table ? brand("Royan") : "elsewhere"}</span>
                  <button aria-label={`Take off ${c.test_name}`} onClick={() => toggle(c)} className="rounded-full p-0.5 hover:bg-muted"><X className="h-3 w-3" /></button>
                </span>
              ))}</div>
            </div>
          )}
          <div className="grid grid-cols-2 items-end gap-3">
            <div className="space-y-1"><Label className="text-xs">Result expected by</Label><Input type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></div>
            <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /> Needed before the doctor reviews</label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!chosen.length || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Adding…" : `Add ${chosen.length || ""}`.trim()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type CfParamRow = { name: string; value: string; unit: string; reference_range: string };

/**
 * Result entry for a follow-up investigation — mirrors how the lab and radiology
 * record results (the client's ask). A new LAB result opens structured parameter
 * lines pre-filled from the test's template (names, units, normal ranges — the
 * clinician only types values); a new RADIOLOGY result offers a report template
 * to load and edit. Either way it composes into the result the readiness engine
 * reads. Free text stays one click away, and amendments edit the saved text.
 */
const RAD_MODALITIES = ["xray", "ultrasound", "ct", "mri", "ecg", "echo", "fluoroscopy", "mammography", "endoscopy", "other"];

/** Split a radiology template into its findings and its conclusion/impression, so each lands in the right field. */
function splitRadTemplate(text: string): { findings: string; impression: string } {
  const t = (text ?? "").replace(/\r\n/g, "\n");
  // The first line that starts an impression/conclusion/opinion section — everything from there is the impression.
  const m = t.match(/^[ \t]*(IMPRESSION|CONCLUSION|OPINION|COMMENT)S?\s*:?\s*/im);
  if (!m || m.index == null) return { findings: t.trim(), impression: "" };
  return { findings: t.slice(0, m.index).trim(), impression: t.slice(m.index + m[0].length).trim() };
}

/**
 * Radiology result entry — the counterpart to the lab's structured table. The team browses the hospital's existing
 * report templates (searchable, filterable by modality) and inserts one into the report with a click, exactly like
 * the doctors' SOAP-note templates; then fills in the blanks. Findings and Impression are kept apart so the printed
 * report reads like every other Scancare report.
 */
function RadiologyResultEditor({ report, setReport, impression, setImpression, modalityHint }: {
  report: string; setReport: (v: string | ((r: string) => string)) => void;
  impression: string; setImpression: (v: string) => void; modalityHint?: string;
}) {
  const [search, setSearch] = useState("");
  const [modality, setModality] = useState<string>(
    modalityHint && RAD_MODALITIES.includes(String(modalityHint).toLowerCase()) ? String(modalityHint).toLowerCase() : "all",
  );
  const [showTemplates, setShowTemplates] = useState(true);

  const q = useQuery({
    queryKey: ["cf-rad-templates", search, modality],
    queryFn: () => api.hospital.radiology.listTemplates({ search: search.trim() || undefined, modality: modality === "all" ? undefined : modality }),
    staleTime: 120_000,
  });
  const templates: any[] = q.data?.templates ?? [];

  // A template often holds both the findings and a trailing conclusion/impression. Route each part to its own field
  // so the report prints with a proper Findings section and a separate Impression — the way a radiology report reads.
  const insert = (t: any) => {
    const { findings, impression: imp } = splitRadTemplate(t.template_text ?? "");
    setReport((r) => (r.trim() ? `${r.trim()}\n\n${findings}` : findings));
    if (imp) setImpression(impression.trim() ? `${impression.trim()}\n\n${imp}` : imp);
  };

  return (
    <div className="space-y-2">
      <div className="rounded-md border bg-muted/20">
        <button type="button" onClick={() => setShowTemplates((v) => !v)}
          className="flex w-full items-center justify-between px-2.5 py-1.5 text-xs font-medium">
          <span className="flex items-center gap-1.5"><FileStack className="h-3.5 w-3.5" /> Insert a report template</span>
          <span className="text-muted-foreground">{showTemplates ? "Hide" : "Show"}</span>
        </button>
        {showTemplates && (
          <div className="space-y-2 border-t px-2.5 py-2">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search templates…" className="h-8 pl-8 text-xs" />
              </div>
              <select value={modality} onChange={(e) => setModality(e.target.value)} className="h-8 rounded-md border bg-background px-2 text-xs capitalize">
                <option value="all">All modalities</option>
                {RAD_MODALITIES.map((m) => <option key={m} value={m} className="capitalize">{m}</option>)}
              </select>
            </div>
            <div className="max-h-44 divide-y overflow-y-auto rounded-md border bg-background">
              {q.isLoading ? (
                <div className="flex justify-center py-5"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
              ) : templates.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">No templates match — type the report below, or clear the filters.</p>
              ) : templates.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-2 px-2 py-1.5">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium">{t.variant_name}</p>
                    <p className="truncate text-[10px] uppercase text-muted-foreground">{[t.modality, t.body_part].filter(Boolean).join(" · ")}</p>
                  </div>
                  <Button type="button" size="sm" variant="outline" className="h-6 shrink-0 gap-1 text-[11px]" onClick={() => insert(t)}>
                    <Plus className="h-3 w-3" /> Insert
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="space-y-1">
        <Label className="text-xs">Findings</Label>
        <Textarea rows={9} value={report} onChange={(e) => setReport(e.target.value)}
          placeholder="Describe the findings — insert a template above, then fill in the blanks and change anything that differs for this patient." />
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Impression</Label>
        <Textarea rows={3} value={impression} onChange={(e) => setImpression(e.target.value)} placeholder="Conclusion / impression" />
      </div>
    </div>
  );
}

function ResultDialog({ inv, onClose, onDone }: { inv: any; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const isLab = String(inv.type ?? "").toLowerCase() === "laboratory";
  const amending = inv.status === "finalised";
  const [mode, setMode] = useState<"structured" | "text">(isLab && !amending ? "structured" : "text");
  const [summary, setSummary] = useState(inv.result_payload?.report ?? inv.result_summary ?? "");
  const [impression, setImpression] = useState(inv.result_payload?.impression ?? "");
  const [params, setParams] = useState<CfParamRow[]>([]);

  // Lab: the test's parameter template (names/units/ranges filled in, values blank).
  const labParamsQ = useQuery({
    queryKey: ["cf-lab-params", inv.test_name],
    queryFn: () => api.hospital.lab.parameters(inv.test_name),
    enabled: isLab && !amending,
    staleTime: 300_000,
  });
  useEffect(() => {
    if (!(isLab && !amending) || !labParamsQ.data) return;
    const rows: any[] = labParamsQ.data.parameters ?? [];
    setParams(rows.length
      ? rows.map((r) => ({ name: r.name ?? "", value: "", unit: r.unit ?? "", reference_range: r.reference_range ?? "" }))
      : [{ name: inv.test_name ?? "", value: "", unit: "", reference_range: "" }]);
  }, [labParamsQ.data, isLab, amending, inv.test_name]);

  const upd = (i: number, k: keyof CfParamRow, v: string) => setParams((ps) => ps.map((p, j) => j === i ? { ...p, [k]: v } : p));
  const structuredRows = params.filter((p) => p.name.trim() && p.value.trim());
  const composedLab = structuredRows
    .map((p) => `${p.name.trim()}: ${p.value.trim()}${p.unit.trim() ? " " + p.unit.trim() : ""}${p.reference_range.trim() ? ` (ref ${p.reference_range.trim()})` : ""}`)
    .join("; ");
  const useStructuredLab = mode === "structured" && isLab;

  // Compose what gets saved: structured lab analytes, a radiology findings + impression report, or free text.
  // result_payload keeps the parts discrete so the printed report renders them in proper columns / sections.
  let resultText: string;
  let resultPayload: Record<string, any> | undefined;
  if (useStructuredLab) {
    resultText = composedLab;
    resultPayload = { analytes: structuredRows.map((p) => ({ name: p.name.trim(), value: p.value.trim(), unit: p.unit.trim() || null, reference_range: p.reference_range.trim() || null })) };
  } else if (!isLab) {
    const radReport = summary.trim();
    const radImpression = impression.trim();
    resultText = [radReport, radImpression ? `IMPRESSION: ${radImpression}` : ""].filter(Boolean).join("\n\n");
    resultPayload = { report: radReport || null, impression: radImpression || null };
  } else {
    resultText = summary.trim();
    resultPayload = undefined;
  }

  const save = useMutation({
    mutationFn: (finalise: boolean) => api.clinicalFollowup.investigations.enterResult(inv.investigation_id, { result_summary: resultText, result_payload: resultPayload, finalise, amend_reason: amending ? "amended" : undefined }),
    onSuccess: () => { toast({ title: "Result saved" }); onDone(); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader><DialogTitle>{inv.test_name} — result</DialogTitle></DialogHeader>
        <div className="space-y-2 py-1">
          {isLab && (
            <div className="flex items-center justify-between">
              <Label className="text-xs">Results</Label>
              {!amending && (
                <button type="button" className="text-xs text-primary hover:underline" onClick={() => setMode(mode === "structured" ? "text" : "structured")}>
                  {mode === "structured" ? "Enter as free text" : "Enter as structured lines"}
                </button>
              )}
            </div>
          )}

          {isLab ? (
            !amending && mode === "structured" ? (
              <div className="space-y-1.5">
                <div className="grid grid-cols-[1fr_84px_64px_96px_20px] gap-1.5 px-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                  <span>Investigation</span><span>Value</span><span>Unit</span><span>Normal range</span><span />
                </div>
                {labParamsQ.isLoading && <p className="text-xs text-muted-foreground">Loading the test's lines…</p>}
                {params.map((p, i) => (
                  <div key={i} className="grid grid-cols-[1fr_84px_64px_96px_20px] items-center gap-1.5">
                    <Input className="h-8 text-xs" value={p.name} onChange={(e) => upd(i, "name", e.target.value)} placeholder="Parameter" />
                    <Input className="h-8 text-xs" value={p.value} onChange={(e) => upd(i, "value", e.target.value)} placeholder="value" />
                    <Input className="h-8 text-xs" value={p.unit} onChange={(e) => upd(i, "unit", e.target.value)} />
                    <Input className="h-8 text-xs" value={p.reference_range} onChange={(e) => upd(i, "reference_range", e.target.value)} />
                    <button type="button" onClick={() => setParams((ps) => ps.filter((_, j) => j !== i))} className="text-muted-foreground hover:text-destructive"><X className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
                <Button type="button" size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => setParams((ps) => [...ps, { name: "", value: "", unit: "", reference_range: "" }])}>
                  <Plus className="h-3 w-3" /> Add line
                </Button>
              </div>
            ) : (
              <Textarea rows={4} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Findings / values" />
            )
          ) : (
            <RadiologyResultEditor
              report={summary} setReport={setSummary}
              impression={impression} setImpression={setImpression}
              modalityHint={inv.modality}
            />
          )}

          <p className="text-xs text-muted-foreground">
            Only a <span className="font-medium">finalised</span> result counts towards readiness. Finalising the last
            required test moves the episode to Ready for review.
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="outline" disabled={save.isPending || !resultText} onClick={() => save.mutate(false)}>Save preliminary</Button>
          <Button disabled={save.isPending || !resultText} onClick={() => save.mutate(true)}>{save.isPending ? "Saving…" : "Finalise"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Parse a legacy composed summary ("Name: value unit (ref range); …") back into report rows (fallback only —
 *  new results carry structured analytes in result_payload). */
function parseResultRows(summary: string): { rows: { name: string; value: string; range?: string }[]; text: string } {
  const s = (summary ?? "").trim();
  if (!s) return { rows: [], text: "" };
  const parts = s.split(/;\s+/).map((x) => x.trim()).filter(Boolean);
  const rows = parts.map((p) => {
    const m = p.match(/^(.+?):\s*(.*?)(?:\s*\(ref\s*(.+?)\))?$/i);
    return m ? { name: m[1].trim(), value: m[2].trim(), range: m[3]?.trim() } : { name: "", value: p };
  });
  const structured = rows.length > 1 || (rows.length === 1 && !!rows[0].name);
  return structured ? { rows, text: "" } : { rows: [], text: s };
}

function ageGender(patient: any): string {
  const dob = patient?.dob ?? patient?.date_of_birth;
  const sex = patient?.sex ?? patient?.gender;
  let age = "";
  if (dob) {
    const y = Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 24 * 3600 * 1000));
    if (!isNaN(y)) age = `${y} yrs`;
  }
  return [age, sex].filter(Boolean).join(" / ");
}

/**
 * View a finalised result as the hospital's standard Scancare/Royan letterheaded report — the same sheet every
 * other department prints (components/reports/ResultReport), so a follow-up result looks exactly like a lab or scan
 * report. Lab results render in Investigation / Observed value / Units / Normal range columns; radiology renders as
 * a narrative report. Print / export opens it in its own window to save as PDF or share with the patient.
 */
function ResultView({ inv, patient, episode, onClose }: { inv: any; patient: any; episode: any; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  const isLab = String(inv.type ?? "").toLowerCase() === "laboratory";
  // A follow-up result belongs to Royan, but let the user print it on another letterhead if they need to.
  const [brand, setBrand] = useState<Brand>("");

  // Prefer the structured analytes saved with the result; fall back to parsing the summary for older results.
  const payloadRows: any[] = Array.isArray(inv.result_payload?.analytes) ? inv.result_payload.analytes : [];
  const { rows: parsedRows, text } = parseResultRows(inv.result_summary ?? "");
  const labRows = (payloadRows.length
    ? payloadRows.map((a) => ({ name: a.name, value: a.value ?? a.observed_value, unit: a.unit, range: a.reference_range }))
    : parsedRows.map((r) => ({ name: r.name, value: r.value, unit: "", range: r.range }))
  ).map((r) => ({ ...r, flag: "" }));

  const patientMeta = {
    company: brand,
    patient_name: patient?.name ?? "—",
    patient_id: patient?.mrn ?? patient?.patient_id ?? "—",
    age_gender: ageGender(patient),
    mobile: patient?.phone ?? patient?.mobile ?? "",
    ref_by: episode?.owner_name ?? episode?.assigned_to_name ?? "",
    consultant: episode?.owner_name ?? episode?.assigned_to_name ?? "",
    sample_received: inv.ordered_at ? new Date(inv.ordered_at).toLocaleDateString() : "",
    request_no: inv.accession_no ?? inv.test_code ?? `#${inv.investigation_id}`,
    printed_at: new Date().toLocaleString(),
    provisional_diagnosis: episode?.title ?? "",
    signatories: [],
  };

  // The report heading must name the test itself — not the follow-up episode. The episode's title stays in the
  // patient block as the provisional diagnosis.
  const testHeading = String(inv.test_name ?? "").toUpperCase();
  const report: Record<string, any> = isLab
    ? {
        ...patientMeta, kind: "lab", note: "This result was issued from the clinical follow-up module.",
        sections: [{
          heading: testHeading,
          // test_name blank so the heading isn't repeated beneath itself; the analyte rows carry the detail.
          tests: [{ order_id: inv.investigation_id, test_name: "", resulted: true, verified: true, rows: labRows, notes: [] }],
        }],
      }
    : {
        ...patientMeta, kind: "scan", complete: true, verified: true,
        heading: testHeading, test_name: "",
        report: inv.result_payload?.report ?? (text || inv.result_summary || ""),
        impression: inv.result_payload?.impression ?? undefined,
      };

  const title = `${patientMeta.patient_name} - ${inv.test_name}`;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[94vh] max-w-[880px] overflow-y-auto bg-slate-100 p-4 dark:bg-slate-900">
        <DialogHeader className="flex-row items-center justify-between gap-2 space-y-0 pr-8">
          <DialogTitle className="text-base">{inv.test_name} — result</DialogTitle>
          <div className="flex items-center gap-3">
            <LetterheadSwitch value={brand} onChange={setBrand} />
            <Button size="sm" className="gap-1.5" onClick={() => printReport(sheet.current, title)}>
              <Send className="h-3.5 w-3.5" /> Print / export
            </Button>
          </div>
        </DialogHeader>
        <div className="rounded-md bg-white p-4 shadow" ref={sheet}>
          <ResultReportSheet report={report} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RecordCharge({ episodeId, onClose, onDone }: { episodeId: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [f, setF] = useState({ description: "", amount: "" });
  const m = useMutation({
    mutationFn: () => api.clinicalFollowup.finance.addCharge(episodeId, { description: f.description.trim(), amount: Number(f.amount) || 0 }),
    onSuccess: () => { toast({ title: "Charge recorded in Urology Books" }); onDone(); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Record a charge</DialogTitle></DialogHeader>
        <div className="space-y-3 py-1">
          <div className="space-y-1"><Label className="text-xs">Service / description</Label><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. Follow-up consultation" /></div>
          <div className="space-y-1"><Label className="text-xs">Amount (₦)</Label><Input type="number" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
          <p className="text-xs text-muted-foreground">{brand("Posts to Urology Books (CLF), not Royan's or Scancare's.")}</p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!f.description.trim() || !(Number(f.amount) > 0) || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Record charge"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STENT_FILTERS = [
  { key: "in_situ", label: "In situ" }, { key: "due_today", label: "Due today" }, { key: "due_soon", label: "Due soon" },
  { key: "overdue", label: "Overdue" }, { key: "removed", label: "Removed / exchanged" }, { key: "all", label: "All" },
] as const;
const DUE_BADGE: Record<string, string> = {
  overdue: "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30",
  due_soon: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30",
  in_situ: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  removed: "bg-slate-500/10 text-slate-600 border-slate-500/30", exchanged: "bg-slate-500/10 text-slate-600 border-slate-500/30",
};

function StentRegistry({ initial, newFor }: { initial?: string; newFor?: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filter, setFilter] = useState(() => STENT_FILTERS.some((f) => f.key === initial) ? initial! : "in_situ");
  const [openId, setOpenId] = useState<number | null>(null);
  const [newOpen, setNewOpen] = useState(!!newFor);
  const listQ = useQuery({ queryKey: ["cf-stents", filter], queryFn: () => api.clinicalFollowup.stents.list(filter) });
  const stents: any[] = listQ.data?.stents ?? [];
  const refresh = () => { qc.invalidateQueries({ queryKey: ["cf-stents"] }); qc.invalidateQueries({ queryKey: ["cf-dashboard"] }); };
  const remind = useMutation({
    mutationFn: () => api.clinicalFollowup.stents.runReminders(),
    onSuccess: (d: any) => toast({ title: `Reminders: ${d.notifications_created} created`, description: `${d.checked} stents checked` }),
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {STENT_FILTERS.map((f) => (
          <button key={f.key} onClick={() => setFilter(f.key)}
            className={cn("rounded-full border px-3 py-1 text-xs transition-colors", filter === f.key ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>{f.label}</button>
        ))}
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => remind.mutate()} disabled={remind.isPending}>Run reminders</Button>
          <Button size="sm" onClick={() => setNewOpen(true)}><Plus className="mr-1.5 h-4 w-4" />New stent</Button>
        </div>
      </div>
      <Card>
        <CardContent className="p-0">
          {listQ.isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
            : stents.length === 0 ? <p className="py-12 text-center text-sm text-muted-foreground">No stents in this view.</p> : (
            <div className="divide-y">
              {stents.map((s) => (
                <button key={s.stent_id} onClick={() => setOpenId(s.stent_id)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{s.patient_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={s.mrn} /></span></p>
                    <p className="truncate text-xs text-muted-foreground capitalize">{s.side} · {s.stent_type || "stent"}{s.size_fr ? ` · ${s.size_fr}Fr` : ""} · removal {s.planned_removal_at ? new Date(s.planned_removal_at).toLocaleDateString() : "—"}</p>
                  </div>
                  <Badge variant="outline" className={cn("shrink-0 text-xs capitalize", DUE_BADGE[s.due_state])}>{pretty(s.due_state)}</Badge>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      {openId != null && <StentPanel stentId={openId} onClose={() => { setOpenId(null); refresh(); }} />}
      {newOpen && <NewStent patientId={newFor} onClose={() => setNewOpen(false)} onDone={(id) => { setNewOpen(false); setOpenId(id); refresh(); }} />}
    </div>
  );
}

function StentPanel({ stentId, onClose }: { stentId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["cf-stent", stentId], queryFn: () => api.clinicalFollowup.stents.get(stentId) });
  const [dialog, setDialog] = useState<null | "remove" | "exchange">(null);
  const s = q.data?.stent; const events: any[] = q.data?.events ?? [];
  const refresh = () => { qc.invalidateQueries({ queryKey: ["cf-stent", stentId] }); qc.invalidateQueries({ queryKey: ["cf-stents"] }); };
  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-lg">
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle className="text-base">{s?.patient_name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={s?.mrn} /></span></SheetTitle>
          {s && <div className="flex items-center gap-2 pt-1"><Badge variant="outline" className={cn("text-xs capitalize", DUE_BADGE[s.due_state])}>{pretty(s.due_state)}</Badge><span className="text-xs capitalize text-muted-foreground">{s.side} ureteral stent</span></div>}
        </SheetHeader>
        {q.isLoading ? <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : s && (
          <div className="space-y-4 px-5 py-4">
            <div className="grid grid-cols-2 gap-2 text-sm">
              {[["Type", s.stent_type], ["Manufacturer", s.manufacturer], ["Size", s.size_fr ? `${s.size_fr} Fr` : null], ["Length", s.length_mm ? `${s.length_mm} mm` : null],
                ["Inserted", s.inserted_at ? new Date(s.inserted_at).toLocaleDateString() : null], ["Planned removal", s.planned_removal_at ? new Date(s.planned_removal_at).toLocaleDateString() : null],
                ["Removed", s.removed_at ? new Date(s.removed_at).toLocaleDateString() : null], ["Responsible", s.responsible_team]].map(([k, v]) => (
                <div key={k as string} className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">{k}</p><p className="font-medium">{(v as any) || "—"}</p></div>
              ))}
            </div>
            {s.status === "in_situ" && (
              <div className="flex gap-2">
                <Button size="sm" onClick={() => setDialog("remove")}>Mark removed</Button>
                <Button size="sm" variant="outline" onClick={() => setDialog("exchange")}>Exchange</Button>
              </div>
            )}
            <section>
              <h3 className="mb-1.5 text-sm font-semibold">History</h3>
              <div className="space-y-1.5">
                {events.map((e) => (
                  <div key={e.id} className="flex items-start gap-2 text-xs"><Activity className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="capitalize">{pretty(e.event_type)}{e.detail ? ` — ${e.detail}` : ""} <span className="text-muted-foreground">· {new Date(e.performed_at).toLocaleString()}</span></span></div>
                ))}
              </div>
            </section>
          </div>
        )}
      </SheetContent>
      {dialog === "remove" && <StentRemove stentId={stentId} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
      {dialog === "exchange" && <StentExchange stentId={stentId} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
    </Sheet>
  );
}

function StentRemove({ stentId, onClose, onDone }: { stentId: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [removedAt, setRemovedAt] = useState(new Date().toISOString().slice(0, 10));
  const [detail, setDetail] = useState("");
  const m = useMutation({
    mutationFn: () => api.clinicalFollowup.stents.remove(stentId, { removed_at: removedAt, detail: detail.trim() || undefined }),
    onSuccess: () => { toast({ title: "Stent marked removed" }); onDone(); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Mark stent removed</DialogTitle></DialogHeader>
        <div className="space-y-2 py-1">
          <div className="space-y-1"><Label className="text-xs">Date removed</Label><Input type="date" value={removedAt} onChange={(e) => setRemovedAt(e.target.value)} /></div>
          <div className="space-y-1"><Label className="text-xs">Note</Label><Input value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Optional" /></div>
          <p className="text-xs text-muted-foreground">Records you as the person who confirmed the removal.</p>
        </div>
        <DialogFooter><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!removedAt || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Mark removed"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StentExchange({ stentId, onClose, onDone }: { stentId: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [f, setF] = useState({ inserted_at: new Date().toISOString().slice(0, 10), planned_removal_at: "", size_fr: "", stent_type: "" });
  const m = useMutation({
    mutationFn: () => api.clinicalFollowup.stents.exchange(stentId, {
      inserted_at: f.inserted_at, planned_removal_at: f.planned_removal_at || undefined,
      size_fr: f.size_fr ? Number(f.size_fr) : undefined, stent_type: f.stent_type.trim() || undefined,
    }),
    onSuccess: () => { toast({ title: "Stent exchanged" }); onDone(); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Exchange stent</DialogTitle></DialogHeader>
        <div className="space-y-2 py-1">
          <p className="text-xs text-muted-foreground">The current stent is kept (marked exchanged, with its history); a new stent is created and linked to it.</p>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1"><Label className="text-xs">New insertion date</Label><Input type="date" value={f.inserted_at} onChange={(e) => setF({ ...f, inserted_at: e.target.value })} /></div>
            <div className="space-y-1"><Label className="text-xs">Planned removal</Label><Input type="date" value={f.planned_removal_at} onChange={(e) => setF({ ...f, planned_removal_at: e.target.value })} /></div>
            <div className="space-y-1"><Label className="text-xs">Size (Fr)</Label><Input type="number" value={f.size_fr} onChange={(e) => setF({ ...f, size_fr: e.target.value })} /></div>
            <div className="space-y-1"><Label className="text-xs">Type</Label><Input value={f.stent_type} onChange={(e) => setF({ ...f, stent_type: e.target.value })} /></div>
          </div>
        </div>
        <DialogFooter><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!f.inserted_at || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Exchange"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewStent({ patientId, onClose, onDone }: { patientId?: number; onClose: () => void; onDone: (id: number) => void }) {
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [patient, setPatient] = useState<any | null>(null);
  useChosenPatient(patientId, setPatient);
  const [f, setF] = useState({ side: "left", inserted_at: new Date().toISOString().slice(0, 10), planned_removal_at: "", size_fr: "", stent_type: "", manufacturer: "" });
  const searchQ = useQuery({ queryKey: ["cf-stent-patient", q], queryFn: () => api.clinicalFollowup.patients.search(q), enabled: q.trim().length >= 2 && !patient });
  const m = useMutation({
    mutationFn: () => api.clinicalFollowup.stents.create({
      patient_id: patient.patient_id, side: f.side, inserted_at: f.inserted_at,
      planned_removal_at: f.planned_removal_at || undefined, size_fr: f.size_fr ? Number(f.size_fr) : undefined,
      stent_type: f.stent_type.trim() || undefined, manufacturer: f.manufacturer.trim() || undefined,
    }),
    onSuccess: (d: any) => { toast({ title: "Stent recorded" }); onDone(d.stent.stent_id); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  const results: any[] = searchQ.data?.patients ?? [];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New ureteral stent</DialogTitle></DialogHeader>
        {!patient ? (
          <div className="space-y-2 py-1">
            <Label className="text-xs">Find the patient</Label>
            <div className="relative"><Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" /><Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, MRN or phone…" className="pl-8" /></div>
            {results.length > 0 && <ul className="divide-y rounded-md border">{results.slice(0, 10).map((p) => (
              <li key={p.patient_id}><button onClick={() => setPatient(p)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50"><span className="truncate">{p.name}</span><span className="font-mono text-xs text-muted-foreground"><Mrn v={p.mrn} /></span></button></li>
            ))}</ul>}
          </div>
        ) : (
          <div className="space-y-2 py-1">
            <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"><span>{patient.name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={patient.mrn} /></span></span><Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setPatient(null)}><X className="h-3.5 w-3.5" /></Button></div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label className="text-xs">Side</Label>
                <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.side} onChange={(e) => setF({ ...f, side: e.target.value })}><option value="left">Left</option><option value="right">Right</option><option value="bilateral">Bilateral</option></select></div>
              <div className="space-y-1"><Label className="text-xs">Size (Fr)</Label><Input type="number" value={f.size_fr} onChange={(e) => setF({ ...f, size_fr: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Inserted</Label><Input type="date" value={f.inserted_at} onChange={(e) => setF({ ...f, inserted_at: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Planned removal</Label><Input type="date" value={f.planned_removal_at} onChange={(e) => setF({ ...f, planned_removal_at: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Type</Label><Input value={f.stent_type} onChange={(e) => setF({ ...f, stent_type: e.target.value })} placeholder="e.g. double-J" /></div>
              <div className="space-y-1"><Label className="text-xs">Manufacturer</Label><Input value={f.manufacturer} onChange={(e) => setF({ ...f, manufacturer: e.target.value })} /></div>
            </div>
          </div>
        )}
        <DialogFooter><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!patient || !f.inserted_at || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Record stent"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PayDialog({ patientId, onClose, onDone }: { patientId: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const m = useMutation({
    mutationFn: () => api.clinicalFollowup.finance.recordPayment({ patient_id: patientId, amount: Number(amount), method, reference: reference.trim() || undefined }),
    onSuccess: (d: any) => { toast({ title: `Payment recorded (${d.receipt_number})`, description: `Allocated ₦${Number(d.allocated).toLocaleString()}` }); onDone(); },
    onError: (e: any) => toast({ title: "Could not record payment", description: e.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Record a payment</DialogTitle></DialogHeader>
        <div className="space-y-3 py-1">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1"><Label className="text-xs">Amount (₦)</Label><Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
            <div className="space-y-1"><Label className="text-xs">Method</Label>
              <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="cash">Cash</option><option value="card">Card / POS</option><option value="transfer">Transfer</option><option value="cheque">Cheque</option>
              </select></div>
          </div>
          <div className="space-y-1"><Label className="text-xs">Reference</Label><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Optional" /></div>
          <p className="text-xs text-muted-foreground">Allocated oldest-first to this patient's posted charges, in Urology Books. Post charges to the books first.</p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!(Number(amount) > 0) || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Record payment"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A patient chosen before the form opened ("Add to follow-up" on the patient's page). */
function useChosenPatient(patientId: number | undefined, set: (p: any) => void) {
  const q = useQuery({ queryKey: ["cf-patient-summary", patientId], queryFn: () => api.clinicalFollowup.patients.summary(patientId!), enabled: !!patientId });
  useEffect(() => { if (q.data?.patient) set(q.data.patient); }, [q.data]);   // eslint-disable-line react-hooks/exhaustive-deps
}

/** The usual reasons for a follow-up, to press instead of typing (admin, 23 Dec 2026). */
const FOLLOW_UP_TITLES = ["Urology follow-up", "Post-op review", "Stent removal", "Stent change", "Results review", "PSA follow-up",
  "Catheter change", "Stone follow-up", "Prostate follow-up", "Imaging follow-up"];

function NewFollowup({ patientId, onClose, onCreated }: { patientId?: number; onClose: () => void; onCreated: (id: number) => void }) {
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<any | null>(null);
  useChosenPatient(patientId, setPicked);
  const [title, setTitle] = useState("");
  const [registering, setRegistering] = useState(false);
  const [reg, setReg] = useState({ first_name: "", middle_name: "", last_name: "", date_of_birth: "", gender: "", phone: "" });
  const searchQ = useQuery({ queryKey: ["cf-patient-search", q], queryFn: () => api.clinicalFollowup.patients.search(q), enabled: q.trim().length >= 2 && !registering });
  const create = useMutation({
    mutationFn: () => api.clinicalFollowup.episodes.create({ patient_id: picked.patient_id, title: title.trim() || undefined }),
    onSuccess: (d: any) => { toast({ title: "Follow-up created" }); onCreated(d.episode.id); },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });
  // New patients go through Royan's central registration service — never a second patient master.
  const register = useMutation({
    mutationFn: () => api.hospital.patients.register({
      first_name: reg.first_name.trim(), middle_name: reg.middle_name.trim() || undefined, last_name: reg.last_name.trim(),
      date_of_birth: reg.date_of_birth || undefined, gender: reg.gender || undefined, phone: reg.phone || undefined,
    }),
    onSuccess: (d: any) => {
      const p = d?.patient ?? d;
      toast({ title: `Registered ${p?.mrn ?? ""}` });
      setPicked({ patient_id: p.id, name: [reg.first_name, reg.middle_name, reg.last_name].map((x) => x.trim()).filter(Boolean).join(" "), mrn: p.mrn ?? d?.mrn });
      setRegistering(false);
    },
    onError: (e: any) => toast({ title: "Could not register", description: e.message, variant: "destructive" }),
  });
  const results: any[] = searchQ.data?.patients ?? [];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New follow-up episode</DialogTitle></DialogHeader>
        {registering ? (
          <div className="space-y-2 py-1">
            <p className="text-xs text-muted-foreground">{brand("Registers in Royan's central patient record (not a separate list), then starts the follow-up.")}</p>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label className="text-xs">First name</Label><Input value={reg.first_name} onChange={(e) => setReg({ ...reg, first_name: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Middle name</Label><Input value={reg.middle_name} onChange={(e) => setReg({ ...reg, middle_name: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Last name</Label><Input value={reg.last_name} onChange={(e) => setReg({ ...reg, last_name: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Date of birth</Label><Input type="date" value={reg.date_of_birth} onChange={(e) => setReg({ ...reg, date_of_birth: e.target.value })} /></div>
              <div className="space-y-1"><Label className="text-xs">Gender</Label>
                <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={reg.gender} onChange={(e) => setReg({ ...reg, gender: e.target.value })}>
                  <option value="">—</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option>
                </select></div>
              <div className="space-y-1 col-span-2"><Label className="text-xs">Phone</Label><Input value={reg.phone} onChange={(e) => setReg({ ...reg, phone: e.target.value })} /></div>
            </div>
            <div className="flex justify-between pt-1">
              <Button variant="ghost" size="sm" onClick={() => setRegistering(false)}>← Back to search</Button>
              <Button size="sm" disabled={!reg.first_name.trim() || !reg.last_name.trim() || register.isPending} onClick={() => register.mutate()}>{register.isPending ? "Registering…" : "Register patient"}</Button>
            </div>
          </div>
        ) : !picked ? (
          <div className="space-y-2 py-1">
            <Label className="text-xs">Find the patient</Label>
            <div className="relative"><Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, MRN or phone…" className="pl-8" /></div>
            {searchQ.isFetching && <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>}
            {results.length > 0 && (
              <ul className="max-h-[50vh] divide-y overflow-y-auto rounded-md border">
                {results.slice(0, 12).map((p) => (
                  <li key={p.patient_id}><button onClick={() => setPicked(p)} className="flex w-full flex-wrap items-center justify-between gap-x-3 px-3 py-2 text-left text-sm hover:bg-muted/50">
                    <span className="min-w-0 break-words">{p.name}</span><span className="font-mono text-xs text-muted-foreground"><Mrn v={p.mrn} /></span>
                  </button></li>
                ))}
              </ul>
            )}
            {q.trim().length >= 2 && !searchQ.isFetching && results.length === 0 && (
              <p className="py-2 text-center text-xs text-muted-foreground">No match.</p>
            )}
            <button onClick={() => setRegistering(true)} className="flex items-center gap-1.5 text-xs text-primary hover:underline">
              <Plus className="h-3 w-3" /> Register a new patient
            </button>
          </div>
        ) : (
          <div className="space-y-3 py-1">
            <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
              <span>{picked.name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={picked.mrn} /></span></span>
              <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setPicked(null)}><X className="h-3.5 w-3.5" /></Button>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Title (optional)</Label>
              {/* the usual ones to press, or type your own (admin, 23 Dec 2026) */}
              <div className="flex flex-wrap gap-1.5" data-tour-id="cf-title-usuals">
                {FOLLOW_UP_TITLES.map((t) => (
                  <button key={t} type="button" aria-pressed={title === t} onClick={() => setTitle(title === t ? "" : t)}
                    className={cn("rounded-full border px-2.5 py-1 text-xs font-semibold shadow-sm transition-colors", title === t ? "border-primary bg-primary text-primary-foreground" : "border-primary/30 bg-card hover:border-primary hover:bg-primary/10")}>{t}</button>
                ))}
              </div>
              {/* typing your own offers the usual titles and the lab tests and scans as you go (admin, 23 Dec 2026) */}
              <CatalogCombobox value={title} onChange={setTitle} onSelect={(o) => setTitle(o.label)} allowFreeText minChars={1}
                queryKey="cf-title-suggest" placeholder="Or type your own (e.g. PSA, KUB scan)"
                fetcher={async (s) => {
                  const t = s.trim().toLowerCase();
                  const [lab, scan] = await Promise.all([api.hospital.lab.searchCatalog(s, 8).catch(() => ({})),
                    api.hospital.clinical.searchRadiologyCatalog(s).catch(() => ({}))]);
                  return [...FOLLOW_UP_TITLES.filter((x) => x.toLowerCase().includes(t)).map((x) => ({ id: `t:${x}`, label: x, sublabel: "Usual" })),
                    ...((lab as any)?.tests ?? []).map((x: any) => ({ id: `l:${x.id}`, label: `${x.name} follow-up`, sublabel: "Lab test" })),
                    ...((scan as any)?.tests ?? []).slice(0, 8).map((x: any) => ({ id: `s:${x.id}`, label: `${x.name} follow-up`, sublabel: "Scan" }))];
                }}
                mapResults={(d) => d as any[]} />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!picked || create.isPending} onClick={() => create.mutate()}>{create.isPending ? "Creating…" : "Create follow-up"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The Urology department's desk (client, 22 Dec 2026). Urology runs like Scancare: the same Royan number for every
 * patient (with the urology tag when registered here), its own bills and receipts (URB- / URR-) and its own books
 * (Urology Books). This page is the morning view: today's urology patients, with one set of figures at a time (today's
 * clinic, urology's money, or stents and follow-up). Prices and stock have their own page, /urology/stock (admin, 23 Dec 2026).
 * Patients are registered and arrived here or at the main front desk; either way they land on this list.
 */
import { useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, BookOpen, Boxes, CalendarClock, CheckCircle2, ClipboardList, Clock, FlaskConical, Loader2, Lock, PhoneCall,
  PhoneOff, Receipt, RefreshCw, Stethoscope, UserCheck, UserPlus, Users, Wallet,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { Mrn } from "@/components/shared/Mrn";
import { ScancareRegisterDialog } from "@/components/radiology/ScancareBilling";
import { ArriveDialog } from "@/components/urology/ArriveDialog";
import { AddToFollowUp } from "@/components/urology/AddToFollowUp";
import { Segmented } from "@/components/shared/Segmented";
import { OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { ENCOUNTER_STATUS_COLORS, NOT_SEEN_STATUSES, encounterStatusLabel, seenTint } from "@/lib/encounter-status";
import { NextStep, doctorOrder, isEmergency, tabFor } from "@/components/doctor/DoctorQueue";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { useToast } from "@/hooks/use-toast";
import { showVisitHold } from "@/lib/pay-first";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { CompanyTag } from "@/lib/identity";

const naira = (v: unknown) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
const time = (s?: string) => (s ? new Date(s).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" }) : "");
const age = (dob?: string | null) => {
  if (!dob) return "";
  const d = new Date(dob); const n = new Date();
  const y = n.getFullYear() - d.getFullYear() - (n < new Date(n.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0);
  return Number.isFinite(y) && y >= 0 ? `${y}y` : "";
};
const payer = (v: any) => (v.payer_type === "hmo" ? v.hmo_name || "HMO" : v.payer_type === "staff" ? "Staff" : "Private");

/** Buttons that stand off the page (admin, 23 Dec 2026: "the buttons need to have depth"). */
const DEPTH = "border-primary/30 bg-card font-semibold shadow-sm hover:border-primary/60 hover:bg-primary/10 hover:shadow-md";
type Figures = "today" | "money" | "followup";

type Tone = "plain" | "bad" | "warn" | "good";
const TONE: Record<Tone, string> = {
  plain: "text-muted-foreground",
  bad: "text-rose-600 dark:text-rose-400",
  warn: "text-amber-600 dark:text-amber-400",
  good: "text-emerald-600 dark:text-emerald-400",
};

/** One number with its name. The number stays in the text colour; the icon says what kind of number it is. */
function Tile({ icon: Icon, label, value, hint, tone = "plain", to }: {
  icon: React.ElementType; label: string; value: React.ReactNode; hint?: string; tone?: Tone; to?: string;
}) {
  const body = (
    <Card className={cn("h-full bg-gradient-to-br from-card to-muted/40 shadow-sm transition-all", to && "hover:border-primary/60 hover:bg-primary/[0.06] hover:shadow-md")}>
      <CardContent className="flex items-start justify-between gap-2 p-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{value}</p>
          {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
        </div>
        <Icon className={cn("h-5 w-5 shrink-0", TONE[tone])} aria-hidden />
      </CardContent>
    </Card>
  );
  return to ? <Link to={to} className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">{body}</Link> : body;
}

export default function UrologyDashboard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const tabParam = useSearchParams()[0].get("tab") ?? "";        // old links to ?tab=stock / ?tab=prices go to the new page
  const books = (useAuth().roles ?? []).some((r) => ["auditor", "admin", "finance", "management"].includes(String(r).toLowerCase()));
  const [registering, setRegistering] = useState(false);
  const [arriving, setArriving] = useState<false | true | any>(false);
  const [openEnc, setOpenEnc] = useState<any | null>(null);
  const [figures, setFigures] = useState<Figures>(() => (localStorage.getItem("roy-uro-figures") as Figures) || "today");
  const pickFigures = (v: Figures) => { setFigures(v); localStorage.setItem("roy-uro-figures", v); };
  const access = useQuery({ queryKey: ["cf-access"], queryFn: () => api.clinicalFollowup.access(), staleTime: 60_000 });
  const granted = !!access.data?.granted;
  const q = useQuery({ queryKey: ["urology-today"], queryFn: () => api.clinicalFollowup.urologyToday(), enabled: granted, refetchInterval: 30_000, retry: false });
  // The same buttons as the doctor's own queue (client, 29 Dec 2026): Call in, Begin, Continue, Review results, Open.
  // Begin is what turns the row green; the list follows the queue as it moves (paid, called, begun).
  const me = useQuery({ queryKey: ["staff-me"], queryFn: () => api.staff.getMe(), staleTime: 5 * 60_000 });
  const myStaffId: string | undefined = me.data?.data?.role === "doctor" ? me.data?.data?.id : undefined;
  useRealtimeChannel("encounter_updates", () => { void qc.invalidateQueries({ queryKey: ["urology-today"] }); }, granted);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["urology-today"] }); void qc.invalidateQueries({ queryKey: ["doctor-queue"] }); };
  const callMut = useMutation({
    mutationFn: (v: any) => api.hospital.queue.callPatient(v.id),
    onSuccess: (_, v) => { toast({ title: `${v.first_name ?? "The patient"} is called in`, description: "Their number is on the waiting-room screen and the front desk is told. Press Begin when they are with you." }); refresh(); },
    onError: async (e: any) => { if (await showVisitHold(e)) return; toast({ title: "Not called", description: e.message, variant: "destructive" }); },
  });
  const beginMut = useMutation({
    mutationFn: (v: any) => api.hospital.queue.consult(String(v.id), { doctor_id: myStaffId || v.doctor_id || undefined }),
    onSuccess: (_, v) => { toast({ title: "Consultation started", description: "The patient is green on the list now. Write the note, order, prescribe; End consultation when you are done." }); refresh(); setOpenEnc({ ...v, status: "consulting", tab: "notes" }); },
    onError: async (e: any) => { if (await showVisitHold(e)) return; toast({ title: "Could not begin", description: e.message, variant: "destructive" }); },
  });

  if (tabParam === "stock" || tabParam === "prices") return <Navigate to={`/urology/stock${tabParam === "prices" ? "?tab=prices" : ""}`} replace />;
  if (access.isLoading) return <p className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></p>;
  if (!granted) {
    return (
      <div className="mx-auto max-w-lg py-16">
        <Card><CardContent className="flex flex-col items-center gap-3 p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted"><Lock className="h-6 w-6 text-muted-foreground" /></div>
          <p className="text-lg font-semibold">The Urology department is not open to your account</p>
          <p className="text-sm text-muted-foreground">An admin gives it to each person on User Access. Holding the admin role alone does not open it.</p>
        </CardContent></Card>
      </div>
    );
  }

  const d = q.data ?? {};
  const t = d.today ?? {};
  const m = d.money ?? {};
  const f = d.followup ?? {};
  // the doctor's order, as on their own queue: an emergency, whoever is ready, results to read, with the doctor, the rest
  const visits: any[] = [...(d.visits ?? [])].sort((a: any, b: any) => doctorOrder(a) - doctorOrder(b)
    || String(a.created_at).localeCompare(String(b.created_at)));
  const ready = visits.filter((v) => ["nurse_assessment", "called"].includes(v.status) && !Number(v.pay_first?.owed ?? 0)).length;
  const nameOf = (v: any) => [v.first_name, v.last_name].filter(Boolean).join(" ");

  return (
    <div className="space-y-5">
      <PageHeader icon={Stethoscope} title="Urology"
        subtitle="Today's urology patients. The button on each row is the next step: Call in, Begin, Continue or Review results."
        actions={<div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          <Button size="sm" variant="outline" className="shadow-sm" onClick={() => void q.refetch()} disabled={q.isFetching} aria-label="Refresh">
            <RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} />
          </Button>
          <Button size="sm" variant="outline" className={cn("gap-1.5", DEPTH)} onClick={() => setRegistering(true)} data-tour-id="uro-register"><UserPlus className="h-4 w-4" /> Register a patient</Button>
          <Button size="sm" className="gap-1.5 font-semibold shadow-md hover:shadow-lg" onClick={() => setArriving(true)} data-tour-id="uro-arrive"><UserCheck className="h-4 w-4" /> Arrive a patient</Button>
        </div>} />

      {q.isError && <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">Could not load today's urology figures. {(q.error as any)?.message}</p>}

      {/* one set of figures at a time: today's clinic, the money, or stents and follow-up (admin, 23 Dec 2026: "too overcrowded") */}
      {/* One row: which figures to show on the left, the other urology pages on the right. Stents & follow-up is
          only the figures switch now; its figures open the follow-up list (urology head, 23 Dec 2026: it was in two places). */}
      <section className="space-y-3" data-tour-id="uro-today">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented label="Figures" value={figures} onChange={pickFigures} options={[
            { value: "today", label: "Today", icon: Users },
            { value: "money", label: "Money today", icon: Wallet },
            { value: "followup", label: "Stents & follow-up", icon: ClipboardList, count: (f.overdue_stents ?? 0) + (f.ready_for_review ?? 0) },
          ]} />
          <div className="flex flex-wrap items-center gap-2" data-tour-id="uro-links">
            <Button asChild size="sm" variant="outline" className={cn("gap-1.5", DEPTH)}><Link to="/hospital/urology-billing"><Receipt className="h-4 w-4 text-primary" />Billing & cashier</Link></Button>
            <Button asChild size="sm" variant="outline" className={cn("gap-1.5", DEPTH)}><Link to="/urology/stock"><Boxes className="h-4 w-4 text-primary" />Prices & stock</Link></Button>
            {books && <Button asChild size="sm" variant="outline" className={cn("gap-1.5", DEPTH)}><Link to="/finance/books?company=CLF"><BookOpen className="h-4 w-4 text-primary" />Urology Books</Link></Button>}
          </div>
        </div>
        {figures === "today" && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
            <Tile icon={Users} label="Arrived" value={t.arrived ?? 0} />
            <Tile icon={Clock} label="Not seen yet" value={t.not_seen ?? 0} tone={(t.not_seen ?? 0) > 0 ? "bad" : "plain"} hint="Red on the list below" />
            <Tile icon={Stethoscope} label="With the doctor" value={t.with_doctor ?? 0} tone="warn" />
            <Tile icon={FlaskConical} label="Results to read" value={t.results ?? 0} hint="Tests or scans ordered" />
            <Tile icon={CheckCircle2} label="Seen" value={t.seen ?? 0} tone="good" hint="Green on the list below" />
          </div>
        )}
        {figures === "money" && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-tour-id="uro-money">
            <Tile icon={Receipt} label="Billed today" value={naira(m.billed_today)} to="/hospital/urology-billing" />
            <Tile icon={Wallet} label="Taken today" value={naira(m.taken_today)} tone="good" hint="Cash, card and transfers on urology's bills" to="/hospital/urology-billing" />
            <Tile icon={AlertTriangle} label="Still owed" value={naira(m.owed)} tone={Number(m.owed) > 0 ? "warn" : "plain"}
              hint={`${m.open_bills ?? 0} open bill${Number(m.open_bills) === 1 ? "" : "s"}`} to="/hospital/urology-billing" />
          </div>
        )}
        {figures === "followup" && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-tour-id="uro-followup">
            <Tile icon={AlertTriangle} label="Overdue stents" value={f.overdue_stents ?? 0} tone={(f.overdue_stents ?? 0) > 0 ? "bad" : "plain"} hint="Past the planned removal" to="/clinical-followup?view=stents&stents=overdue" />
            <Tile icon={CalendarClock} label="Stents due this week" value={f.stents_due_week ?? 0} tone={(f.stents_due_week ?? 0) > 0 ? "warn" : "plain"} to="/clinical-followup?view=stents&stents=due_soon" />
            <Tile icon={Clock} label="Awaiting investigations" value={f.awaiting_investigations ?? 0} to="/clinical-followup?queue=waiting" />
            <Tile icon={FlaskConical} label="Overdue investigations" value={f.overdue_investigations ?? 0} tone={(f.overdue_investigations ?? 0) > 0 ? "bad" : "plain"} hint="Result later than expected" to="/clinical-followup?queue=waiting" />
            <Tile icon={ClipboardList} label="Ready for doctor review" value={f.ready_for_review ?? 0} tone={(f.ready_for_review ?? 0) > 0 ? "good" : "plain"} hint="Every result is in" to="/clinical-followup?queue=ready" />
            <Tile icon={PhoneCall} label="Patients to contact" value={f.to_contact ?? 0} to="/clinical-followup?queue=awaiting_contact" />
            <Tile icon={PhoneOff} label="Unable to reach" value={f.unable_to_reach ?? 0} tone={(f.unable_to_reach ?? 0) > 0 ? "warn" : "plain"} hint="Last call not answered" to="/clinical-followup?queue=unreached" />
            <Tile icon={CheckCircle2} label="Completed this week" value={f.completed_week ?? 0} tone="good" to="/clinical-followup?queue=contacted" />
            <div className="col-span-full flex justify-end">
              <Button asChild size="sm" variant="outline" className={cn("gap-1.5", DEPTH)}><Link to="/clinical-followup"><ClipboardList className="h-4 w-4 text-primary" />Open the follow-up list</Link></Button>
            </div>
          </div>
        )}
      </section>

      <section className="space-y-2" data-tour-id="uro-patients">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold">Today's patients{visits.length > 0 && <Badge variant="secondary">{visits.length}</Badge>}
            {ready > 0 && <Badge className="bg-blue-600 text-white hover:bg-blue-600">{ready} ready for the doctor</Badge>}</h2>
          <p className="text-xs text-foreground/80" data-tour-id="uro-how">
            <span className="font-semibold text-rose-700 dark:text-rose-400">Red</span>: not seen yet. <span className="font-semibold text-emerald-700 dark:text-emerald-400">Green</span>: with the doctor or seen.
            {" "}A private patient pays first; <b>Begin</b> shows once it is paid. Begin (or writing the note) turns the row green.
          </p>
        </div>
        <Card className="overflow-hidden shadow-sm">
          <CardContent className="p-0">
            {q.isLoading ? <p className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></p>
              : !visits.length ? (
                <div className="flex flex-col items-center gap-2 py-10 text-center">
                  <p className="text-sm text-muted-foreground">No urology patients yet today.</p>
                  <Button size="sm" onClick={() => setArriving(true)} className="gap-1.5 shadow-md"><UserCheck className="h-4 w-4" /> Arrive a patient</Button>
                </div>
              ) : (
                <Table>
                  <TableHeader className="bg-muted/70">
                    <TableRow>
                      <TableHead>Ticket</TableHead><TableHead>Patient</TableHead><TableHead>Came</TableHead><TableHead>Doctor</TableHead>
                      <TableHead>Who pays</TableHead><TableHead>Where they are</TableHead><TableHead className="text-right">Urology bill</TableHead><TableHead className="text-right">Next</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visits.map((v) => {
                      const owing = Number(v.billed) - Number(v.paid);
                      return (
                        // the doctor's panel opens here, as on the doctor's own table; the patient page is one press away inside it
                        <TableRow key={v.id} className={cn("cursor-pointer hover:bg-primary/[0.07]", seenTint(v.status, v.visit_purpose))} onClick={() => setOpenEnc({ ...v, tab: tabFor(v) })} title="Open the doctor's panel">
                          <TableCell className="font-mono text-sm">{v.queue_number ?? "—"}</TableCell>
                          <TableCell>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold">{nameOf(v)}</span>
                              {isEmergency(v) && <Badge className="rounded-md bg-destructive text-xs text-destructive-foreground">Emergency</Badge>}
                              <CompanyTag code={v.registered_entity}>{(n) => <Badge variant="outline" className="border-teal-600/50 text-teal-700 dark:text-teal-300">{n}</Badge>}</CompanyTag>
                            </div>
                            <p className="text-xs text-muted-foreground"><Mrn v={v.mrn} />{[v.gender ? v.gender[0].toUpperCase() : "", age(v.date_of_birth)].filter(Boolean).length ? ` · ${[v.gender ? v.gender[0].toUpperCase() : "", age(v.date_of_birth)].filter(Boolean).join(" ")}` : ""}{v.chief_complaint ? ` · ${v.chief_complaint}` : ""}</p>
                          </TableCell>
                          <TableCell className="text-sm tabular-nums">{time(v.created_at)}</TableCell>
                          <TableCell className="text-sm">{v.doctor_name ?? <span className="text-muted-foreground">Any urology doctor</span>}</TableCell>
                          <TableCell className="text-sm">{payer(v)}</TableCell>
                          <TableCell className="text-sm">
                            <Badge variant="outline" className={cn("whitespace-nowrap text-xs font-semibold", ENCOUNTER_STATUS_COLORS[v.status])}>
                              {v.status === "awaiting_results" ? "Results ready" : encounterStatusLabel(v.status)}
                            </Badge>
                            {v.paused_at && v.status === "consulting" && <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">Paused</p>}
                            {!NOT_SEEN_STATUSES.includes(v.status) && v.consultation_at && <p className="mt-0.5 text-xs text-foreground/70">Begun {time(v.consultation_at)}</p>}
                          </TableCell>
                          <TableCell className="text-right text-sm tabular-nums">
                            {Number(v.bills) > 0 ? (
                              <>
                                <span>{naira(v.billed)}</span>
                                <p className={cn("text-xs", owing > 0 ? "font-medium text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400")}>{owing > 0 ? `${naira(owing)} to pay` : "Paid"}</p>
                              </>
                            ) : <span className="text-muted-foreground">No bill yet</span>}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex flex-col items-end gap-1.5" data-tour-id="uro-next">
                              <NextStep e={v} onOpen={(e, tab) => setOpenEnc({ ...e, tab })} onBegin={(e) => beginMut.mutate(e)} onCall={(e) => callMut.mutate(e)}
                                beginning={beginMut.isPending ? beginMut.variables?.id : null} calling={callMut.isPending} />
                              <div onClick={(e) => e.stopPropagation()}><AddToFollowUp patientId={v.patient_id} label="Follow-up" /></div>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
          </CardContent>
        </Card>
      </section>

      <ScancareRegisterDialog part="urology" open={registering} onClose={(p) => { setRegistering(false); if (p) setArriving(p); }} />
      <ArriveDialog open={!!arriving} patient={arriving === true ? undefined : arriving || undefined} onClose={() => setArriving(false)} />
      {openEnc && (
        <OpdEncounterPanel
          encounter={{ id: openEnc.id, mrn: openEnc.mrn, patient_id: openEnc.patient_id, patient_name: nameOf(openEnc),
                       queue_number: openEnc.queue_number, status: openEnc.status }}
          initialTab={openEnc.tab}
          onClose={() => { setOpenEnc(null); refresh(); }}
        />
      )}
    </div>
  );
}

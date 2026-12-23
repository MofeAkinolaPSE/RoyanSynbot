/**
 * The Urology department's desk (client, 22 Dec 2026). Urology runs like Scancare: the same Royan number for every
 * patient (with the urology tag when registered here), its own bills and receipts (URB- / URR-) and its own books
 * (Urology Books). This page is the morning view: today's urology patients, urology's money today, and the
 * follow-up and stent work from the meeting (overdue stents, results awaited, patients to call).
 * Patients are registered and arrived here or at the main front desk; either way they land on this list.
 */
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle, BookOpen, Boxes, CalendarClock, CheckCircle2, ClipboardList, Clock, FlaskConical, Loader2, Lock, PhoneCall,
  PhoneOff, Receipt, RefreshCw, Stethoscope, Tag, UserCheck, UserPlus, Users, Wallet,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/workspace/PageHeader";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { Mrn } from "@/components/shared/Mrn";
import { ScancareRegisterDialog } from "@/components/radiology/ScancareBilling";
import { ArriveDialog } from "@/components/urology/ArriveDialog";
import { UrologyPrices } from "@/components/urology/UrologyPrices";
import { AddToFollowUp } from "@/components/urology/AddToFollowUp";
import { StoreApiContext } from "@/components/books/DepartmentStock";
import { StorePage } from "@/components/stores/DeptStorePages";
import { STORES_API } from "@/pages/DepartmentStores";
import { encounterStatusLabel, seenTint } from "@/lib/encounter-status";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const naira = (v: unknown) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
const time = (s?: string) => (s ? new Date(s).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" }) : "");
const age = (dob?: string | null) => {
  if (!dob) return "";
  const d = new Date(dob); const n = new Date();
  const y = n.getFullYear() - d.getFullYear() - (n < new Date(n.getFullYear(), d.getMonth(), d.getDate()) ? 1 : 0);
  return Number.isFinite(y) && y >= 0 ? `${y}y` : "";
};
const payer = (v: any) => (v.payer_type === "hmo" ? v.hmo_name || "HMO" : v.payer_type === "staff" ? "Staff" : "Private");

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
    <Card className={cn("h-full transition-colors", to && "hover:border-primary/60 hover:bg-primary/[0.03]")}>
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

function Section({ title, children, "data-tour-id": tourId }: { title: string; children: React.ReactNode; "data-tour-id"?: string }) {
  return (
    <section className="space-y-2" data-tour-id={tourId}>
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

export default function UrologyDashboard() {
  const navigate = useNavigate();
  const tabParam = useSearchParams()[0].get("tab") ?? "";        // the menu's Urology > Stock opens ?tab=stock
  const books = (useAuth().roles ?? []).some((r) => ["auditor", "admin", "finance", "management"].includes(String(r).toLowerCase()));
  const [registering, setRegistering] = useState(false);
  const [arriving, setArriving] = useState<false | true | any>(false);
  const access = useQuery({ queryKey: ["cf-access"], queryFn: () => api.clinicalFollowup.access(), staleTime: 60_000 });
  const granted = !!access.data?.granted;
  const q = useQuery({ queryKey: ["urology-today"], queryFn: () => api.clinicalFollowup.urologyToday(), enabled: granted, refetchInterval: 30_000, retry: false });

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
  const visits: any[] = d.visits ?? [];

  return (
    <div className="space-y-6">
      <PageHeader icon={Stethoscope} title="Urology"
        subtitle="Today at the urology clinic: who came, who is waiting, urology's money, and the follow-ups and stents due."
        actions={<div className="flex flex-wrap items-center gap-2">
          <ShowMeHow only={["clinical-followup"]} />
          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => void q.refetch()} disabled={q.isFetching} aria-label="Refresh">
            <RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} />
          </Button>
          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setRegistering(true)} data-tour-id="uro-register"><UserPlus className="h-4 w-4" /> Register a patient</Button>
          <Button size="sm" className="gap-1.5" onClick={() => setArriving(true)} data-tour-id="uro-arrive"><UserCheck className="h-4 w-4" /> Arrive a patient</Button>
        </div>} />

      {q.isError && <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">Could not load today's urology figures. {(q.error as any)?.message}</p>}

      <Section title="Today" data-tour-id="uro-today">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          <Tile icon={Users} label="Arrived" value={t.arrived ?? 0} />
          <Tile icon={Clock} label="Not seen yet" value={t.not_seen ?? 0} tone={(t.not_seen ?? 0) > 0 ? "bad" : "plain"} hint="Red on the list below" />
          <Tile icon={Stethoscope} label="With the doctor" value={t.with_doctor ?? 0} tone="warn" />
          <Tile icon={FlaskConical} label="Results to read" value={t.results ?? 0} hint="Tests or scans ordered" />
          <Tile icon={CheckCircle2} label="Seen" value={t.seen ?? 0} tone="good" hint="Green on the list below" />
        </div>
      </Section>

      <Section title="Urology's money today" data-tour-id="uro-money">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Tile icon={Receipt} label="Billed today" value={naira(m.billed_today)} to="/hospital/urology-billing" />
          <Tile icon={Wallet} label="Taken today" value={naira(m.taken_today)} tone="good" hint="Cash, card and transfers on urology's bills" to="/hospital/urology-billing" />
          <Tile icon={AlertTriangle} label="Still owed" value={naira(m.owed)} tone={Number(m.owed) > 0 ? "warn" : "plain"}
            hint={`${m.open_bills ?? 0} open bill${Number(m.open_bills) === 1 ? "" : "s"}`} to="/hospital/urology-billing" />
        </div>
      </Section>

      <Section title="Follow-up & stents" data-tour-id="uro-followup">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Tile icon={AlertTriangle} label="Overdue stents" value={f.overdue_stents ?? 0} tone={(f.overdue_stents ?? 0) > 0 ? "bad" : "plain"} hint="Past the planned removal" to="/clinical-followup?view=stents&stents=overdue" />
          <Tile icon={CalendarClock} label="Stents due this week" value={f.stents_due_week ?? 0} tone={(f.stents_due_week ?? 0) > 0 ? "warn" : "plain"} to="/clinical-followup?view=stents&stents=due_soon" />
          <Tile icon={Clock} label="Awaiting investigations" value={f.awaiting_investigations ?? 0} to="/clinical-followup?queue=waiting" />
          <Tile icon={FlaskConical} label="Overdue investigations" value={f.overdue_investigations ?? 0} tone={(f.overdue_investigations ?? 0) > 0 ? "bad" : "plain"} hint="Result later than expected" to="/clinical-followup?queue=waiting" />
          <Tile icon={ClipboardList} label="Ready for doctor review" value={f.ready_for_review ?? 0} tone={(f.ready_for_review ?? 0) > 0 ? "good" : "plain"} hint="Every result is in" to="/clinical-followup?queue=ready" />
          <Tile icon={PhoneCall} label="Patients to contact" value={f.to_contact ?? 0} to="/clinical-followup?queue=awaiting_contact" />
          <Tile icon={PhoneOff} label="Unable to reach" value={f.unable_to_reach ?? 0} tone={(f.unable_to_reach ?? 0) > 0 ? "warn" : "plain"} hint="Last call not answered" to="/clinical-followup?queue=unreached" />
          <Tile icon={CheckCircle2} label="Completed this week" value={f.completed_week ?? 0} tone="good" to="/clinical-followup?queue=contacted" />
        </div>
      </Section>

      <Tabs key={tabParam} defaultValue={["prices", "stock"].includes(tabParam) ? tabParam : "patients"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="patients" data-tour-id="uro-patients-tab">Today's patients{visits.length > 0 && <Badge variant="secondary" className="ml-1.5">{visits.length}</Badge>}</TabsTrigger>
            <TabsTrigger value="prices" data-tour-id="uro-prices-tab"><Tag className="mr-1 h-3.5 w-3.5" />Urology's prices</TabsTrigger>
            <TabsTrigger value="stock" data-tour-id="uro-stock-tab"><Boxes className="mr-1 h-3.5 w-3.5" />Urology's stock</TabsTrigger>
          </TabsList>
          <div className="flex flex-wrap gap-2 text-sm">
            <Button asChild size="sm" variant="outline"><Link to="/clinical-followup"><ClipboardList className="mr-1.5 h-4 w-4" />Follow-up & stents</Link></Button>
            <Button asChild size="sm" variant="outline"><Link to="/hospital/urology-billing"><Receipt className="mr-1.5 h-4 w-4" />Billing & cashier</Link></Button>
            {books && <Button asChild size="sm" variant="outline"><Link to="/finance/books?company=CLF"><BookOpen className="mr-1.5 h-4 w-4" />Urology Books</Link></Button>}
          </div>
        </div>

        <TabsContent value="patients">
          <Card>
            <CardContent className="p-0">
              {q.isLoading ? <p className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></p>
                : !visits.length ? (
                  <div className="flex flex-col items-center gap-2 py-10 text-center">
                    <p className="text-sm text-muted-foreground">No urology patients yet today.</p>
                    <Button size="sm" onClick={() => setArriving(true)} className="gap-1.5"><UserCheck className="h-4 w-4" /> Arrive a patient</Button>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Ticket</TableHead><TableHead>Patient</TableHead><TableHead>Came</TableHead><TableHead>Doctor</TableHead>
                        <TableHead>Who pays</TableHead><TableHead>Where they are</TableHead><TableHead className="text-right">Urology bill</TableHead><TableHead className="w-0" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visits.map((v) => {
                        const owing = Number(v.billed) - Number(v.paid);
                        return (
                          <TableRow key={v.id} className={cn("cursor-pointer", seenTint(v.status, v.visit_purpose))} onClick={() => navigate(`/hospital/patients/${v.mrn}`)}>
                            <TableCell className="font-mono text-sm">{v.queue_number ?? "—"}</TableCell>
                            <TableCell>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold">{[v.first_name, v.last_name].filter(Boolean).join(" ")}</span>
                                {v.registered_entity === "UROLOGY" && <Badge variant="outline" className="border-teal-600/50 text-teal-700 dark:text-teal-300">Urology</Badge>}
                              </div>
                              <p className="text-xs text-muted-foreground"><Mrn v={v.mrn} />{[v.gender ? v.gender[0].toUpperCase() : "", age(v.date_of_birth)].filter(Boolean).length ? ` · ${[v.gender ? v.gender[0].toUpperCase() : "", age(v.date_of_birth)].filter(Boolean).join(" ")}` : ""}{v.chief_complaint ? ` · ${v.chief_complaint}` : ""}</p>
                            </TableCell>
                            <TableCell className="text-sm tabular-nums">{time(v.created_at)}</TableCell>
                            <TableCell className="text-sm">{v.doctor_name ?? <span className="text-muted-foreground">Any urology doctor</span>}</TableCell>
                            <TableCell className="text-sm">{payer(v)}</TableCell>
                            <TableCell className="text-sm first-letter:uppercase">{encounterStatusLabel(v.status)}</TableCell>
                            <TableCell className="text-right text-sm tabular-nums">
                              {Number(v.bills) > 0 ? (
                                <>
                                  <span>{naira(v.billed)}</span>
                                  <p className={cn("text-xs", owing > 0 ? "font-medium text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400")}>{owing > 0 ? `${naira(owing)} to pay` : "Paid"}</p>
                                </>
                              ) : <span className="text-muted-foreground">No bill yet</span>}
                            </TableCell>
                            <TableCell className="text-right"><AddToFollowUp patientId={v.patient_id} label="Follow-up" /></TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="prices"><UrologyPrices /></TabsContent>
        {/* urology's own store, the same screens as Department Stores > Urology (client, 23 Dec 2026) */}
        <TabsContent value="stock"><StoreApiContext.Provider value={STORES_API}><StorePage dept="UROLOGY" /></StoreApiContext.Provider></TabsContent>
      </Tabs>

      <ScancareRegisterDialog entity="UROLOGY" open={registering} onClose={(p) => { setRegistering(false); if (p) setArriving(p); }} />
      <ArriveDialog open={!!arriving} patient={arriving === true ? undefined : arriving || undefined} onClose={() => setArriving(false)} />
    </div>
  );
}

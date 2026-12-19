/**
 * OB-GYN and antenatal (client, 18 Dec 2026): today's antenatal and gynaecology queues, one press apart (19 Dec), the register of every pregnancy (the old system's too) and the
 * deliveries. One press opens the mother's panel, where the visit is recorded, anything is corrected and the doctor prescribes.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Heart, HeartPulse, Loader2, Plus, RefreshCw, Search, Stethoscope } from "lucide-react";
import { motion } from "framer-motion";
import { AlertBanner } from "@/components/AlertBanner";
import { isAntenatalVisit, SpecialistClinicDashboard, useClinicQueue } from "@/components/clinics/SpecialistClinicDashboard";
import { AncForm } from "@/components/mch/AncForm";
import { ANCWorkspacePanel } from "@/components/mch/ANCWorkspacePanel";
import { AntenatalQueue } from "@/components/mch/AntenatalQueue";
import { ANCStatusBadge, fmtDay, gestation, highBp, MODE_NAMES, RiskBadges, todayIso } from "@/components/mch/mch-shared";
import { HistoryButton } from "@/components/shared/DepartmentHistory";
import { Mrn } from "@/components/shared/Mrn";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api-client";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";

type View = "current" | "due" | "missed" | "risk" | "delivered" | "all";
const VIEWS: { id: View; label: string; hint: string; tone: string }[] = [
  { id: "current", label: "Pregnant now", hint: "Every current pregnancy", tone: "text-green-700" },
  { id: "due", label: "Due in 4 weeks", hint: "Or past the due date", tone: "text-blue-700" },
  { id: "missed", label: "Visit overdue", hint: "Call them in", tone: "text-amber-700" },
  { id: "risk", label: "At risk", hint: "A risk, or high blood pressure", tone: "text-red-700" },
];
const PAGE = 50;
// The queues of this page. Another one is a line here and what it shows below.
type Queue = "antenatal" | "gynaecology";
const QUEUES: { id: Queue; label: string; icon: typeof Heart; mark: Record<string, string> }[] = [
  { id: "antenatal", label: "Antenatal", icon: HeartPulse, mark: { "data-tour-id": "antenatal-queue" } },
  { id: "gynaecology", label: "Gynaecology", icon: Stethoscope, mark: { "data-tour-id": "gynaecology-queue" } },
];
const LAST_QUEUE = "roy-obgyn-queue";
const lastQueue = () => { try { return localStorage.getItem(LAST_QUEUE); } catch { return null; } };

export default function MCHObGyn() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState("anc");
  const [view, setView] = useState<View>("current");
  const [find, setFind] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(0);
  const [year, setYear] = useState<number | undefined>(undefined);
  const [selected, setSelected] = useState<any | null>(null);
  const [queueVisit, setQueueVisit] = useState<number | undefined>(undefined);   // opened from today's queue
  const [booking, setBooking] = useState<{ patient?: any; encounterId?: number } | null>(null);

  useEffect(() => { const t = setTimeout(() => { setTerm(find.trim()); setPage(0); }, 350); return () => clearTimeout(t); }, [find]);

  const stats = useQuery({ queryKey: ["mch-stats"], queryFn: () => api.hospital.mch.stats() });
  const reg: Record<string, number> = stats.data?.register ?? {};
  // a search looks in every pregnancy, whichever list is open
  const list = useQuery({
    queryKey: ["anc-list", term ? "all" : view, term, page],
    queryFn: () => api.hospital.mch.listAnc({ view: term ? "all" : view, q: term, limit: PAGE, offset: page * PAGE }),
    refetchInterval: (q) => ((q.state.data as any)?.loading ? 15_000 : false),
  });
  const rows: any[] = list.data?.records ?? [];
  const total: number = list.data?.total ?? 0;
  const births = useQuery({ queryKey: ["mch-deliveries", year, term], queryFn: () => api.hospital.mch.deliveries({ year, q: term }), enabled: tab === "deliveries" });

  // From a clinic's queue: straight to the mother's current pregnancy, or to booking it.
  const askedFor = Number(params.get("patient") || 0);
  useEffect(() => {
    if (!askedFor) return;
    const visit = Number(params.get("visit") || 0) || undefined;
    setParams({}, { replace: true });
    openMother(askedFor, visit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedFor]);
  const openMother = (patientId: number, visit?: number) => void api.hospital.mch.listAnc({ patient_id: patientId, status: "active" }).then((r) => {
    if (r?.records?.[0]) { setSelected(r.records[0]); setQueueVisit(visit); } else pickQueue("antenatal");     // not booked yet: Book ANC is there
  });

  // Antenatal or Gynaecology: the address says it, so a link works; else the one this computer had open last.
  const asked = params.get("queue") ?? lastQueue();
  const queue: Queue = QUEUES.find((x) => x.id === asked)?.id ?? "antenatal";
  const pickQueue = (id: Queue) => {
    try { localStorage.setItem(LAST_QUEUE, id); } catch { /* private window */ }
    setParams({ queue: id }, { replace: true });
  };
  const ancQ = useQuery({ queryKey: ["antenatal-queue"], queryFn: () => api.hospital.mch.antenatalQueue(), refetchInterval: 30_000 });
  const gynQ = useClinicQueue("Gynaecology");
  const waiting: Record<Queue, number | undefined> = {
    antenatal: ancQ.data?.queue?.length,
    gynaecology: gynQ.data?.encounters?.filter((e: any) => !isAntenatalVisit(e)).length,
  };

  const choose = (v: View) => { setView(v); setPage(0); setFind(""); setTerm(""); setTab("anc"); };
  const refresh = () => { for (const k of ["anc-list", "mch-stats", "mch-deliveries", "antenatal-queue", "clinic-queue"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const today = todayIso();

  return (
    <motion.div className="space-y-5 p-6" {...motionTransitions.fadeInUp}>
      <AlertBanner />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="rounded-lg bg-pink-500/15 p-2"><Heart className="h-6 w-6 text-pink-600" /></div>
          <div>
            <h1 className="text-2xl font-bold">OB-GYN and antenatal</h1>
            <p className="text-sm text-muted-foreground">Today's antenatal and gynaecology queues, every pregnancy on record, deliveries and babies</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <HistoryButton dept="clinics" specialty="OB-GYN" title="Past antenatal and OB-GYN visits" />
          <Button variant="outline" size="sm" onClick={refresh}><RefreshCw className="mr-1 h-4 w-4" />Refresh</Button>
          <Button size="sm" onClick={() => setBooking({})}><Plus className="mr-1 h-4 w-4" />Book a pregnancy</Button>
        </div>
      </div>

      <div className="space-y-3">
        <div className="inline-flex overflow-hidden rounded-lg border border-border bg-card" role="group" aria-label="Which queue" data-tour-id="obgyn-queues">
          {QUEUES.map(({ id, label, icon: Icon, mark }) => (
            <button key={id} type="button" aria-pressed={queue === id} onClick={() => pickQueue(id)} {...mark}
              className={cn("flex items-center gap-2 px-4 py-2 text-sm font-medium transition-colors", queue === id ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-muted")}>
              <Icon className="h-4 w-4" />{label}
              <span className={cn("min-w-6 rounded-full px-1.5 text-center text-xs font-semibold leading-5", queue === id ? "bg-primary-foreground/20" : "bg-muted")}>{waiting[id] ?? "-"}</span>
            </button>
          ))}
        </div>
        {queue === "antenatal" ? (
          <AntenatalQueue
            onOpen={(anc, eid) => { setSelected(anc); setQueueVisit(eid); }}
            onBook={(patient, eid) => setBooking({ patient, encounterId: eid })} />
        ) : (
          <SpecialistClinicDashboard only="Gynaecology" hide={isAntenatalVisit} onAntenatal={openMother} />
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-tour-id="anc-lists">
        {VIEWS.map((v) => (
          <button key={v.id} type="button" aria-pressed={!term && view === v.id && tab === "anc"} onClick={() => choose(v.id)}
            className={cn("rounded-lg border bg-card px-4 py-3 text-left shadow-sm transition-colors hover:border-primary", !term && view === v.id && tab === "anc" && "border-primary ring-1 ring-primary")}>
            <p className="text-xs font-medium text-muted-foreground">{v.label}</p>
            <p className={cn("text-2xl font-bold", v.tone)}>{reg[v.id] ?? "-"}</p>
            <p className="text-xs text-muted-foreground">{v.hint}</p>
          </button>
        ))}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex flex-wrap items-center gap-2">
          <TabsList>
            <TabsTrigger value="anc">Antenatal register</TabsTrigger>
            <TabsTrigger value="deliveries">Deliveries</TabsTrigger>
          </TabsList>
          <div className="relative w-full max-w-xs">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input placeholder="Name, hospital number or phone" value={find} onChange={(e) => setFind(e.target.value)} className="h-9 pl-9 text-sm" />
          </div>
          {tab === "anc" && !term && (["delivered", "all"] as View[]).map((v) => (
            <Button key={v} size="sm" variant={view === v ? "default" : "outline"} onClick={() => choose(v)}>{v === "all" ? "Every pregnancy" : "Delivered"}</Button>
          ))}
        </div>

        <TabsContent value="anc" className="mt-3">
          {list.data?.loading && (
            <p className="mb-2 flex items-center gap-2 rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-900">
              <Loader2 className="h-4 w-4 animate-spin" />Bringing in the pregnancies from the old system. They appear here in a minute.
            </p>
          )}
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>{["Patient", "G/P", "Weeks", "Due date", "Risks", "Visits", "Last BP", "Next visit", "Status"].map((h) => <TableHead key={h} className="text-xs">{h}</TableHead>)}</TableRow>
                </TableHeader>
                <TableBody>
                  {list.isLoading && <TableRow><TableCell colSpan={9} className="py-8 text-center text-muted-foreground"><Loader2 className="mr-2 inline h-5 w-5 animate-spin" />Loading…</TableCell></TableRow>}
                  {!list.isLoading && rows.length === 0 && (
                    <TableRow><TableCell colSpan={9} className="py-8 text-center text-sm text-muted-foreground">{term ? `No pregnancy on record for "${term}".` : "Nobody on this list."}</TableCell></TableRow>
                  )}
                  {rows.map((r) => {
                    const late = r.status === "active" && r.next_visit && String(r.next_visit).slice(0, 10) < today;
                    return (
                      <TableRow key={r.id} className="cursor-pointer" onClick={() => { setSelected(r); setQueueVisit(undefined); }}>
                        <TableCell>
                          <p className="text-sm font-medium">{r.patient_name}</p>
                          <p className="text-xs text-muted-foreground"><Mrn v={r.mrn} />{r.phone ? ` · ${r.phone}` : ""}</p>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm">G{r.gravida ?? "?"} P{r.para ?? "?"}</TableCell>
                        <TableCell className="whitespace-nowrap text-sm font-medium">{r.status === "active" ? gestation(r) || "-" : "-"}</TableCell>
                        <TableCell className={cn("whitespace-nowrap text-sm", r.status === "active" && r.edd && String(r.edd).slice(0, 10) < today && "font-medium text-red-700")}>
                          {r.delivery_date ? `Born ${fmtDay(r.delivery_date)}` : fmtDay(r.edd) || "-"}
                        </TableCell>
                        <TableCell><RiskBadges risks={r.risk_factors} max={2} /></TableCell>
                        <TableCell className="whitespace-nowrap text-sm">{r.visits}{r.last_seen ? <span className="text-xs text-muted-foreground"> · last {fmtDay(r.last_seen)}</span> : ""}</TableCell>
                        <TableCell className={cn("text-sm", highBp(r.last_systolic, r.last_diastolic) && "font-semibold text-red-700")}>{r.last_systolic ? `${r.last_systolic}/${r.last_diastolic}` : "-"}</TableCell>
                        <TableCell className={cn("whitespace-nowrap text-sm", late && "font-medium text-amber-700")}>{r.status === "active" ? fmtDay(r.next_visit) || "-" : "-"}</TableCell>
                        <TableCell><ANCStatusBadge status={r.status} /></TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          {total > PAGE && (
            <div className="mt-2 flex items-center justify-end gap-2 text-sm">
              <span className="text-muted-foreground">{page * PAGE + 1} to {Math.min(total, (page + 1) * PAGE)} of {total.toLocaleString()}</span>
              <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Back</Button>
              <Button size="sm" variant="outline" disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </TabsContent>

        <TabsContent value="deliveries" className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            {(births.data?.years ?? []).map((y: any) => (
              <button key={y.year} type="button" aria-pressed={year === y.year} onClick={() => setYear(year === y.year ? undefined : y.year)}
                className={cn("rounded-md border bg-card px-3 py-1.5 text-left text-xs hover:border-primary", year === y.year && "border-primary ring-1 ring-primary")}>
                <span className="text-sm font-semibold">{y.year}: {y.total}</span><br />{y.svd} normal, {y.cs} caesarean, {y.assisted} assisted
              </button>
            ))}
          </div>
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader><TableRow>{["Date", "Mother", "How", "Baby", "Notes"].map((h) => <TableHead key={h} className="text-xs">{h}</TableHead>)}</TableRow></TableHeader>
                <TableBody>
                  {births.isLoading && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground"><Loader2 className="mr-2 inline h-5 w-5 animate-spin" />Loading…</TableCell></TableRow>}
                  {births.isSuccess && (births.data.deliveries ?? []).length === 0 && <TableRow><TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">No delivery found.</TableCell></TableRow>}
                  {(births.data?.deliveries ?? []).map((d: any) => (
                    <TableRow key={d.id} className="cursor-pointer" onClick={() => { setSelected({ id: d.anc_id, patient_id: d.patient_id, patient_name: d.patient_name, mrn: d.mrn, status: "delivered" }); setQueueVisit(undefined); }}>
                      <TableCell className="whitespace-nowrap text-sm">{fmtDay(d.delivery_date)}{d.delivery_time ? ` ${d.delivery_time}` : ""}</TableCell>
                      <TableCell><p className="text-sm font-medium">{d.patient_name}</p><p className="text-xs text-muted-foreground"><Mrn v={d.mrn} /></p></TableCell>
                      <TableCell className="text-sm">{d.mode_of_delivery ? MODE_NAMES[d.mode_of_delivery] ?? d.mode_of_delivery : "not written"}</TableCell>
                      <TableCell className="text-xs">{(d.babies ?? []).map((b: any) => <p key={b.id}>{b.name} · <Mrn v={b.mrn} /></p>)}</TableCell>
                      <TableCell className="max-w-sm text-xs text-muted-foreground">{d.notes}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {selected && (
        <ANCWorkspacePanel key={selected.id} anc={selected} encounterId={queueVisit} onOpenOther={setSelected}
          onClose={() => { setSelected(null); setQueueVisit(undefined); }} />
      )}
      <AncForm open={!!booking} onClose={() => setBooking(null)} patient={booking?.patient} encounterId={booking?.encounterId}
        onSaved={(record, who) => {
          refresh();
          // booked from today's queue: straight on to today's visit
          if (record?.id) { setSelected({ ...record, patient_name: [who?.first_name, who?.last_name].filter(Boolean).join(" "), mrn: who?.mrn }); setQueueVisit(booking?.encounterId); }
        }} />
    </motion.div>
  );
}

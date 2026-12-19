/**
 * Item 3.4 (revised 5 Dec, user): each specialist clinic has its own dashboard and its own queue.
 *
 * The patient still appears on the OPD queue (and on IPD if admitted); the clinic sees the same visit here, with its
 * own metric cards and its own worklist, and does the work from this page: vitals, the doctor's panel, results,
 * the cashier and discharge - nothing sends the clinic to the OPD queue.
 * Patients arrive here when the front desk picks "Specialist clinic" and the clinic.
 *
 * "All clinics" is one list of everybody in any clinic; a clinic's name narrows it. With `only`, the same queue sits on
 * another page (the Gynaecology queue on OB-GYN and antenatal, client, 19 Dec 2026).
 */
import { payerWords } from "@/components/shared/PayerTag";
import { Mrn } from "@/components/shared/Mrn";
import { useMemo, useState } from "react";
import { richToPlain } from "@/lib/rich-text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Activity, BellRing, CheckCircle2, Clock, FlaskConical, HeartPulse, Loader2, ReceiptText, Stethoscope, Syringe, Users, Wallet,
} from "lucide-react";
import { PromptDoctorDialog } from "@/components/opd/PromptDoctorDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { VisitServicesButton } from "@/components/clinics/VisitServices";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { inQueue, QueueSearch } from "@/components/clinics/QueueSearch";
import { HistoryButton } from "@/components/shared/DepartmentHistory";
import { DischargeSummaryEditor, summaryUnfinished } from "@/components/opd/DischargeSummaryEditor";

const PRE_DOCTOR = ["patient_registered", "triaged", "nurse_assessment", "called"];
const STAGE: Record<string, { label: string; tone: string }> = {
  patient_registered: { label: "Waiting for vitals", tone: "border-amber-400 text-amber-700" },
  triaged: { label: "Waiting for vitals", tone: "border-amber-400 text-amber-700" },
  nurse_assessment: { label: "Ready for doctor", tone: "border-sky-400 text-sky-700" },
  called: { label: "Ready for doctor", tone: "border-sky-400 text-sky-700" },
  consulting: { label: "With doctor", tone: "border-blue-500 text-blue-700" },
  lab_ordered: { label: "Tests ordered", tone: "border-teal-400 text-teal-700" },
  awaiting_results: { label: "Results back", tone: "border-teal-500 text-teal-800" },
  pharmacy_dispensing: { label: "Pharmacy", tone: "border-green-400 text-green-700" },
  billing_pending: { label: "Cashier / discharge", tone: "border-green-500 text-green-800" },
};
const mins = (ts?: string | null) => (ts ? Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000)) : 0);
const fmtMins = (m?: number | null) => (m == null ? "-" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);
const naira = (n: number) => `₦${Math.round(n).toLocaleString()}`;
const emptyVitals = { bp_systolic: "", bp_diastolic: "", temperature: "", pulse: "", spo2: "", respiratory_rate: "", weight: "" };

export const ALL_CLINICS = "all";
const LAST_CLINIC = "roy-clinic-open";
const remembered = () => { try { return localStorage.getItem(LAST_CLINIC) || ""; } catch { return ""; } };

/** A mother checked in for Antenatal and not sent on to another clinic. */
export const isAntenatalVisit = (e: any) => e.clinic_specialty === "Antenatal" || (e.visit_purpose === "antenatal" && !e.clinic_specialty);
const clinicOf = (e: any): string => e.clinic_specialty || "Antenatal";

/** Who is in a clinic now: today's visits, as on the main queue. The same key everywhere, so it is fetched once. */
export const useClinicQueue = (clinic: string) => useQuery({
  queryKey: ["clinic-queue", clinic],
  queryFn: () => api.hospital.queue.list({ active_only: true, clinic, within_hours: 24, exclude_inpatients: true, limit: 200 }),
  enabled: !!clinic, refetchInterval: 30_000,
});

export function SpecialistClinicDashboard({ only, hide, onAntenatal }: {
  only?: string;                                                  // this clinic alone, without the picker
  hide?: (e: any) => boolean;                                     // visits the page already shows elsewhere
  onAntenatal?: (patientId: number, visitId: number) => void;     // open her record on this page
} = {}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const clinicsQ = useQuery({ queryKey: ["specialist-clinics"], queryFn: () => api.hospital.queue.specialistClinics(), refetchInterval: 30_000, enabled: !only });
  const clinics: any[] = clinicsQ.data?.clinics ?? [];
  // the antenatal clinic has its own page, opened from its own button below
  const busy = clinics.filter((c) => (c.active > 0 || c.done_today > 0) && c.specialty !== "Antenatal");
  const antenatal = clinics.find((c) => c.specialty === "Antenatal")?.active ?? 0;
  const clinic = only || searchParams.get("clinic") || remembered() || ALL_CLINICS;     // the clinic this computer had open last
  const all = clinic === ALL_CLINICS;
  const pick = (c: string) => {
    try { localStorage.setItem(LAST_CLINIC, c); } catch { /* private window */ }
    const n = new URLSearchParams(searchParams); n.set("clinic", c); setSearchParams(n, { replace: true });
  };
  const openAntenatal = onAntenatal ?? ((patientId: number, visitId: number) => navigate(`/hospital/mch?patient=${patientId}&visit=${visitId}`));

  const activeQ = useClinicQueue(clinic);
  const doneQ = useQuery({
    queryKey: ["clinic-queue", clinic, "discharged"],
    queryFn: () => api.hospital.queue.list({ status: "discharged", clinic, limit: 200 }),
    enabled: !!clinic, refetchInterval: 60_000,
  });
  const active: any[] = (activeQ.data?.encounters ?? []).filter((e: any) => e.status !== "discharged" && !hide?.(e));
  // those the doctor is done with come last; a search looks in the whole queue
  const [find, setFind] = useState("");
  const done = (e: any) => Number(["pharmacy_dispensing", "billing_pending"].includes(e.status));
  const listed = active.filter((e) => inQueue(e, find)).sort((a, b) => done(a) - done(b));
  const today = new Date().toDateString();
  const seenToday: any[] = (doneQ.data?.encounters ?? []).filter((e: any) => e.discharge_at && new Date(e.discharge_at).toDateString() === today && !hide?.(e));

  const kpi = useMemo(() => {
    const waiting = active.filter((e) => PRE_DOCTOR.includes(e.status));
    const waits = waiting.map((e) => mins(e.created_at));
    return {
      waiting: waiting.length,
      withDoctor: active.filter((e) => e.status === "consulting").length,
      after: active.filter((e) => !PRE_DOCTOR.includes(e.status) && e.status !== "consulting").length,
      seen: seenToday.length,
      longest: waits.length ? Math.max(...waits) : null,
      average: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null,
      owed: active.reduce((s, e) => s + Number(e.amount_owed || 0), 0),
    };
  }, [active, seenToday]);

  const refresh = () => {
    for (const k of ["clinic-queue", "specialist-clinics", "clinical-queue", "antenatal-queue"]) void qc.invalidateQueries({ queryKey: [k] });
  };

  // ── Vitals ──
  const [vitalsEnc, setVitalsEnc] = useState<any | null>(null);
  const [vitals, setVitals] = useState({ ...emptyVitals });
  const vitalsMut = useMutation({
    mutationFn: async () => {
      const n = (v: string) => (v ? Number(v) : undefined);
      await api.hospital.nursing.recordVitals({
        patient_id: Number(vitalsEnc.patient_id), encounter_id: Number(vitalsEnc.id),
        bp_systolic: n(vitals.bp_systolic), bp_diastolic: n(vitals.bp_diastolic), temperature: n(vitals.temperature),
        pulse: n(vitals.pulse), spo2: n(vitals.spo2), respiratory_rate: n(vitals.respiratory_rate), weight: n(vitals.weight),
      });
      return api.hospital.queue.nursingDone(vitalsEnc.id);
    },
    onSuccess: () => { toast({ title: "Vitals saved - ready for the doctor" }); setVitalsEnc(null); setVitals({ ...emptyVitals }); refresh(); },
    onError: (e: any) => toast({ title: "Vitals not saved", description: e?.message, variant: "destructive" }),
  });

  // ── Doctor ──
  const [panelEnc, setPanelEnc] = useState<any | null>(null);
  const [panelTab, setPanelTab] = useState<string | undefined>();
  const openDoctor = async (enc: any, tab = "notes") => {
    if (["patient_registered", "triaged", "nurse_assessment", "called", "awaiting_results"].includes(enc.status)) {
      try {
        await api.hospital.queue.consult(String(enc.id), { doctor_id: enc.doctor_id || undefined });
        refresh();
      } catch (e: any) {
        toast({ title: "Could not start the consultation", description: e?.message, variant: "destructive" });
        return;
      }
    }
    setPanelTab(tab);
    setPanelEnc(enc);
  };

  // ── Discharge ──
  const [dischargeEnc, setDischargeEnc] = useState<any | null>(null);
  const [promptEnc, setPromptEnc] = useState<any | null>(null);   // item 4.2
  const [discharge, setDischarge] = useState({ disposition: "home", discharge_summary: "" });
  const dischargeMut = useMutation({
    mutationFn: () => api.hospital.queue.discharge(String(dischargeEnc.id), discharge),
    onSuccess: () => { toast({ title: "Patient discharged" }); setDischargeEnc(null); setDischarge({ disposition: "home", discharge_summary: "" }); refresh(); },
    onError: (e: any) => toast({ title: "Discharge failed", description: e?.message, variant: "destructive" }),
  });

  const pending = (e: any) =>
    Math.max(0, (e.lab_order_count ?? 0) - (e.lab_resulted_count ?? 0)) +
    Math.max(0, (e.radiology_order_count ?? 0) - (e.radiology_resulted_count ?? 0)) +
    Math.max(0, (e.prescription_count ?? 0) - (e.prescription_dispensed_count ?? 0));

  const action = (e: any) => {
    const owed = Number(e.amount_owed || 0);
    if (["patient_registered", "triaged"].includes(e.status))
      return <Button size="sm" className="h-7 gap-1 bg-teal-600 text-xs hover:bg-teal-700" onClick={() => setVitalsEnc(e)}><HeartPulse className="h-3.5 w-3.5" />Vitals</Button>;
    if (e.status === "awaiting_results")
      return <Button size="sm" className="h-7 gap-1 bg-teal-700 text-xs hover:bg-teal-800" onClick={() => void openDoctor(e, "results")}><FlaskConical className="h-3.5 w-3.5" />Review results</Button>;
    if (e.status === "billing_pending" && owed > 0.009)
      return <Button size="sm" variant="outline" className="h-7 gap-1 border-amber-500/60 text-xs text-amber-800" onClick={() => navigate(`/hospital/billing?patient_id=${e.patient_id}`)}><ReceiptText className="h-3.5 w-3.5" />At cashier</Button>;
    if (e.status === "billing_pending" && pending(e) === 0)
      return <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-green-800 dark:text-green-300" title="Everything is done and paid. The visit leaves the queue by itself. Press only to close it now" onClick={() => { setDischarge({ disposition: "home", discharge_summary: "" }); setDischargeEnc(e); }}><CheckCircle2 className="h-3.5 w-3.5" />Finished, leaving the queue</Button>;
    if (done(e)) return <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" title="The consultation is ended. Open it to read or add to it" onClick={() => void openDoctor(e)}><Stethoscope className="h-3.5 w-3.5" />Open</Button>;
    return <Button size="sm" className="h-7 gap-1 bg-blue-600 text-xs hover:bg-blue-700" onClick={() => void openDoctor(e)}><Stethoscope className="h-3.5 w-3.5" />Doctor</Button>;
  };

  const cards = [
    { label: "Waiting", value: kpi.waiting, icon: Users, tone: "text-amber-600", hint: "Not yet seen by the doctor" },
    { label: "With doctor", value: kpi.withDoctor, icon: Stethoscope, tone: "text-blue-600" },
    { label: "After the doctor", value: kpi.after, icon: Activity, tone: "text-teal-600", hint: "Results, pharmacy, cashier" },
    { label: "Seen today", value: kpi.seen, icon: CheckCircle2, tone: "text-green-600" },
    { label: "Longest wait", value: fmtMins(kpi.longest), icon: Clock, tone: kpi.longest && kpi.longest > 60 ? "text-red-600" : "text-slate-600",
      hint: kpi.average != null ? `Average ${fmtMins(kpi.average)}` : undefined },
    { label: "Owed now", value: naira(kpi.owed), icon: Wallet, tone: kpi.owed > 0 ? "text-amber-700" : "text-slate-600" },
  ];

  return (
    <div className="min-w-0 max-w-full space-y-4 overflow-x-hidden">
      {/* Clinic picker: everybody at once, each busy clinic with its count, any other clinic from the list */}
      {!only && <div className="flex flex-wrap items-center gap-1.5" data-tour-id="clinic-picker">
        {[{ specialty: ALL_CLINICS, active: clinicsQ.data?.active ?? 0 }, ...busy].map((c) => (
          <button key={c.specialty} type="button" aria-pressed={clinic === c.specialty} onClick={() => pick(c.specialty)}
            className={cn("flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
              clinic === c.specialty ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
            {c.specialty === ALL_CLINICS ? "All clinics" : c.specialty}
            {c.active > 0 && <Badge variant="secondary" className="h-5 px-1.5 text-xs">{c.active}</Badge>}
          </button>
        ))}
        <Select value={all || busy.some((c) => c.specialty === clinic) ? "" : clinic} onValueChange={pick}>
          <SelectTrigger className="h-9 w-48 text-sm"><SelectValue placeholder="Another clinic…" /></SelectTrigger>
          <SelectContent>
            {clinics.map((c) => <SelectItem key={c.specialty} value={c.specialty}>{c.specialty}{c.active ? ` (${c.active})` : ""}</SelectItem>)}
          </SelectContent>
        </Select>
        {/* the two clinics with their own page, so all the clinics are found from here (client, 17 Dec 2026) */}
        <Button size="sm" variant="outline" className="h-9 gap-1.5" onClick={() => navigate("/hospital/mch?queue=antenatal")}><HeartPulse className="h-4 w-4" /> OB-GYN &amp; antenatal
          {antenatal > 0 && <Badge variant="secondary" className="h-5 px-1.5 text-xs">{antenatal}</Badge>}</Button>
        <Button size="sm" variant="outline" className="h-9 gap-1.5" onClick={() => navigate("/hospital/immunisation")}><Syringe className="h-4 w-4" /> Immunisation</Button>
        {clinicsQ.isFetching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
      </div>}

          <QueueSearch value={find} onChange={setFind} shown={listed.length + seenToday.filter((e) => inQueue(e, find)).length} />

          {/* the numbers on one line, so the patients are what the page opens on */}
          <Card>
            <CardContent className="grid grid-cols-3 gap-x-4 gap-y-2 px-4 py-3 xl:grid-cols-6">
              {cards.map((k) => (
                <div key={k.label} className="flex items-center gap-2" title={k.hint}>
                  <k.icon className={cn("h-4 w-4 shrink-0", k.tone)} />
                  <div className="min-w-0">
                    <p className="text-xs text-muted-foreground">{k.label}</p>
                    <p className={cn("text-lg font-bold leading-tight", k.tone)}>{k.value}</p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 pb-2">
              <CardTitle className="text-sm">{all ? "Everybody in a clinic now" : `${clinic} queue`}</CardTitle>
              {!only && <HistoryButton dept="clinics" specialty={all ? undefined : clinic} title={all ? "Past clinic visits" : `${clinic} clinic: past visits`} />}
            </CardHeader>
            <CardContent className="p-0">
              {activeQ.isLoading ? (
                <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>
              ) : active.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">Nobody is waiting. Patients appear here when the front desk picks "Specialist clinic"{all ? " and the clinic" : ` and ${clinic}`}.</p>
              ) : listed.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">Nobody in this queue matches “{find.trim()}”. <button type="button" className="font-medium text-primary hover:underline" onClick={() => setFind("")}>Show everybody</button></p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-20">Ticket</TableHead>
                      <TableHead>Patient</TableHead>
                      {all && <TableHead>Clinic</TableHead>}
                      <TableHead>Stage</TableHead>
                      <TableHead>Doctor / room</TableHead>
                      <TableHead>Waiting</TableHead>
                      <TableHead>Owed</TableHead>
                      <TableHead className="text-right">Next step</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {listed.map((e) => {
                      const st = STAGE[e.status] ?? { label: String(e.status).replace(/_/g, " "), tone: "" };
                      return (
                        <TableRow key={e.id}>
                          <TableCell className="font-mono text-xs">{e.queue_number}</TableCell>
                          <TableCell>
                            <p className="text-sm font-medium">{e.patient_name}
                              {(e.visit_purpose === "antenatal" || e.clinic_specialty === "Antenatal") && (
                                <button type="button" className="ml-2 rounded-full border border-pink-300 px-2 py-0.5 text-xs font-medium text-pink-700 hover:bg-pink-50" title="Open her antenatal record"
                                  onClick={() => openAntenatal(Number(e.patient_id), Number(e.id))}>Antenatal record</button>
                              )}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              <Mrn v={e.mrn} />{" · "}{[e.age_display ?? e.patient_age, e.gender ?? e.patient_gender,
                                payerWords(e)].filter(Boolean).join(" · ")}
                            </p>
                            {e.chief_complaint && <p className="text-xs">{e.chief_complaint}</p>}
                          </TableCell>
                          {all && <TableCell><button type="button" className="text-left text-sm font-medium text-primary hover:underline" title="Show this clinic only" onClick={() => pick(clinicOf(e))}>{clinicOf(e)}</button></TableCell>}
                          <TableCell><Badge variant="outline" className={cn("text-xs", st.tone)}>{st.label}</Badge></TableCell>
                          <TableCell className="text-xs text-muted-foreground">{[e.doctor_name ?? e.consulting_doctor, e.consulting_room].filter(Boolean).join(" · ") || "-"}</TableCell>
                          <TableCell className="text-xs">{fmtMins(mins(e.created_at))}</TableCell>
                          <TableCell className={cn("text-xs", Number(e.amount_owed) > 0 && "font-medium text-amber-700")}>{Number(e.amount_owed) > 0 ? naira(Number(e.amount_owed)) : "-"}</TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-1">
                              {action(e)}
                              <VisitServicesButton encounterId={e.id} patient={e.patient_name ?? "the patient"} payerType={e.payer_type} />
                              <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs text-amber-700" title="Prompt the doctor" onClick={() => setPromptEnc(e)}>
                                <BellRing className="h-3.5 w-3.5" />Prompt
                              </Button>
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

          {seenToday.length > 0 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Seen today ({seenToday.length})</CardTitle></CardHeader>
              <CardContent className="space-y-1 pt-0">
                {seenToday.filter((e) => inQueue(e, find)).map((e) => (
                  // one short line per patient: the diagnosis only, the full summary on hover (walkthrough, 9 Dec 2026:
                  // the whole summary stretched the page sideways)
                  <div key={e.id} className="flex min-w-0 items-center gap-x-3 text-xs" title={e.discharge_summary ? richToPlain(e.discharge_summary) : undefined}>
                    <span className="shrink-0 font-mono text-muted-foreground">{e.queue_number}</span>
                    <span className="shrink-0 font-medium">{e.patient_name}</span>
                    <span className="shrink-0 text-muted-foreground"><Mrn v={e.mrn} /></span>
                    <span className="shrink-0 text-muted-foreground">gone {new Date(e.discharge_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>
                    {e.discharge_summary && <span className="min-w-0 flex-1 truncate text-muted-foreground">{shortSummary(e.discharge_summary)}</span>}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

      {/* Vitals */}
      <Dialog open={!!vitalsEnc} onOpenChange={(o) => { if (!o) setVitalsEnc(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><HeartPulse className="h-4 w-4 text-teal-500" />Record vitals</DialogTitle>
            <DialogDescription>{vitalsEnc?.queue_number} - {vitalsEnc?.patient_name}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 py-2">
            {([
              ["bp_systolic", "BP systolic (mmHg)"], ["bp_diastolic", "BP diastolic (mmHg)"], ["temperature", "Temperature (°C)"],
              ["pulse", "Pulse (bpm)"], ["spo2", "SpO₂ (%)"], ["respiratory_rate", "Respiratory rate"], ["weight", "Weight (kg)"],
            ] as const).map(([k, label]) => (
              <div key={k} className="space-y-1">
                <Label>{label}</Label>
                <Input type="number" step="0.1" value={vitals[k]} onChange={(ev) => setVitals((v) => ({ ...v, [k]: ev.target.value }))} />
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVitalsEnc(null)}>Cancel</Button>
            <Button className="bg-teal-600 hover:bg-teal-700" disabled={vitalsMut.isPending} onClick={() => vitalsMut.mutate()}>
              {vitalsMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save vitals
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Discharge */}
      <Dialog open={!!dischargeEnc} onOpenChange={(o) => { if (!o) setDischargeEnc(null); }}>
        <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Discharge from the {dischargeEnc ? clinicOf(dischargeEnc) : clinic} clinic</DialogTitle>
            <DialogDescription>{dischargeEnc?.queue_number} - {dischargeEnc?.patient_name}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label>Disposition</Label>
              <Select value={discharge.disposition} onValueChange={(v) => setDischarge((d) => ({ ...d, disposition: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="home">Home</SelectItem>
                  <SelectItem value="refer">Referred</SelectItem>
                  <SelectItem value="deceased">Deceased</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <DischargeSummaryEditor encounterId={dischargeEnc?.id} disposition={discharge.disposition} value={discharge.discharge_summary}
              onChange={(t) => setDischarge((d) => ({ ...d, discharge_summary: t }))} />
            <p className="text-xs text-muted-foreground">To admit the patient, the doctor requests admission from the doctor's panel; the nurses place them in a bed.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDischargeEnc(null)}>Cancel</Button>
            <Button className="bg-green-600 hover:bg-green-700" disabled={dischargeMut.isPending || !discharge.discharge_summary.trim() || summaryUnfinished(discharge.discharge_summary)} onClick={() => dischargeMut.mutate()}>
              {dischargeMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Discharge
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {panelEnc && (
        <OpdEncounterPanel
          encounter={{ id: panelEnc.id, mrn: panelEnc.mrn, patient_id: panelEnc.patient_id, patient_name: panelEnc.patient_name,
                       queue_number: panelEnc.queue_number, status: panelEnc.status }}
          initialTab={panelTab}
          onClose={() => { setPanelEnc(null); refresh(); }}
        />
      )}
      <PromptDoctorDialog enc={promptEnc} open={!!promptEnc} onOpenChange={(o) => { if (!o) setPromptEnc(null); }} />
    </div>
  );
}

/** "Diagnosis: Malaria (B50) - primary ..." out of a discharge summary, short; else its first words. */
function shortSummary(text: string): string {
  const t = richToPlain(text).replace(/\s+/g, " ");   // formatted summaries: the words
  const m = t.match(/Diagnosis:\s*-?\s*(.+?)(?:\s+-\s+primary|Examination|Investigations|Plan|$)/i);
  const out = m ? `Dx: ${m[1].replace(/\s*\(.*?\)/g, "").trim()}` : t;
  return out.length > 90 ? `${out.slice(0, 90)}…` : out;
}

/**
 * One pregnancy: everything the clinic holds on it, in one panel (client, 18 Dec 2026). The booking details, every visit, the tests,
 * scans and medicines of its dates, the delivery, the baby and her other pregnancies; all of it can be corrected here, and the
 * doctor writes notes, orders tests and prescribes from here while she is checked in.
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Baby, ChevronRight, ClipboardPlus, FlaskConical, Loader2, Pencil, Pill, Plus, Stethoscope, Syringe, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { AncForm } from "@/components/mch/AncForm";
import { AncVisitDialog } from "@/components/mch/AncVisitDialog";
import { useDoctorPanel } from "@/components/mch/useDoctorPanel";
import { Mrn } from "@/components/shared/Mrn";
import { PANEL_WIDTH } from "@/components/shared/panel-shared";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { richToPlain } from "@/lib/rich-text";
import { cn } from "@/lib/utils";
import {
  ANCStatusBadge, BoolCheck, DateBox, DetailRow, emptyDelivery, emptyNewborn, fmtDay, gestation, highBp, MODE_NAMES, RiskBadges, stripEmptyStrings, todayIso,
} from "@/components/mch/mch-shared";

const age = (dob?: string | null) => (dob ? Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 86400000)) : null);
const Empty = ({ children }: { children: React.ReactNode }) => <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
const Text = ({ label, value }: { label: string; value?: string | null }) => value ? (
  <div className="py-1.5"><p className="text-xs text-muted-foreground">{label}</p><p className="whitespace-pre-line text-sm">{value}</p></div>
) : null;

export function ANCWorkspacePanel({ anc: initialAnc, onClose, encounterId, onOpenOther }: {
  anc: { id: number | string; patient_id: number } & Record<string, any>;
  onClose: () => void;
  /** Opened from today's antenatal queue: the ANC visit is recorded on this hospital visit. */
  encounterId?: number;
  /** Open another of her pregnancies in this panel. */
  onOpenOther?: (anc: any) => void;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const { openDoctor, panel } = useDoctorPanel();
  const ancId = initialAnc.id;

  const [editOpen, setEditOpen] = useState(false);
  const [visitOpen, setVisitOpen] = useState(false);
  const [visit, setVisit] = useState<any | null>(null);
  const [removing, setRemoving] = useState<any | null>(null);
  const [read, setRead] = useState<number | null>(null);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [deliveryForm, setDeliveryForm] = useState<Record<string, any>>({ ...emptyDelivery });
  const [newbornOpen, setNewbornOpen] = useState(false);
  const [newbornForm, setNewbornForm] = useState({ ...emptyNewborn });

  const ancQ = useQuery({ queryKey: ["anc-detail", ancId], queryFn: () => api.hospital.mch.getAnc(ancId) });
  const anc: Record<string, any> = { ...initialAnc, ...(ancQ.data?.record ?? {}) };
  const visitsQ = useQuery({ queryKey: ["anc-visits", ancId], queryFn: () => api.hospital.mch.listVisits(ancId) });
  const visits: any[] = visitsQ.data?.visits ?? [];
  const chartQ = useQuery({ queryKey: ["anc-chart", ancId], queryFn: () => api.hospital.mch.ancChart(ancId), refetchInterval: 60_000 });
  const chart: any = chartQ.data ?? {};
  const labs: any[] = chart.labs ?? [], scans: any[] = chart.scans ?? [], meds: any[] = chart.medicines ?? [], others: any[] = chart.other_pregnancies ?? [];
  const here = chart.open_visit ?? null;
  const deliveryQ = useQuery({ queryKey: ["anc-delivery", ancId], queryFn: () => api.hospital.mch.getDelivery(ancId), enabled: anc.status === "delivered", retry: false });
  const delivery: any | null = deliveryQ.data?.record ?? null;
  const newbornQ = useQuery({ queryKey: ["anc-newborn", delivery?.id], queryFn: () => api.hospital.mch.getNewbornAssessments(delivery!.id), enabled: !!delivery?.id });
  const newborns: any[] = newbornQ.data?.assessments ?? [];
  const babiesQ = useQuery({ queryKey: ["mch-babies", anc.patient_id], queryFn: () => api.hospital.mch.listBabies(anc.patient_id) });
  const babies: any[] = babiesQ.data?.babies ?? [];

  const invalidateAll = () => {
    for (const k of ["anc-detail", "anc-visits", "anc-chart", "anc-delivery"]) void qc.invalidateQueries({ queryKey: [k, ancId] });
    for (const k of ["anc-list", "mch-stats", "mch-deliveries", "antenatal-queue"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const failed = (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" });

  const removeMut = useMutation({
    mutationFn: () => api.hospital.mch.removeVisit(removing.id),
    onSuccess: () => { toast({ title: "Visit removed" }); setRemoving(null); invalidateAll(); },
    onError: failed,
  });
  const deliveryMut = useMutation({
    mutationFn: () => {
      const n = (k: string) => (deliveryForm[k] === "" || deliveryForm[k] == null ? "" : Number(deliveryForm[k]));
      const body: Record<string, any> = { ...deliveryForm, duration_of_labour_hours: n("duration_of_labour_hours"), blood_loss_ml: n("blood_loss_ml") };
      if (delivery) return api.hospital.mch.updateDelivery(ancId, Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v === "" ? null : v])));
      return api.hospital.mch.recordDelivery(ancId, stripEmptyStrings(body));
    },
    onSuccess: () => { toast({ title: delivery ? "Delivery corrected" : "Delivery recorded" }); setDeliveryOpen(false); invalidateAll(); },
    onError: failed,
  });
  const openDelivery = () => {
    setDeliveryForm(delivery
      ? Object.fromEntries(Object.entries(emptyDelivery).map(([k, blank]) => [k, k === "delivery_date" ? String(delivery[k] ?? "").slice(0, 10) : typeof blank === "boolean" ? !!delivery[k] : delivery[k] ?? ""]))
      : { ...emptyDelivery, delivery_date: todayIso() });
    setDeliveryOpen(true);
  };

  const newbornMut = useMutation({
    mutationFn: (d: typeof newbornForm) => api.hospital.mch.addNewbornAssessment(delivery!.id, {
      ...stripEmptyStrings(d),
      birth_weight_kg: d.birth_weight_kg ? Number(d.birth_weight_kg) : undefined,
      length_cm: d.length_cm ? Number(d.length_cm) : undefined,
      head_circumference_cm: d.head_circumference_cm ? Number(d.head_circumference_cm) : undefined,
      apgar_1min: d.apgar_1min !== "" ? Number(d.apgar_1min) : undefined,
      apgar_5min: d.apgar_5min !== "" ? Number(d.apgar_5min) : undefined,
      apgar_10min: d.apgar_10min !== "" ? Number(d.apgar_10min) : undefined,
      gestational_age_at_birth: d.gestational_age_at_birth ? Number(d.gestational_age_at_birth) : undefined,
      father_name: d.father_name || undefined,
      place_of_birth: d.place_of_birth || undefined,
    }),
    onSuccess: (res: any) => {
      toast({ title: "Newborn assessment saved", description: res?.baby_patient?.mrn ? `Baby MRN ${res.baby_patient.mrn} created` : undefined });
      setNewbornOpen(false);
      setNewbornForm({ ...emptyNewborn });
      void qc.invalidateQueries({ queryKey: ["anc-newborn", delivery?.id] });
      // The assessment creates the baby's own patient record (mother_patient_id
      // -> anc.patient_id) as a side effect, so every babies-roster view needs
      // invalidating too -- previously only the assessment query itself was
      // invalidated, so a freshly-created baby didn't appear anywhere (this
      // panel's own list, the mother's chart, or the hospital-wide roster)
      // until something unrelated happened to refetch it.
      void qc.invalidateQueries({ queryKey: ["mch-babies", anc.patient_id] });
      void qc.invalidateQueries({ queryKey: ["patient-babies", anc.patient_id] });
      void qc.invalidateQueries({ queryKey: ["immunisation-babies"] });
      void qc.invalidateQueries({ queryKey: ["mch-babies", anc.patient_id] });
      invalidateAll();
    },
    onError: () => toast({ title: "Failed to save newborn assessment", variant: "destructive" }),
  });

  const withDoctor = (tab: string) => void openDoctor({ ...here, patient_id: Number(anc.patient_id), mrn: anc.mrn, patient_name: anc.patient_name }, tab);
  const notHere = here ? undefined : "She has to be checked in at the front desk first";
  const now = anc.status === "active" ? gestation(anc) : "";
  const lastBp = visits.find((v) => v.bp_systolic);
  const old = anc.external_source === "hope";
  const weeks = (v: any) => v.gestational_age_weeks ?? "-";

  return (
    <>
      <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
        <SheetContent className={cn(PANEL_WIDTH.wide, "flex flex-col p-0")} side="right">
          <SheetHeader className="shrink-0 space-y-2 border-b px-5 pb-3 pt-5 text-left">
            <div>
              <SheetTitle className="text-lg leading-tight">{anc.patient_name || "Pregnancy"}</SheetTitle>
              <SheetDescription className="text-sm">
                <Mrn v={anc.mrn} />{age(anc.date_of_birth) ? ` · ${age(anc.date_of_birth)} years` : ""}{anc.phone ? ` · ${anc.phone}` : ""}
              </SheetDescription>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <ANCStatusBadge status={anc.status} />
              {now && <span className="font-semibold">{now}</span>}
              {anc.edd && <span>Due {fmtDay(anc.edd)}</span>}
              <span>G{anc.gravida ?? "?"} P{anc.para ?? "?"}</span>
              {lastBp && <span className={cn(highBp(lastBp.bp_systolic, lastBp.bp_diastolic) && "font-semibold text-red-700")}>Last BP {lastBp.bp_systolic}/{lastBp.bp_diastolic}</span>}
            </div>
            <RiskBadges risks={anc.risk_factors} />
            <div className="flex flex-wrap gap-1.5 pt-1">
              <Button size="sm" className="h-8 gap-1.5" onClick={() => { setVisit(null); setVisitOpen(true); }}><ClipboardPlus className="h-4 w-4" />Record visit</Button>
              <span title={notHere} className="inline-flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" className="h-8 gap-1.5" disabled={!here} onClick={() => withDoctor("notes")}><Stethoscope className="h-4 w-4" />Doctor's note</Button>
                <Button size="sm" variant="outline" className="h-8 gap-1.5" disabled={!here} onClick={() => withDoctor("prescribe")}><Pill className="h-4 w-4" />Prescribe</Button>
                <Button size="sm" variant="outline" className="h-8 gap-1.5" disabled={!here} onClick={() => withDoctor("orders")}><FlaskConical className="h-4 w-4" />Order tests and scans</Button>
              </span>
              <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => setEditOpen(true)}><Pencil className="h-4 w-4" />Edit</Button>
              <Button size="sm" variant="ghost" className="h-8 gap-1" onClick={() => { onClose(); navigate(`/hospital/patients/${anc.mrn}`); }}>Full chart<ChevronRight className="h-4 w-4" /></Button>
            </div>
            {chartQ.isSuccess && !here && anc.status === "active" && <p className="text-xs text-muted-foreground">To write a note, prescribe or order tests, the front desk checks her in first.</p>}
          </SheetHeader>

          <Tabs defaultValue={encounterId ? "visits" : "overview"} className="flex min-h-0 flex-1 flex-col">
            <TabsList className="mx-5 mt-3 h-auto flex-wrap justify-start">
              <TabsTrigger value="overview">Pregnancy</TabsTrigger>
              <TabsTrigger value="visits">Visits ({visits.length})</TabsTrigger>
              <TabsTrigger value="tests">Tests and scans ({labs.length + scans.length})</TabsTrigger>
              <TabsTrigger value="medicines">Medicines ({meds.length})</TabsTrigger>
              <TabsTrigger value="delivery">Delivery and baby</TabsTrigger>
              {others.length > 0 && <TabsTrigger value="others">Other pregnancies ({others.length})</TabsTrigger>}
            </TabsList>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
              <TabsContent value="overview" className="mt-0 space-y-4">
                <div className="grid gap-x-8 md:grid-cols-2">
                  <div>
                    <DetailRow label="Last period (LMP)" value={fmtDay(anc.lmp)} />
                    <DetailRow label="Due date (EDD)" value={anc.edd ? `${fmtDay(anc.edd)}${anc.edd_from ? `, ${anc.edd_from}` : ""}` : undefined} />
                    <DetailRow label="Booked" value={fmtDay(anc.booked_on)} />
                    <DetailRow label="Ended" value={fmtDay(anc.ended_on)} />
                    <DetailRow label="Height" value={anc.height_cm ? `${Number(anc.height_cm)} cm` : undefined} />
                    <DetailRow label="Referred from" value={anc.referred_from} />
                    <DetailRow label="Allergies" value={anc.allergies} accent="text-red-700" />
                    <DetailRow label="Given" value={[anc.malaria_prophylaxis && "malaria prevention", anc.tetanus_toxoid && "tetanus vaccine", anc.iron_folic_acid && "iron and folic acid"].filter(Boolean).join(", ")} />
                  </div>
                  <div>
                    <DetailRow label="Blood group" value={[anc.blood_group, anc.rhesus].filter(Boolean).join(" ")} accent={anc.rhesus === "negative" ? "text-red-700" : undefined} />
                    <DetailRow label="Genotype" value={[anc.genotype, anc.partner_genotype && `partner ${anc.partner_genotype}`].filter(Boolean).join(", ")} />
                    {([["HIV", "hiv_status"], ["Hepatitis B", "hbsag"], ["Syphilis (VDRL)", "syphilis"]] as const).map(([label, k]) => (
                      <DetailRow key={k} label={label} value={anc[k] && anc[k] !== "unknown" ? anc[k] : "not known"} accent={anc[k] === "positive" ? "text-red-700" : undefined} />
                    ))}
                  </div>
                </div>
                <div className="grid gap-x-8 md:grid-cols-2">
                  <Text label="Delivery plan" value={anc.delivery_plan} />
                  <Text label="Earlier pregnancies" value={anc.obstetric_history} />
                  <Text label="Medical history" value={anc.medical_history} />
                  <Text label="Operations" value={anc.surgical_history} />
                  <Text label="Family history" value={anc.family_history} />
                  <Text label="Notes" value={anc.notes} />
                </div>
                {old && <p className="text-xs text-muted-foreground">Read from the old system's notes, bills and results. Press Edit to correct anything.</p>}
              </TabsContent>

              <TabsContent value="visits" className="mt-0">
                {visitsQ.isLoading ? <Empty>Loading…</Empty> : visits.length === 0 ? <Empty>No visit recorded yet.</Empty> : (
                  <Table>
                    <TableHeader><TableRow>{["Date", "Weeks", "BP", "Weight", "Fundal height", "Baby's heart", "Presentation", "Also", "Next", ""].map((h, i) => <TableHead key={i} className="px-2 text-xs">{h}</TableHead>)}</TableRow></TableHeader>
                    <TableBody>
                      {visits.map((v) => (
                        <VisitRows key={v.id} open={read === v.id} note={v.notes}
                          row={<>
                            <TableCell className="whitespace-nowrap px-2 text-sm font-medium">{fmtDay(v.visit_date)}</TableCell>
                            <TableCell className="px-2 text-sm">{weeks(v)}</TableCell>
                            <TableCell className={cn("px-2 text-sm", highBp(v.bp_systolic, v.bp_diastolic) && "font-semibold text-red-700")}>{v.bp_systolic ? `${v.bp_systolic}/${v.bp_diastolic ?? "?"}` : "-"}</TableCell>
                            <TableCell className="px-2 text-sm">{v.weight_kg ? `${Number(v.weight_kg)} kg` : "-"}</TableCell>
                            <TableCell className="px-2 text-sm">{v.fundal_height_cm ? `${Number(v.fundal_height_cm)} cm` : "-"}</TableCell>
                            <TableCell className="px-2 text-sm">{v.fetal_heart_rate ?? "-"}</TableCell>
                            <TableCell className="px-2 text-sm capitalize">{v.presentation ?? "-"}</TableCell>
                            <TableCell className="px-2 text-xs">{[v.oedema && "swelling", v.proteinuria && "protein in urine", v.urine_glucose && v.urine_glucose !== "nil" && `sugar ${v.urine_glucose}`, v.haemoglobin && `Hb ${Number(v.haemoglobin)}`].filter(Boolean).join(", ")}</TableCell>
                            <TableCell className="whitespace-nowrap px-2 text-xs">{fmtDay(v.next_visit_date) || "-"}</TableCell>
                            <TableCell className="whitespace-nowrap px-1 text-right">
                              {v.notes && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setRead(read === v.id ? null : v.id)}>{read === v.id ? "Close" : "Read"}</Button>}
                              <Button size="sm" variant="ghost" className="h-7 px-1.5" title="Correct this visit" aria-label="Correct this visit" onClick={() => { setVisit(v); setVisitOpen(true); }}><Pencil className="h-3.5 w-3.5" /></Button>
                              {!v.external_source && <Button size="sm" variant="ghost" className="h-7 px-1.5 text-red-700" title="Remove this visit" aria-label="Remove this visit" onClick={() => setRemoving(v)}><Trash2 className="h-3.5 w-3.5" /></Button>}
                            </TableCell>
                          </>}
                          extra={[v.drugs_given && `Medicines given: ${v.drugs_given}`, v.counselling_given && `Advice: ${v.counselling_given}`].filter(Boolean).join("\n")} />
                      ))}
                    </TableBody>
                  </Table>
                )}
              </TabsContent>

              <TabsContent value="tests" className="mt-0 space-y-4">
                {labs.length + scans.length === 0 && <Empty>No test or scan in this pregnancy.</Empty>}
                {scans.length > 0 && (
                  <section>
                    <p className="mb-1 text-sm font-semibold">Scans</p>
                    {scans.map((x) => (
                      <div key={x.id} className="border-b py-1.5 last:border-0">
                        <p className="text-sm"><span className="font-medium">{x.test_name}</span> <span className="text-xs text-muted-foreground">{fmtDay(x.ordered_at)}{!x.report && !x.impression ? " · no report in Roy" : ""}</span></p>
                        {(x.impression || x.report) && <p className="whitespace-pre-line text-xs">{richToPlain(x.impression || x.report)}</p>}
                      </div>
                    ))}
                  </section>
                )}
                {labs.length > 0 && (
                  <section>
                    <p className="mb-1 text-sm font-semibold">Laboratory</p>
                    {labs.map((x) => (
                      <div key={x.id} className="flex gap-3 border-b py-1.5 text-sm last:border-0">
                        <span className="w-24 shrink-0 text-xs text-muted-foreground">{fmtDay(x.ordered_at)}</span>
                        <span className="w-48 shrink-0">{x.test_name}</span>
                        <span className={cn("min-w-0 flex-1 text-xs", ["abnormal", "critical"].includes(x.interpretation) && "font-medium text-red-700")}>{x.result || (x.status === "resulted" ? "Result ready" : "No result yet")}</span>
                      </div>
                    ))}
                  </section>
                )}
              </TabsContent>

              <TabsContent value="medicines" className="mt-0">
                {meds.length === 0 ? <Empty>No medicine prescribed in this pregnancy.</Empty> : meds.map((m) => (
                  <div key={m.id} className="flex flex-wrap items-baseline gap-x-3 border-b py-1.5 text-sm last:border-0">
                    <span className="w-24 shrink-0 text-xs text-muted-foreground">{fmtDay(m.prescribed_at)}</span>
                    <span className="font-medium">{m.drug_name}</span>
                    <span className="text-xs">{[m.dosage, m.frequency, m.duration].filter(Boolean).join(", ")}</span>
                    <Badge variant="outline" className={cn("ml-auto text-xs", m.status === "dispensed" ? "border-green-300 text-green-700" : "border-amber-400 text-amber-700")}>{m.status === "dispensed" ? "Given" : "Not given yet"}</Badge>
                  </div>
                ))}
              </TabsContent>

              <TabsContent value="delivery" className="mt-0 space-y-4">
                {!delivery ? (
                  <div className="space-y-2 py-3 text-center">
                    <p className="text-sm text-muted-foreground">No delivery recorded.</p>
                    <Button size="sm" className="gap-1.5" onClick={openDelivery}><Baby className="h-4 w-4" />Record delivery</Button>
                  </div>
                ) : (
                  <section>
                    <div className="mb-1 flex items-center justify-between">
                      <p className="text-sm font-semibold">Delivery</p>
                      <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={openDelivery}><Pencil className="h-3.5 w-3.5" />Edit delivery</Button>
                    </div>
                    <DetailRow label="Date" value={[fmtDay(delivery.delivery_date), delivery.delivery_time].filter(Boolean).join(" at ")} />
                    <DetailRow label="At" value={delivery.delivery_date ? gestation(anc, String(delivery.delivery_date).slice(0, 10)) : undefined} />
                    <DetailRow label="How" value={delivery.mode_of_delivery ? MODE_NAMES[delivery.mode_of_delivery] ?? delivery.mode_of_delivery : "not written"} />
                    <DetailRow label="Reason" value={delivery.indication} />
                    <DetailRow label="Labour" value={delivery.duration_of_labour_hours ? `${Number(delivery.duration_of_labour_hours)} hours` : undefined} />
                    <DetailRow label="Blood loss" value={delivery.blood_loss_ml ? `${Number(delivery.blood_loss_ml)} mL` : undefined} />
                    <DetailRow label="Episiotomy" value={delivery.episiotomy ? "Yes" : undefined} />
                    <DetailRow label="Tear" value={delivery.perineal_tear} />
                    <DetailRow label="Anaesthesia" value={delivery.anaesthesia_type} />
                    <DetailRow label="Delivered by" value={delivery.attending_clinician} />
                    <Text label="Complications" value={delivery.maternal_complications} />
                    <Text label="Notes" value={delivery.notes} />
                  </section>
                )}
                {delivery && (
                  <section>
                    <div className="mb-1 flex items-center justify-between">
                      <p className="text-sm font-semibold">Baby at birth</p>
                      <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => { setNewbornForm({ ...emptyNewborn }); setNewbornOpen(true); }}><Plus className="h-3.5 w-3.5" />{newborns.length ? "Add another baby" : "Add the baby"}</Button>
                    </div>
                    {newborns.map((n) => (
                      <div key={n.id} className="border-b py-1 last:border-0">
                        <DetailRow label="Sex" value={n.sex} />
                        <DetailRow label="Birth weight" value={n.birth_weight_kg ? `${Number(n.birth_weight_kg)} kg` : undefined} />
                        <DetailRow label="Apgar 1 / 5 / 10 min" value={`${n.apgar_1min ?? "-"} / ${n.apgar_5min ?? "-"} / ${n.apgar_10min ?? "-"}`} />
                      </div>
                    ))}
                    {newborns.length === 0 && <p className="text-xs text-muted-foreground">Add the baby to record the birth weight and Apgar, and to open the baby's own record.</p>}
                  </section>
                )}
                <section>
                  <p className="mb-1 text-sm font-semibold">Her children at this hospital</p>
                  {babies.length === 0 && <p className="text-xs text-muted-foreground">None joined to her yet.</p>}
                  {babies.map((b) => (
                    <div key={b.id} className="flex items-center justify-between border-b py-1.5 text-sm last:border-0">
                      <span>{[b.first_name, b.middle_name, b.last_name].filter(Boolean).join(" ")} <span className="text-xs text-muted-foreground">{[b.gender, fmtDay(b.date_of_birth)].filter(Boolean).join(" · ")} · <Mrn v={b.mrn} /></span></span>
                      <span className="flex gap-1">
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => navigate(`/hospital/immunisation/${b.id}`)}><Syringe className="mr-1 h-3.5 w-3.5" />Vaccines</Button>
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => { onClose(); navigate(`/hospital/patients/${b.mrn}`); }}>Chart<ChevronRight className="h-3.5 w-3.5" /></Button>
                      </span>
                    </div>
                  ))}
                </section>
              </TabsContent>

              <TabsContent value="others" className="mt-0">
                {others.map((o) => (
                  <button key={o.id} type="button" className="flex w-full flex-wrap items-center gap-x-3 border-b px-1 py-2 text-left text-sm last:border-0 hover:bg-muted/40"
                    onClick={() => onOpenOther?.({ id: o.id, patient_id: anc.patient_id, patient_name: anc.patient_name, mrn: anc.mrn })}>
                    <span className="font-medium">{fmtDay(o.delivery_date ?? o.edd ?? o.booked_on)}</span>
                    <ANCStatusBadge status={o.status} />
                    <span className="text-xs">{o.mode_of_delivery ? MODE_NAMES[o.mode_of_delivery] : ""}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{o.delivery_notes}</span>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </button>
                ))}
              </TabsContent>
            </div>
          </Tabs>
        </SheetContent>
      </Sheet>

      <AncForm open={editOpen} onClose={() => setEditOpen(false)} anc={anc} fromLab={chart.from_lab} onSaved={invalidateAll} />
      <AncVisitDialog open={visitOpen} onClose={() => setVisitOpen(false)} anc={anc} visit={visit} vitals={chart.vitals}
        encounter={here ?? (encounterId ? { id: encounterId, status: "" } : null)} onSaved={invalidateAll} />
      {panel}

      <Dialog open={!!removing} onOpenChange={(o) => { if (!o) setRemoving(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><AlertTriangle className="h-5 w-5 text-red-600" />Remove this visit?</DialogTitle>
            <DialogDescription>The visit of {fmtDay(removing?.visit_date)} comes off her antenatal record. Do this only if it was recorded by mistake.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>Keep it</Button>
            <Button variant="destructive" disabled={removeMut.isPending} onClick={() => removeMut.mutate()}>Remove</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deliveryOpen} onOpenChange={setDeliveryOpen}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{delivery ? "Edit the delivery" : "Record the delivery"}</DialogTitle>
            <DialogDescription>{anc.patient_name}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground" htmlFor="d-date">Date</Label>
              <DateBox id="d-date" value={deliveryForm.delivery_date} onChange={(v) => setDeliveryForm((p) => ({ ...p, delivery_date: v }))} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground" htmlFor="d-time">Time (24 hours, 14:30)</Label>
              <Input id="d-time" value={deliveryForm.delivery_time ?? ""} placeholder="14:30" onChange={(e) => setDeliveryForm((p) => ({ ...p, delivery_time: e.target.value }))} className="h-8 text-sm" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">How the baby was born</Label>
              <Select value={deliveryForm.mode_of_delivery || ""} onValueChange={(v) => setDeliveryForm((p) => ({ ...p, mode_of_delivery: v }))}>
                <SelectTrigger className="h-8 text-sm" aria-label="How the baby was born"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{Object.entries(MODE_NAMES).map(([k, n]) => <SelectItem key={k} value={k}>{n}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {([["anaesthesia_type", "Anaesthesia"], ["duration_of_labour_hours", "Labour (hours)", "number"], ["blood_loss_ml", "Blood loss (mL)", "number"],
               ["perineal_tear", "Tear (grade)"], ["attending_clinician", "Delivered by"]] as const).map(([k, label, type]) => (
              <div key={k} className="space-y-1">
                <Label className="text-xs text-muted-foreground" htmlFor={`d-${k}`}>{label}</Label>
                <Input id={`d-${k}`} type={type ?? "text"} step="any" value={deliveryForm[k] ?? ""} onChange={(e) => setDeliveryForm((p) => ({ ...p, [k]: e.target.value }))} className="h-8 text-sm" />
              </div>
            ))}
            {([["indication", "Reason for caesarean or vacuum"], ["maternal_complications", "Complications"], ["notes", "Notes"]] as const).map(([k, label]) => (
              <div key={k} className="col-span-2 space-y-1">
                <Label className="text-xs text-muted-foreground" htmlFor={`d-${k}`}>{label}</Label>
                <Textarea id={`d-${k}`} value={deliveryForm[k] ?? ""} onChange={(e) => setDeliveryForm((p) => ({ ...p, [k]: e.target.value }))} className="min-h-[3rem] text-sm" />
              </div>
            ))}
            <div className="col-span-2 flex gap-4">
              <BoolCheck label="Placenta complete" checked={!!deliveryForm.placenta_complete} onChange={(v) => setDeliveryForm((p) => ({ ...p, placenta_complete: v }))} />
              <BoolCheck label="Episiotomy" checked={!!deliveryForm.episiotomy} onChange={(v) => setDeliveryForm((p) => ({ ...p, episiotomy: v }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeliveryOpen(false)}>Cancel</Button>
            <Button disabled={deliveryMut.isPending || !deliveryForm.delivery_date} onClick={() => deliveryMut.mutate()}>{deliveryMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{delivery ? "Save changes" : "Record delivery"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Newborn Assessment Dialog ──────────────────────────────────────── */}
      <Dialog open={newbornOpen} onOpenChange={setNewbornOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Baby className="w-5 h-5 text-sky-500" /> Baby at birth</DialogTitle>
            <DialogDescription>Delivery recorded {delivery?.delivery_date}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 mt-2">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Sex</Label>
              <Select value={newbornForm.sex} onValueChange={v => setNewbornForm(p => ({ ...p, sex: v }))}>
                <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{["male", "female", "indeterminate"].map(o => <SelectItem key={o} value={o} className="capitalize">{o}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {[
              { key: "birth_weight_kg", label: "Birth Weight (kg)", type: "number" },
              { key: "length_cm", label: "Length (cm)", type: "number" },
              { key: "head_circumference_cm", label: "Head Circ. (cm)", type: "number" },
              { key: "apgar_1min", label: "Apgar 1min (0-10)", type: "number" },
              { key: "apgar_5min", label: "Apgar 5min (0-10)", type: "number" },
              { key: "apgar_10min", label: "Apgar 10min (0-10)", type: "number" },
              { key: "gestational_age_at_birth", label: "GA at Birth (wks)", type: "number" },
              { key: "resuscitation_type", label: "Resuscitation Type" },
              { key: "place_of_birth", label: "Place of Birth" },
              { key: "father_name", label: "Father's / Guardian's Name" },
              { key: "congenital_anomalies", label: "Congenital Anomalies", colSpan: 2 },
              { key: "notes", label: "Notes", colSpan: 2 },
            ].map(f => (
              <div key={f.key} className={cn("space-y-1", (f as any).colSpan === 2 ? "col-span-2" : "")}>
                <Label className="text-xs text-muted-foreground">{f.label}</Label>
                {(f as any).colSpan === 2
                  ? <Textarea value={(newbornForm as any)[f.key] || ""} onChange={e => setNewbornForm(p => ({ ...p, [f.key]: e.target.value }))} className="h-14 text-sm resize-none" />
                  : <Input type={f.type || "text"} value={(newbornForm as any)[f.key] || ""} onChange={e => setNewbornForm(p => ({ ...p, [f.key]: e.target.value }))} className="h-8 text-sm" />
                }
              </div>
            ))}
            <div className="col-span-2 grid grid-cols-2 gap-2">
              {[
                ["cry_at_birth", "Cry at birth"],
                ["resuscitation_needed", "Resuscitation needed"],
                ["eye_prophylaxis", "Eye prophylaxis given"],
                ["vitamin_k_given", "Vitamin K given"],
                ["bcg_given", "BCG given"],
                ["opv0_given", "OPV 0 given"],
                ["hbv_given", "HBV birth dose given"],
                ["breast_feeding_initiated", "Breastfeeding initiated"],
              ].map(([k, l]) => (
                <BoolCheck key={k} label={l} checked={!!(newbornForm as any)[k]} onChange={v => setNewbornForm(p => ({ ...p, [k]: v }))} />
              ))}
            </div>
          </div>
          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={() => setNewbornOpen(false)}>Cancel</Button>
            <Button className="bg-blue-600 hover:bg-blue-700" disabled={newbornMut.isPending} onClick={() => newbornMut.mutate(newbornForm)}>
              {newbornMut.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null} Save Assessment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A visit's line, with the doctor's own words under it when Read is pressed. */
function VisitRows({ row, open, note, extra }: { row: React.ReactNode; open: boolean; note?: string | null; extra?: string }) {
  return (
    <>
      <TableRow>{row}</TableRow>
      {open && <TableRow className="hover:bg-transparent"><TableCell colSpan={10} className="whitespace-pre-line bg-muted/30 px-3 py-2 text-sm">{[note, extra].filter(Boolean).join("\n\n")}</TableCell></TableRow>}
    </>
  );
}

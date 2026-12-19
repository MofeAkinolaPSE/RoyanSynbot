import { Mrn } from "@/components/shared/Mrn";
import { showPaymentNeeded } from "@/lib/pay-first";
import { useState, useMemo } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { BackButton } from "@/components/BackButton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Syringe, Loader2, Plus, Trash2, ExternalLink, Baby as BabyIcon,
} from "lucide-react";
import { StockPrompt, type NeededItem } from "@/components/stores/StockNeeded";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { AlertBanner } from "@/components/AlertBanner";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";

const SCHEDULE_STATUS_BADGE: Record<string, string> = {
  given:    "bg-green-100 text-green-700 border-green-300",
  overdue:  "bg-red-100 text-red-700 border-red-300",
  upcoming: "bg-orange-100 text-orange-700 border-orange-300",
};

const SCHEDULE_STATUS_LABEL: Record<string, string> = {
  given: "Given",
  overdue: "Overdue",
  upcoming: "Upcoming",
};

type DoseRow = {
  checked: boolean;
  vaccine_name: string;
  dose_number: string;
  date_given: string;
  batch_number: string;
  site: string;
  next_due_date: string;
  reaction: string;
  isOther?: boolean;
  // what the dose is billed as: "" = the vaccine's usual price-list item, "0" = record only, else a service id
  service_id?: string;
  /** given now; given here on an earlier day (its payment is looked for, else it goes to the cashier); or given
   *  elsewhere (for the card only: no charge, no stock) - client, 17 Dec 2026 */
  how: How;
};
type How = "now" | "here" | "elsewhere";
const HOW: [How, string, string][] = [
  ["now", "Given now", "The patient pays first, then it is given."],
  ["here", "Given here before", "Roy looks for the payment. If there is none, it goes to the cashier."],
  ["elsewhere", "Given elsewhere", "For the card only. Nothing to pay."],
];
/** Where the money for a dose stands. */
const PAY: Record<string, string> = {
  paid: "border-green-600/50 text-green-700 dark:text-green-400", covered: "border-violet-500/50 text-violet-700 dark:text-violet-300",
  to_pay: "border-red-500/50 text-red-700 dark:text-red-400", not_billed: "border-amber-500/50 text-amber-700 dark:text-amber-400",
};

const emptyOtherRow: DoseRow = {
  checked: true, vaccine_name: "", dose_number: "", date_given: "",
  batch_number: "", site: "", next_due_date: "", reaction: "", isOther: true, how: "now",
};

function ageFromDob(dob?: string): string {
  if (!dob) return "—";
  const d = new Date(dob);
  const days = Math.floor((Date.now() - d.getTime()) / (24 * 3600 * 1000));
  if (isNaN(days)) return "—";
  if (days < 60) return `${days} days`;
  if (days < 730) return `${Math.floor(days / 30)} months`;
  return `${Math.floor(days / 365.25)} years`;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export default function BabyVaccinationRecord() {
  const { patientId } = useParams<{ patientId: string }>();
  // Opened from today's immunisation queue: the doses are given (and billed) on that visit.
  const encounterId = new URLSearchParams(useLocation().search).get("encounter") || undefined;
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [doseOpen, setDoseOpen] = useState(false);
  const [doseRows, setDoseRows] = useState<DoseRow[]>([]);
  const [needed, setNeeded] = useState<NeededItem[] | null>(null);

  const { data: babyData, isLoading: babyLoading } = useQuery({
    queryKey: ["baby-detail", patientId],
    queryFn: () => api.hospital.mch.getBaby(patientId!),
    enabled: !!patientId,
  });
  const baby = babyData?.baby;

  const { data: scheduleData, isLoading: scheduleLoading } = useQuery({
    queryKey: ["baby-schedule", patientId],
    queryFn: () => api.hospital.mch.listVaccineSchedule({ patient_id: patientId! }),
    enabled: !!patientId,
  });
  const schedule: any[] = scheduleData?.schedule ?? [];

  const { data: historyData } = useQuery({
    queryKey: ["baby-immunisation-history", patientId],
    queryFn: () => api.hospital.mch.getImmunisationHistory(patientId!),
    enabled: !!patientId,
  });
  const history: any[] = historyData?.immunisations ?? [];
  const scheduleVaccineNames = useMemo(
    () => new Set(schedule.map(s => (s.vaccine_name || "").trim().toLowerCase())),
    [schedule],
  );

  const billingQ = useQuery({ queryKey: ["vaccine-billing"], queryFn: () => api.hospital.mch.vaccineBilling(), staleTime: 600_000 });
  const vaccineServices = billingQ.data?.services ?? [];
  const mappedService = (name: string) => {
    const m = billingQ.data?.map ?? {};
    const k = Object.keys(m).find((x) => x.toLowerCase() === name.trim().toLowerCase());
    return k && m[k] ? String(m[k]) : "";
  };
  const usualText = (name: string) => {
    const s = vaccineServices.find((x) => String(x.id) === mappedService(name));
    return s ? `${s.name}${Number(s.base_price) ? ` · ₦${Number(s.base_price).toLocaleString()}` : " · no price set"} (usual)` : "Usual price for this vaccine";
  };
  /** Vaccines given together that the hospital charges as one item: said before saving, so the price is no surprise. */
  const chargedAsOne = (rows: DoseRow[]) => {
    const days = baby?.date_of_birth ? Math.floor((Date.now() - new Date(baby.date_of_birth).getTime()) / 86400000) : -1;
    const names = rows.filter((r) => r.checked && r.how !== "elsewhere" && !r.service_id).map((r) => r.vaccine_name.trim().toLowerCase());
    return ((billingQ.data as any)?.sets ?? []).filter((s: any) => days >= s.from_days && days <= s.to_days && s.covers.every((c: string) => names.includes(c.toLowerCase())));
  };

  const doseMut = useMutation({
    mutationFn: (rows: DoseRow[]) => api.hospital.mch.logImmunisation(
      patientId!,
      rows
        .filter(r => r.checked && r.vaccine_name.trim())
        .map(({ checked, isOther, how, ...rest }) => ({
          vaccine_name: rest.vaccine_name,
          date_given: rest.date_given || todayIso(),
          dose_number: rest.dose_number ? Number(rest.dose_number) : undefined,
          batch_number: rest.batch_number || undefined,
          site: rest.site || undefined,
          next_due_date: rest.next_due_date || undefined,
          reaction: rest.reaction || undefined,
          encounter_id: encounterId ? Number(encounterId) : undefined,
          service_id: how === "elsewhere" ? 0 : rest.service_id ? Number(rest.service_id) : undefined,
          given_earlier: how === "elsewhere" || undefined,
          given_here_before: how === "here" || undefined,
        })),
    ),
    onSuccess: (res: any) => {
      const b = res?.bill;
      toast({
        title: `${res?.count ?? "Immunisation"} dose(s) recorded`,
        description: b?.bill ? `Bill ${b.bill.bill_number}: ₦${Number(b.bill.patient_balance ?? 0).toLocaleString()} to pay at the cashier`
          : b?.error ? b.error : undefined,
      });
      if (b?.unpriced?.length) toast({ title: "Waits at the cashier for a price", description: b.unpriced.join(", ") });
      if (res?.stock_needed?.length) setNeeded(res.stock_needed);
      for (const k of ["hospital-bills", "hospital-unbilled-encounters"]) qc.invalidateQueries({ queryKey: [k] });
      qc.invalidateQueries({ queryKey: ["immunisation-queue"] });
      setDoseOpen(false);
      qc.invalidateQueries({ queryKey: ["baby-schedule", patientId] });
      qc.invalidateQueries({ queryKey: ["baby-immunisation-history", patientId] });
      qc.invalidateQueries({ queryKey: ["immunisation-babies"] });
    },
    onError: async (e: any) => {
      qc.invalidateQueries({ queryKey: ["immunisation-queue"] });
      if (await showPaymentNeeded(e)) return;   // the form stays open: record it once the patient has paid
      toast({ title: "Failed to log immunisation", description: e?.message, variant: "destructive" });
    },
  });

  const chargeMut = useMutation({
    mutationFn: ({ id, charge }: { id: number; charge: boolean }) => api.hospital.mch.chargeDose(id, charge),
    onSuccess: (r: any, v) => {
      const bill = r?.bill?.bill;
      toast({ title: !v.charge ? "Marked as free" : r?.paid ? "Already paid: the payment was found" : bill ? `Sent to the cashier: ${bill.bill_number}` : "Sent to the cashier",
        description: bill ? `₦${Number(bill.patient_balance ?? 0).toLocaleString()} to pay` : r?.bill?.unpriced?.length ? "It has no price yet: the cashier sets it." : undefined });
      for (const k of ["baby-immunisation-history", "hospital-bills", "hospital-unbilled-encounters", "immunisation-queue"]) qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });

  /** One vaccine from the chart: given now (paid first), or on an earlier day, with the date it was given. */
  const openOne = (s: any, earlier: boolean) => {
    setDoseRows([{
      checked: true, service_id: "", vaccine_name: s.vaccine_name,
      dose_number: "", date_given: earlier ? "" : todayIso(), batch_number: "", site: "", next_due_date: "",
      reaction: "", how: earlier ? "here" : "now",
    }]);
    setDoseOpen(true);
  };

  const openDoseDialog = () => {
    // Ticked: only what is due now (overdue, or due within 14 days). A child with a long backlog must not be
    // recorded - and billed - for every missed dose at once; the nurse ticks what is actually given.
    const soon = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
    const due = schedule.filter(s => s.status === "overdue" || s.status === "upcoming");
    setDoseRows(due.map(s => ({
      checked: s.status === "overdue" ? (s.days_overdue ?? 0) <= 90 : !!s.due_date && s.due_date <= soon,
      service_id: "",
      vaccine_name: s.vaccine_name,
      dose_number: "",
      date_given: todayIso(),
      batch_number: "",
      site: "",
      next_due_date: "",
      reaction: "",
      how: "now" as How,
    })));
    setDoseOpen(true);
  };

  if (babyLoading) {
    return (
      <div className="p-6 flex items-center justify-center text-muted-foreground">
        <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading vaccination record…
      </div>
    );
  }

  if (!baby) {
    return (
      <div className="p-6 text-center text-muted-foreground">
        Patient not found.
        <div className="mt-3">
          <BackButton fallback="/hospital/immunisation" variant="outline">Back to Immunisation</BackButton>
        </div>
      </div>
    );
  }

  const na = baby.newborn_assessment;

  return (
    <motion.div className="p-6 space-y-6" {...motionTransitions.fadeInUp}>
      <AlertBanner />

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <BackButton fallback="/hospital/immunisation" iconOnly />
          <div className="p-2 bg-sky-500/20 rounded-lg">
            <Syringe className="w-6 h-6 text-sky-400" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-foreground">Vaccination Record</h1>
            <p className="text-sm text-muted-foreground">{baby.first_name} {baby.middle_name} {baby.last_name} · MRN <Mrn v={baby.mrn} /></p>
          </div>
        </div>
        <Button size="sm" className="bg-blue-700 hover:bg-blue-800" onClick={openDoseDialog} disabled={scheduleLoading}>
          <Syringe className="w-4 h-4 mr-1" /> Record Dose(s)
        </Button>
      </div>

      {/* Bio header */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm flex items-center gap-2">
            <BabyIcon className="w-4 h-4 text-sky-400" /> Child Information
            <Button variant="link" size="sm" className="h-auto p-0 ml-auto text-xs"
              onClick={() => navigate(`/hospital/patients/${baby.mrn}`)}>
              Edit demographic info <ExternalLink className="w-3 h-3 ml-1" />
            </Button>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            {[
              { label: "Date of Birth", value: baby.date_of_birth },
              { label: "Age", value: ageFromDob(baby.date_of_birth) },
              { label: "Gender", value: baby.gender },
              { label: "Place of Birth", value: baby.place_of_birth },
              { label: "Birth Weight", value: na?.birth_weight_kg ? `${na.birth_weight_kg} kg` : null },
              { label: "Birth Length", value: na?.length_cm ? `${na.length_cm} cm` : null },
              { label: "Head Circumference", value: na?.head_circumference_cm ? `${na.head_circumference_cm} cm` : null },
              { label: "Father's Name", value: baby.father_name },
              { label: "Address", value: baby.address },
              { label: "Phone", value: baby.phone },
            ].map(f => (
              <div key={f.label}>
                <p className="text-xs text-muted-foreground uppercase tracking-wide">{f.label}</p>
                <p className="text-foreground">{f.value || "—"}</p>
              </div>
            ))}
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Mother</p>
              {baby.mother ? (
                <button className="text-blue-600 hover:underline"
                  onClick={() => navigate(`/hospital/patients/${baby.mother.mrn}`)}>
                  {baby.mother.first_name} {baby.mother.middle_name} {baby.mother.last_name}
                </button>
              ) : <p className="text-foreground">—</p>}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Vaccination Schedule: by age, coloured by status; click a vaccine to give it or record it as given earlier */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
            Vaccination Schedule
            {!scheduleLoading && (
              <span className="ml-auto flex flex-wrap gap-1.5 text-xs font-normal">
                {(["given", "overdue", "upcoming"] as const).map((k) => (
                  <span key={k} className={cn("rounded-full border px-2 py-0.5", SCHEDULE_STATUS_BADGE[k])}>
                    {schedule.filter((x) => x.status === k).length} {SCHEDULE_STATUS_LABEL[k].toLowerCase()}
                  </span>
                ))}
              </span>
            )}
          </CardTitle>
          <p className="text-xs text-muted-foreground">Click a vaccine: <b>Give now</b> once it is paid at the cashier;
            <b> Given earlier</b> for a dose the child already had, here or elsewhere. Roy looks for the payment of a dose given here.
            <span className="ml-1 inline-flex gap-2"><span className="text-red-700">■ overdue</span><span className="text-amber-600">■ upcoming</span><span className="text-green-700">■ given</span></span></p>
        </CardHeader>
        <CardContent>
          {scheduleLoading ? (
            <div className="flex items-center justify-center py-6 text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin mr-2" /> Loading schedule…
            </div>
          ) : (
            <div className="space-y-3">
              {Array.from(new Set(schedule.map((s) => s.age_milestone))).map((age) => {
                const rows = schedule.filter((s) => s.age_milestone === age);
                const allGiven = rows.every((r) => r.status === "given");
                return (
                  <div key={age} className="grid gap-2 sm:grid-cols-[110px_1fr]">
                    <div className={cn("flex items-center gap-2 text-sm font-semibold", allGiven ? "text-green-700 dark:text-green-400" : "")}>
                      <span className={cn("h-2.5 w-2.5 rounded-full", allGiven ? "bg-green-600" : rows.some((r) => r.status === "overdue") ? "bg-red-600" : "bg-orange-400")} />
                      {age}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {rows.map((s, i) => (
                        <div key={`${s.id}-${i}`} className={cn("group min-w-[180px] flex-1 rounded-md border-l-4 border px-3 py-2 sm:max-w-[260px]",
                          s.status === "given" ? "border-green-300 border-l-green-600 bg-green-50 dark:bg-green-950/30"
                            : s.status === "overdue" ? "border-red-300 border-l-red-600 bg-red-50 dark:bg-red-950/30"
                            : "border-amber-200 border-l-amber-400 bg-amber-50/60 dark:bg-amber-950/20")}>
                          <button type="button" className="w-full text-left" disabled={s.status === "given"}
                                  onClick={() => openOne(s, false)} title={s.status === "given" ? undefined : "Give this vaccine now"}>
                            <p className="text-sm font-medium">{s.vaccine_name}</p>
                            <p className={cn("text-xs font-medium", s.status === "given" ? "text-green-700 dark:text-green-400"
                              : s.status === "overdue" ? "text-red-700 dark:text-red-400" : "text-amber-700 dark:text-amber-400")}>
                              {s.status === "given" ? `✓ Given ${s.date_given ?? ""}` : `${SCHEDULE_STATUS_LABEL[s.status] ?? s.status}${s.due_date ? ` · due ${s.due_date}` : ""}`}
                            </p>
                            {s.notes && <p className="text-[11px] text-muted-foreground">{s.notes}</p>}
                          </button>
                          {s.status !== "given" && (
                            <div className="mt-1.5 flex gap-1.5">
                              <Button size="sm" className="h-6 px-2 text-xs" onClick={() => openOne(s, false)}>Give now</Button>
                              {/* only a missed dose can have been given already (walkthrough, 9 Dec 2026) */}
                              {s.status === "overdue" && (
                                <Button size="sm" variant="outline" className="h-6 border-red-300 bg-white px-2 text-xs dark:bg-transparent" onClick={() => openOne(s, true)}>Given earlier</Button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dose Log */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Dose Log</CardTitle>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">No doses recorded yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date Given</TableHead>
                  <TableHead>Vaccine</TableHead>
                  <TableHead>Dose</TableHead>
                  <TableHead>Batch No.</TableHead>
                  <TableHead>Administered By</TableHead>
                  <TableHead>Next Visit</TableHead>
                  <TableHead>Payment</TableHead>
                  <TableHead>Notes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((h: any) => {
                  const isOther = !scheduleVaccineNames.has((h.vaccine_name || "").trim().toLowerCase());
                  return (
                    <TableRow key={h.id}>
                      <TableCell className="text-sm">{h.date_given || "—"}</TableCell>
                      <TableCell className="text-sm">
                        {h.vaccine_name}
                        {isOther && <Badge variant="outline" className="ml-2 text-xs">Other</Badge>}
                      </TableCell>
                      <TableCell className="text-sm">{h.dose_number || "—"}</TableCell>
                      <TableCell className="text-sm">{h.batch_number || "—"}</TableCell>
                      <TableCell className="text-sm">{h.administered_by || "—"}</TableCell>
                      <TableCell className="text-sm">{h.next_due_date || "—"}</TableCell>
                      <TableCell className="text-sm">
                        {h.payment && <Badge variant="outline" className={cn("text-xs", PAY[h.payment.state])}>{h.payment.text}</Badge>}
                        {["not_billed", "unknown"].includes(h.payment?.state) && (
                          <div className="mt-1 flex gap-1">
                            <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={chargeMut.isPending} onClick={() => chargeMut.mutate({ id: h.id, charge: true })}>Send to cashier</Button>
                            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={chargeMut.isPending} onClick={() => chargeMut.mutate({ id: h.id, charge: false })}>No charge</Button>
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{h.reaction || h.notes || "—"}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {needed && <StockPrompt items={needed} onClose={() => setNeeded(null)} />}

      {/* Record Dose(s) Dialog */}
      <Dialog open={doseOpen} onOpenChange={setDoseOpen}>
        <DialogContent className="bg-card border-border text-foreground max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Syringe className="w-5 h-5 text-blue-400" />
              Record Dose(s) — {baby.first_name} {baby.middle_name} {baby.last_name}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs">
              Vaccines currently due or overdue are pre-checked — uncheck anything not actually given today, or add another vaccine below.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 mt-2">
            {doseRows.length === 0 && (
              <p className="text-sm text-muted-foreground">Nothing currently due — use "Add Other Vaccine" for a booster, travel, or catch-up dose.</p>
            )}
            {doseRows.map((row, i) => (
              <div key={i} className={cn("rounded border p-3 space-y-2 relative", row.checked ? "border-border" : "border-border/50 opacity-60")}>
                <Button size="icon" variant="ghost" className="absolute top-1 right-1 h-6 w-6"
                  onClick={() => setDoseRows(rows => rows.filter((_, j) => j !== i))}>
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
                <div className="flex items-start gap-3">
                  <Checkbox checked={row.checked} className="mt-2"
                    onCheckedChange={v => setDoseRows(rows => rows.map((r, j) => j === i ? { ...r, checked: Boolean(v) } : r))} />
                  <div className="grid grid-cols-2 gap-3 flex-1">
                    <div className="col-span-2 space-y-1">
                      <Label className="text-xs text-muted-foreground">Vaccine Name *</Label>
                      <Input value={row.vaccine_name} disabled={!row.isOther} list="vaccines-on-the-list" placeholder={row.isOther ? "Type or choose from the price list" : undefined}
                        onChange={e => { const v = e.target.value; const s = vaccineServices.find((x) => x.name.toLowerCase() === v.trim().toLowerCase());
                          setDoseRows(rows => rows.map((r, j) => j === i ? { ...r, vaccine_name: v, service_id: s ? String(s.id) : "" } : r)); }}
                        className="bg-background border-border text-foreground text-sm h-8" />
                    </div>
                    {[
                      { key: "dose_number",   label: "Dose No.",     type: "number" },
                      { key: "date_given",    label: "Date Given",   type: "date" },
                      { key: "batch_number",  label: "Batch No." },
                      { key: "site",          label: "Site (LTA/RTA/oral)" },
                      { key: "next_due_date", label: "Next Visit",   type: "date" },
                      { key: "reaction",      label: "Reaction" },
                    ].map(f => (
                      <div key={f.key} className="space-y-1">
                        <Label className="text-xs text-muted-foreground">{f.label}</Label>
                        <Input type={f.type || "text"} value={(row as any)[f.key] || ""}
                          onChange={e => setDoseRows(rows => rows.map((r, j) => j === i ? { ...r, [f.key]: e.target.value } : r))}
                          className="bg-background border-border text-foreground text-sm h-8" />
                      </div>
                    ))}
                    <div className="col-span-2 space-y-1">
                      <div className="inline-flex flex-wrap rounded-md border bg-muted p-0.5" role="group" aria-label="When it was given">
                        {HOW.map(([k, label]) => (
                          <button key={k} type="button" aria-pressed={row.how === k} className={cn("rounded px-3 py-1 text-xs font-medium", row.how === k ? "bg-primary text-primary-foreground shadow" : "hover:bg-primary/10")}
                            onClick={() => setDoseRows(rows => rows.map((r, j) => j === i ? { ...r, how: k, date_given: k === "now" ? todayIso() : r.how === "now" ? "" : r.date_given } : r))}>{label}</button>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground">{HOW.find(([k]) => k === row.how)![2]}</p>
                    </div>
                    {row.how !== "now" && !row.date_given && <p className="col-span-2 text-xs text-amber-700">Enter the date it was given.</p>}
                    {/* Item 3.1: what the dose is billed as on today's visit (pre-filled from the vaccine's usual item). */}
                    {row.how !== "elsewhere" && <div className="col-span-2 space-y-1">
                      <Label className="text-xs text-muted-foreground">Billed as</Label>
                      <select className="h-8 w-full rounded-md border bg-background px-2 text-sm"
                        value={row.service_id ?? ""}
                        onChange={e => setDoseRows(rows => rows.map((r, j) => j === i ? { ...r, service_id: e.target.value } : r))}>
                        <option value="">{mappedService(row.vaccine_name) ? usualText(row.vaccine_name) : "Choose the vaccine on the price list (Roy remembers it)"}</option>
                        <option value="0">Free, nothing to pay</option>
                        {vaccineServices.map((s) => (
                          <option key={s.id} value={String(s.id)}>{s.name}{Number(s.base_price) ? ` · ₦${Number(s.base_price).toLocaleString()}` : " · no price set"}</option>
                        ))}
                      </select>
                    </div>}
                  </div>
                </div>
              </div>
            ))}
            <datalist id="vaccines-on-the-list">{vaccineServices.map((s) => <option key={s.id} value={s.name} />)}</datalist>
            <Button size="sm" variant="outline" className="border-border gap-1"
              onClick={() => setDoseRows(rows => [...rows, { ...emptyOtherRow, date_given: todayIso() }])}>
              <Plus className="w-3.5 h-3.5" /> Add Other Vaccine
            </Button>
          </div>
          {chargedAsOne(doseRows).map((s: any) => (
            <p key={s.id} className="mt-3 rounded-md bg-primary/5 px-3 py-2 text-xs">{s.covers.join(", ")} are charged together as <b>{s.name} · ₦{Number(s.base_price).toLocaleString()}</b>, not one by one.</p>
          ))}
          <DialogFooter className="mt-4">
            <Button variant="outline" className="border-border" onClick={() => setDoseOpen(false)}>Cancel</Button>
            <Button className="bg-blue-700 hover:bg-blue-800"
              disabled={doseMut.isPending || !doseRows.some(r => r.checked && r.vaccine_name.trim()) || doseRows.some(r => r.checked && r.how !== "now" && !r.date_given)}
              onClick={() => doseMut.mutate(doseRows)}>
              {doseMut.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
              Save {doseRows.filter(r => r.checked && r.vaccine_name.trim()).length || ""} Dose(s)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </motion.div>
  );
}

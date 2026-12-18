/** Today's antenatal visit, or a correction to an earlier one. The nurse's weight and blood pressure of today are already in it. */
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { showPaymentNeeded } from "@/lib/pay-first";
import { addDays, BoolCheck, DateBox, emptyVisit, fmtDay, gestation, highBp, stripEmptyStrings, todayIso } from "@/components/mch/mch-shared";

const NUMBERS = ["gestational_age_weeks", "weight_kg", "bp_systolic", "bp_diastolic", "fundal_height_cm", "fetal_heart_rate", "haemoglobin"];
const DATES = ["visit_date", "next_visit_date"];

export function AncVisitDialog({ open, onClose, anc, visit, encounter, vitals, onSaved }: {
  open: boolean;
  onClose: () => void;
  anc: any;
  /** The visit to correct; leave out to record today's. */
  visit?: any;
  /** The hospital visit open now, if she is checked in. */
  encounter?: { id: number; status: string } | null;
  vitals?: any;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [f, setF] = useState<Record<string, any>>({ ...emptyVisit });
  const set = (k: string, v: any) => setF((p) => ({ ...p, [k]: v }));
  useEffect(() => {
    if (!open) return;
    const start: Record<string, any> = { ...emptyVisit };
    if (visit) {
      for (const [k, blank] of Object.entries(emptyVisit)) start[k] = typeof blank === "boolean" ? !!visit[k] : DATES.includes(k) ? String(visit[k] ?? "").slice(0, 10) : visit[k] ?? "";
    } else {
      Object.assign(start, { visit_date: todayIso(), weight_kg: vitals?.weight ?? "", bp_systolic: vitals?.bp_systolic ?? "", bp_diastolic: vitals?.bp_diastolic ?? "" });
    }
    setF(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, visit?.id, vitals?.recorded_at]);
  const weeks = f.visit_date ? gestation(anc, f.visit_date) : "";

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, any> = { ...f };
      delete body.clinician_id;
      if (!body.gestational_age_weeks && weeks) body.gestational_age_weeks = parseInt(weeks, 10);
      for (const k of NUMBERS) body[k] = body[k] === "" || body[k] == null ? "" : Number(body[k]);
      if (visit) return api.hospital.mch.updateVisit(visit.id, Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v === "" ? null : v])));
      const res = await api.hospital.mch.logVisit(anc.id, { ...stripEmptyStrings(body), encounter_id: encounter?.id });
      // no vitals taken yet: these are her vitals, and she is ready for the doctor
      if (encounter && ["patient_registered", "triaged"].includes(encounter.status) && (body.bp_systolic || body.weight_kg)) {
        try {
          await api.hospital.nursing.recordVitals({
            patient_id: Number(anc.patient_id), encounter_id: Number(encounter.id),
            bp_systolic: body.bp_systolic || undefined, bp_diastolic: body.bp_diastolic || undefined, weight: body.weight_kg || undefined,
          });
          await api.hospital.queue.nursingDone(String(encounter.id));
        } catch { /* the antenatal visit is saved; the vitals can still be taken on the queue */ }
      }
      return res;
    },
    onSuccess: () => { toast({ title: visit ? "Visit corrected" : "Antenatal visit recorded" }); onSaved(); onClose(); },
    onError: async (e: any) => {
      if (await showPaymentNeeded(e)) return;
      toast({ title: "Not saved", description: e?.message, variant: "destructive" });
    },
  });

  const num = (k: string, label: string, hint?: string) => (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground" htmlFor={`v-${k}`}>{label}</Label>
      <Input id={`v-${k}`} type="number" step="any" value={f[k] ?? ""} placeholder={hint} onChange={(e) => set(k, e.target.value)} className="h-8 text-sm" />
    </div>
  );
  const pick = (k: string, label: string, opts: string[]) => (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <Select value={f[k] || "none"} onValueChange={(v) => set(k, v === "none" ? "" : v)}>
        <SelectTrigger className="h-8 text-sm" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Not recorded</SelectItem>
          {opts.map((o) => <SelectItem key={o} value={o} className="capitalize">{o}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
  const area = (k: string, label: string, size = "min-h-[3rem]") => (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground" htmlFor={`v-${k}`}>{label}</Label>
      <Textarea id={`v-${k}`} value={f[k] ?? ""} onChange={(e) => set(k, e.target.value)} className={`${size} text-sm`} />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{visit ? `Correct the visit of ${fmtDay(visit.visit_date)}` : "Record today's antenatal visit"}</DialogTitle>
          <DialogDescription>{anc.patient_name}{weeks ? ` · ${weeks}` : ""}{anc.edd ? ` · due ${fmtDay(anc.edd)}` : ""}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground" htmlFor="v-date">Visit date</Label>
              <DateBox id="v-date" value={f.visit_date} onChange={(v) => set("visit_date", v)} />
            </div>
            {num("gestational_age_weeks", "Weeks", weeks ? String(parseInt(weeks, 10)) : undefined)}
            {num("weight_kg", "Weight (kg)")}
            {num("haemoglobin", "Haemoglobin (g/dL)")}
            {num("bp_systolic", "BP upper")}
            {num("bp_diastolic", "BP lower")}
            {num("fundal_height_cm", "Fundal height (cm)")}
            {num("fetal_heart_rate", "Baby's heart rate")}
            {pick("presentation", "Presentation", ["cephalic", "breech", "transverse"])}
            {pick("engagement", "Head", ["engaged", "not engaged"])}
            {pick("urine_glucose", "Sugar in urine", ["nil", "trace", "+", "++", "+++"])}
            {pick("malaria_rapid_test", "Malaria test", ["negative", "positive"])}
          </div>
          {highBp(f.bp_systolic, f.bp_diastolic) && (
            <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
              This blood pressure is high for a pregnancy. Check it again, test the urine for protein and tell the doctor.
            </p>
          )}
          <div className="flex flex-wrap gap-4">
            <BoolCheck label="Swelling (oedema)" checked={!!f.oedema} onChange={(v) => set("oedema", v)} />
            <BoolCheck label="Protein in urine" checked={!!f.proteinuria} onChange={(v) => set("proteinuria", v)} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {area("drugs_given", "Medicines given here")}
            {area("counselling_given", "Advice given")}
          </div>
          {area("notes", "Complaints, findings and plan", "min-h-[5rem]")}
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground" htmlFor="v-next">Next visit</Label>
            <div className="flex flex-wrap items-center gap-1.5">
              <DateBox id="v-next" value={f.next_visit_date} onChange={(v) => set("next_visit_date", v)} className="w-32" />
              {[1, 2, 4, 6].map((w) => (
                <Button key={w} type="button" size="sm" variant="outline" className="h-8 text-xs" onClick={() => set("next_visit_date", addDays(f.visit_date || todayIso(), w * 7))}>
                  {w} week{w > 1 ? "s" : ""}
                </Button>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={save.isPending || !f.visit_date} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{visit ? "Save changes" : "Save visit"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

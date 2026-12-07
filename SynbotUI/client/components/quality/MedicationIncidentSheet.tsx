/**
 * Report a medication incident from wherever it is found (Pharmacy QC, a recall), not only from Quality & Safety.
 * It goes into the same incident register (POST /quality/incidents, category medication_error) with the drug, batch,
 * dispensing and patient it is about, so Quality & Safety, Pharmacy QC and a recall all open the same record.
 * Pharmacy, quality and admin are notified; a quality defect can go straight on to a recall of the batch.
 */
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pill, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { InvoicePicker } from "@/components/recalls/RecallWorkspace";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Dict = Record<string, any>;

export const MED_ERROR_TYPES: Dict = {
  wrong_drug: "Wrong drug", wrong_dose: "Wrong dose or strength", wrong_patient: "Wrong patient", wrong_route: "Wrong route",
  wrong_time: "Wrong time / frequency", omission: "Dose missed", dispensing_error: "Dispensing error", adverse_reaction: "Adverse drug reaction",
  quality_defect: "Product quality defect", expired_drug: "Expired drug given", other: "Other",
};
export const MED_STAGES: Dict = {
  prescribing: "Prescribing", transcribing: "Transcribing", dispensing: "Dispensing", administration: "Giving the drug",
  monitoring: "Monitoring", storage: "Storage",
};
const SEVERITIES: Dict = { near_miss: "Near miss (did not reach the patient)", minor: "Minor", moderate: "Moderate", major: "Major", sentinel: "Sentinel (death or permanent harm)" };
const selectCls = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const today = () => new Date().toISOString().slice(0, 10);

export function MedicationIncidentSheet({ open, onOpenChange, prefill, onRecall }: {
  open: boolean; onOpenChange: (o: boolean) => void;
  prefill?: { batch_id?: number; recall_id?: number; drug_name?: string; label?: string };
  /** Called after a report about a product defect, to open a recall of the batch it names. */
  onRecall?: (incident: Dict) => void;
}) {
  const qc = useQueryClient();
  const [step, setStep] = useState<"which" | "form">("which");
  const [picked, setPicked] = useState<Dict | null>(null);
  const [f, setF] = useState<Dict>({});
  const [saved, setSaved] = useState<Dict | null>(null);
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));
  useEffect(() => {
    if (!open) return;
    setSaved(null);
    setPicked(prefill?.batch_id ? { label: prefill.label ?? prefill.drug_name, batch_id: prefill.batch_id, drug: prefill.drug_name } : null);
    setStep(prefill?.batch_id ? "form" : "which");
    setF({ severity: "minor", med_error_type: prefill?.recall_id ? "quality_defect" : "", med_stage: "", reached_patient: "", incident_date: today(), drug_name: prefill?.drug_name ?? "" });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- reset when the sheet opens, not on every new prefill object

  const m = useMutation({
    mutationFn: () => api.quality.reportIncident({
      category: "medication_error", severity: f.severity, description: f.description, incident_date: f.incident_date, ward: f.ward,
      immediate_action_taken: f.immediate_action_taken, contributing_factors: f.contributing_factors,
      med_error_type: f.med_error_type || undefined, med_stage: f.med_stage || undefined,
      reached_patient: f.reached_patient === "" ? undefined : f.reached_patient === "yes",
      dispensing_id: picked?.dispensing_id, batch_id: picked?.batch_id, patient_id: picked?.patient_id,
      drug_name: picked?.drug || f.drug_name || undefined, recall_id: prefill?.recall_id,
    }),
    onSuccess: (r: Dict) => {
      toast.success("Medication incident reported; pharmacy and quality have been told");
      qc.invalidateQueries({ queryKey: ["quality"] }); qc.invalidateQueries({ queryKey: ["recalls"] });
      setSaved(r.incident);
    },
    onError: (e: any) => toast.error(e?.message || "Could not report the incident"),
  });

  const canSave = (f.description ?? "").trim().length >= 5 && (picked || (f.drug_name ?? "").trim());
  return (
    <DetailSheet open={open} onOpenChange={onOpenChange} size="wide" icon={Pill} title="Report a medication incident"
      description="Recorded in the hospital's incident register with the drug, batch and patient, so Quality & Safety follows it up from the same record.">
      {saved ? (
        <div className="space-y-3">
          <p className="text-sm">Reported. Quality & Safety now has it to review and investigate.</p>
          {onRecall && (saved.batch_id || picked?.batch_id) && !prefill?.recall_id && (
            <div className="rounded-md border border-amber-300 bg-amber-50/60 p-3 text-sm dark:bg-amber-950/30">
              <p>If the product itself is at fault, recall the batch: it is frozen at once and every patient who received it is traced.</p>
              <Button size="sm" className="mt-2" onClick={() => onRecall({ ...saved, batch_id: saved.batch_id ?? picked?.batch_id, drug_name: saved.drug_name ?? picked?.drug })}><ShieldAlert className="mr-1 h-4 w-4" />Recall this batch</Button>
            </div>
          )}
          <div className="flex justify-end"><Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button></div>
        </div>
      ) : step === "which" ? (
        <div className="space-y-3">
          <p className="text-sm font-medium">Which dispensing was it?</p>
          <InvoicePicker pickLabel="This one" hint="Find the patient's bill or pharmacy sale and pick the drug. The patient, drug and batch are filled in from it."
            onPick={(inv, l) => { setPicked({ dispensing_id: l.dispensing_id, batch_id: l.batch_id, patient_id: inv.patient_id, drug: l.drug,
              label: `${l.drug} · batch ${l.batch_number ?? "—"}`, sub: `${inv.patient} (${inv.mrn ?? ""}) · ${inv.number}` }); setStep("form"); }} />
          <Button variant="link" className="px-0" onClick={() => { setPicked(null); setStep("form"); }}>It wasn't dispensed (found on the shelf, a near miss, or no record) →</Button>
        </div>
      ) : (
        <div className="space-y-3">
          {picked ? (
            <div className="flex items-start justify-between rounded-md border bg-muted/30 p-3">
              <div><p className="font-medium">{picked.label}</p>{picked.sub && <p className="text-xs text-muted-foreground">{picked.sub}</p>}</div>
              {!prefill?.batch_id && <Button size="sm" variant="ghost" onClick={() => setStep("which")}>Change</Button>}
            </div>
          ) : (
            <div className="space-y-1"><label className="text-sm font-medium">Drug</label><Input value={f.drug_name} onChange={(e) => set("drug_name", e.target.value)} placeholder="Drug name and strength" /></div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1"><label className="text-sm font-medium">What went wrong</label>
              <select className={selectCls} value={f.med_error_type} onChange={(e) => set("med_error_type", e.target.value)}><option value="">Choose…</option>{Object.entries(MED_ERROR_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div className="space-y-1"><label className="text-sm font-medium">At which step</label>
              <select className={selectCls} value={f.med_stage} onChange={(e) => set("med_stage", e.target.value)}><option value="">Choose…</option>{Object.entries(MED_STAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div className="space-y-1"><label className="text-sm font-medium">Reached the patient?</label>
              <select className={selectCls} value={f.reached_patient} onChange={(e) => set("reached_patient", e.target.value)}><option value="">Not known</option><option value="yes">Yes</option><option value="no">No</option></select></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1"><label className="text-sm font-medium">Harm</label>
              <select className={selectCls} value={f.severity} onChange={(e) => set("severity", e.target.value)}>{Object.entries(SEVERITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div className="space-y-1"><label className="text-sm font-medium">Date</label><Input type="date" value={f.incident_date} onChange={(e) => set("incident_date", e.target.value)} /></div>
            <div className="space-y-1"><label className="text-sm font-medium">Ward / unit</label><Input value={f.ward ?? ""} onChange={(e) => set("ward", e.target.value)} placeholder="e.g. Pharmacy, Female ward" /></div>
          </div>
          <div className="space-y-1"><label className="text-sm font-medium">What happened</label><Textarea rows={3} value={f.description ?? ""} onChange={(e) => set("description", e.target.value)} placeholder="Facts only: what was given or found, to whom, when, how it was noticed" /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><label className="text-sm font-medium">Done straight away</label><Textarea rows={2} value={f.immediate_action_taken ?? ""} onChange={(e) => set("immediate_action_taken", e.target.value)} placeholder="Doctor informed, patient observed, stock quarantined" /></div>
            <div className="space-y-1"><label className="text-sm font-medium">What contributed</label><Textarea rows={2} value={f.contributing_factors ?? ""} onChange={(e) => set("contributing_factors", e.target.value)} placeholder="Look-alike packs, workload, unclear prescription" /></div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button className={cn(f.severity === "sentinel" && "bg-red-600 hover:bg-red-700")} disabled={!canSave || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Reporting…" : "Report the incident"}</Button>
          </div>
        </div>
      )}
    </DetailSheet>
  );
}

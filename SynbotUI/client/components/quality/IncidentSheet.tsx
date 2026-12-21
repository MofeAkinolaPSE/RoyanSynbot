/**
 * One incident from the register, with what it is about: the patient, and for a medication incident the drug, batch,
 * dispensing and the recall it led to. Opened from Quality & Safety, Pharmacy QC, a recall and notifications
 * (/hospital/quality?incident=<id>).
 */
import { Mrn } from "@/components/shared/Mrn";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { RaiseCapaButton } from "@/pages/CAPA";
import { MED_ERROR_TYPES, MED_STAGES } from "@/components/quality/MedicationIncidentSheet";
import { api } from "@/lib/api-client";

type Dict = Record<string, any>;
const D = (v: any) => (v ? new Date(String(v).length <= 10 ? `${v}T00:00:00` : v).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");
const words = (v: any) => (v ? String(v).replace(/_/g, " ") : "—");

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <div className="text-sm">{children ?? "—"}</div>
    </div>
  );
}

export function IncidentSheet({ id, onClose, onRecall }: { id: string | null; onClose: () => void; onRecall?: (incident: Dict) => void }) {
  const q = useQuery({ queryKey: ["quality", "incident", id], queryFn: () => api.quality.getIncident(id!), enabled: !!id });
  const i: Dict = q.data?.incident ?? {};
  const med = i.category === "medication_error";
  return (
    <DetailSheet open={!!id} onOpenChange={(o) => !o && onClose()} size="wide" icon={AlertTriangle}
      title={i.category ? `${med ? "Medication incident" : words(i.category)}${i.drug_name ? `: ${i.drug_name}` : ""}` : "Incident"}
      description={i.id ? `${D(i.incident_date)}${i.incident_time ? ` at ${String(i.incident_time).slice(0, 5)}` : ""}${i.ward ? ` · ${i.ward}` : ""}` : undefined}>
      {q.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : q.isError ? <p className="text-sm text-red-600">{(q.error as any)?.message ?? "Could not load the incident"}</p> : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline" className="capitalize">{words(i.severity)}</Badge>
            <Badge variant="outline" className="capitalize">{words(i.status)}</Badge>
            {i.reached_patient === true && <Badge variant="outline" className="border-red-300 text-red-600">Reached the patient</Badge>}
            {i.reached_patient === false && <Badge variant="outline">Did not reach the patient</Badge>}
          </div>
          <Field label="What happened"><p className="whitespace-pre-line">{i.description}</p></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Done straight away">{i.immediate_action_taken}</Field>
            <Field label="What contributed">{i.contributing_factors}</Field>
            {i.witnesses && <Field label="Witnesses">{i.witnesses}</Field>}
            {i.equipment_involved && <Field label="Equipment">{i.equipment_involved}</Field>}
          </div>
          {i.patient_id && (
            <Field label="Patient">{i.mrn ? <Link className="text-primary hover:underline" to={`/hospital/patients/${encodeURIComponent(i.mrn)}`}>{i.patient_name || i.mrn}</Link> : i.patient_name}{i.mrn && <span className="ml-1 font-mono text-xs text-muted-foreground"><Mrn v={i.mrn} /></span>}</Field>
          )}
          {med && (
            <div className="rounded-md border p-3">
              <p className="mb-2 text-sm font-medium">The medication</p>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Drug">{i.drug_name}</Field>
                <Field label="Batch">{i.batch_number ? <span className="font-mono">{i.batch_number}</span> : null}{i.batch_expiry && <span className="ml-1 text-xs text-muted-foreground">exp. {D(i.batch_expiry)}</span>}</Field>
                <Field label="Dispensed">{i.dispensed_at ? `${D(i.dispensed_at)}${i.quantity_dispensed ? ` · ${Number(i.quantity_dispensed).toLocaleString()} units` : ""}` : null}</Field>
                <Field label="What went wrong">{MED_ERROR_TYPES[i.med_error_type] ?? words(i.med_error_type)}</Field>
                <Field label="At which step">{MED_STAGES[i.med_stage] ?? words(i.med_stage)}</Field>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3 text-sm">
                <ShieldAlert className="h-4 w-4 text-amber-600" />
                {i.recall_id ? (
                  <>Recall <Link className="font-mono text-primary hover:underline" to={`/quality-control?tab=recalls&recall=${i.recall_id}`}>{i.recall_number ?? `#${i.recall_id}`}</Link>{i.recall_status && <span className="text-xs text-muted-foreground">({String(i.recall_status).toLowerCase()})</span>}</>
                ) : i.batch_id && onRecall ? (
                  <><span className="text-muted-foreground">If the product itself is at fault:</span><Button size="sm" variant="outline" onClick={() => onRecall(i)}>Recall this batch</Button></>
                ) : <span className="text-muted-foreground">No recall.</span>}
              </div>
            </div>
          )}
          {(i.root_cause || i.corrective_actions || i.preventive_actions || i.outcome) && (
            <div className="rounded-md border p-3">
              <p className="mb-2 text-sm font-medium">Investigation</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Root cause">{i.root_cause}</Field>
                <Field label="Outcome">{i.outcome}</Field>
                <Field label="Corrective actions">{i.corrective_actions}</Field>
                <Field label="Preventive actions">{i.preventive_actions}</Field>
              </div>
            </div>
          )}
          <RaiseCapaButton kind="incident" id={i.id} />
          <p className="text-xs text-muted-foreground">Reported {D(i.created_at)}. <Link className="text-primary hover:underline" to={`/reports/new?type=incident&kind=incident&id=${i.id}`}>Write the incident report</Link></p>
        </div>
      )}
    </DetailSheet>
  );
}

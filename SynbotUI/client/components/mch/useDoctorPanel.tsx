/** The doctor's panel (notes, tests, scans, prescribing, referral) opened from the antenatal clinic, on the visit she is checked in for. */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { showPaymentNeeded } from "@/lib/pay-first";

const NOT_WITH_DOCTOR = ["patient_registered", "triaged", "nurse_assessment", "called", "awaiting_results"];      // an ended visit opens as it is; Resume is in the panel

export interface DoctorVisit {
  id: number;
  status: string;
  patient_id: number;
  mrn: string;
  patient_name?: string;
  queue_number?: string;
  doctor_id?: string | null;
}

export function useDoctorPanel() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [shown, setShown] = useState<{ visit: DoctorVisit; tab: string } | null>(null);
  const refresh = () => {
    for (const k of ["antenatal-queue", "anc-chart", "clinic-queue", "specialist-clinics", "clinical-queue"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const openDoctor = async (visit: DoctorVisit, tab = "notes") => {
    if (NOT_WITH_DOCTOR.includes(visit.status)) {
      try {
        await api.hospital.queue.consult(String(visit.id), { doctor_id: visit.doctor_id || undefined });
        refresh();
      } catch (e: any) {
        if (await showPaymentNeeded(e)) return;
        toast({ title: "Could not start the consultation", description: e?.message, variant: "destructive" });
        return;
      }
    }
    setShown({ visit, tab });
  };
  const panel = shown && <OpdEncounterPanel encounter={shown.visit} initialTab={shown.tab} onClose={() => { setShown(null); refresh(); }} />;
  return { openDoctor, panel };
}

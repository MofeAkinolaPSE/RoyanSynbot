import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ClipboardCheck, Pill } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmGivenDialog } from "@/components/pharmacy/WardDrugs";
import { useEmergencies } from "@/components/emergency/EmergencyAlert";
import { PrescribedDrug } from "@/components/pharmacy/PrescribedDrug";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";

/** The drugs of this stay (pharmacy meeting, Dec 2026). A ward drug is "open": the nurse collects it from the pharmacy
 *  shift by shift, each issue billed to the visit, until a doctor, the medical director or any nurse stops it here - the
 *  pharmacy cannot stop it. They can also change the dose or the drug (user, 14 Dec 2026). Before the patient goes home the nurse
 *  confirms how much of what was issued they received (client, 17 Dec 2026). */
export function RunningDrugs({ encounterId, patient }: { encounterId: number | string; patient?: string }) {
  const [confirm, setConfirm] = useState(false);
  const { roles } = useAuth();
  const direct = !!useEmergencies().data?.can_direct;
  const canDirect = direct || roles.includes("nurse") || roles.includes("admin");   // any nurse, not only the one who admitted the patient
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["stay-drugs", String(encounterId)],
    queryFn: () => api.hospital.pharmacy.listRx({ encounter_id: encounterId }),
    staleTime: 30_000,
  });
  const rxs: any[] = (data?.prescriptions ?? []).filter((r: any) => !["cancelled", "returned"].includes(r.status));
  if (!rxs.length) return null;
  const done = () => { for (const k of ["stay-drugs", "pharmacy-prescriptions"]) void qc.invalidateQueries({ queryKey: [k] }); };
  return (
    <div className="mt-3 space-y-1.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Pill className="h-3.5 w-3.5" /> Drugs on this stay
        {rxs.some((r) => r.is_open && Number(r.given) > 0) && (
          <Button size="sm" variant="outline" className="ml-auto h-7 gap-1 px-2 text-xs text-foreground" data-tour-id="ward-confirm-given" onClick={() => setConfirm(true)}>
            <ClipboardCheck className="h-3.5 w-3.5" /> Confirm what was given
          </Button>
        )}
      </div>
      <ul className="divide-y rounded-md border">
        {rxs.map((r) => <li key={r.id} className="px-3 py-1.5"><PrescribedDrug rx={r} canDirect={canDirect} onDone={done} /></li>)}
      </ul>
      {confirm && <ConfirmGivenDialog encounterId={encounterId} patient={patient} mode="nurse" onClose={() => setConfirm(false)} />}
    </div>
  );
}

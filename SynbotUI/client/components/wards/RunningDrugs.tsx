import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pill } from "lucide-react";
import { useEmergencies } from "@/components/emergency/EmergencyAlert";
import { PrescribedDrug } from "@/components/pharmacy/PrescribedDrug";
import { api } from "@/lib/api-client";

/** The drugs of this stay (pharmacy meeting, Dec 2026). A ward drug is "open": the nurse collects it from the pharmacy
 *  shift by shift, each issue billed to the visit, until a doctor or the medical director stops it here - the pharmacy
 *  cannot stop it. They can also change the dose or the drug (user, 14 Dec 2026). */
export function RunningDrugs({ encounterId }: { encounterId: number | string }) {
  const canDirect = !!useEmergencies().data?.can_direct;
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
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Pill className="h-3.5 w-3.5" /> Drugs on this stay
      </p>
      <ul className="divide-y rounded-md border">
        {rxs.map((r) => <li key={r.id} className="px-3 py-1.5"><PrescribedDrug rx={r} canDirect={canDirect} onDone={done} /></li>)}
      </ul>
    </div>
  );
}

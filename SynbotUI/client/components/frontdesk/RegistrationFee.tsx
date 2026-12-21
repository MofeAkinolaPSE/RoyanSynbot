/**
 * The registration fee left off at check-in (front desk, 21 Dec 2026): somebody registered before the computers, or checked
 * in again. One tick, for any payer; the visit's other charges stay, and who left it off is kept in the audit log.
 */
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";

export function NoRegistrationTick({ amount, checked, onChange }: { amount: number; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm" data-tour-id="no-registration-fee">
      <input type="checkbox" className="h-4 w-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>Do not charge the registration fee <span className="text-muted-foreground">(₦{amount.toLocaleString()})</span></span>
    </label>
  );
}

/** The same tick where the fee is not otherwise shown (Open Encounter on the queue and on the patient's page): only when it would be charged. */
export function RegistrationFee({ patientId, checked, onChange }: { patientId?: number | string; checked: boolean; onChange: (v: boolean) => void }) {
  const { data } = useQuery({
    queryKey: ["registration-fee", patientId], enabled: !!patientId, staleTime: 0,
    queryFn: () => api.hospital.billing.consultationQuote({ patient_id: patientId! }),
  });
  const line = (data?.lines ?? []).find((l: any) => l.source === "registration");
  return line ? <NoRegistrationTick amount={Number(line.amount)} checked={checked} onChange={onChange} /> : null;
}

/**
 * The registration fee left off at check-in (front desk, 21 Dec 2026): somebody registered before the computers, or checked
 * in again. One tick, for any payer; the visit's other charges stay, and who left it off is kept in the audit log.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { askConfirm } from "@/lib/ask";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/** The registration line on a bill's items, if there is one. */
export function registrationLine(items?: any[] | null): any | undefined {
  return (items ?? []).find((i: any) => i?.source === "registration");
}

export const lineAmount = (l: any) => Number(l?.gross_amount ?? Number(l?.quantity ?? 1) * Number(l?.unit_price ?? 0));

/**
 * Take the registration fee off a bill not yet paid: any patient, any visit, whenever the hospital decides (client,
 * 22 Dec 2026: "any scenario, whenever you want to"). The rest of the bill stays; it is not charged on a later visit.
 */
export function TakeOffRegistration({ billId, amount, onDone, className }: {
  billId: number | string; amount?: number; onDone?: (bill: any | null) => void; className?: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const m = useMutation({
    mutationFn: () => api.hospital.billing.takeOffRegistration(billId),
    onSuccess: (r) => {
      for (const k of ["hospital-bills", "hospital-billing-stats", "billing-panel-detail", "fd-hospital-status", "clinical-queue"]) void qc.invalidateQueries({ queryKey: [k] });
      toast({ title: "Registration fee taken off", description: r.bill ? `The bill is now ${r.bill.bill_number}: ₦${Number(r.bill.patient_balance ?? 0).toLocaleString()} to pay.` : "It was the only charge, so the bill is void. Nothing to pay." });
      onDone?.(r.bill ?? null);
    },
    onError: (e: any) => toast({ title: "Could not take off the registration fee", description: e.message, variant: "destructive" }),
  });
  const go = async () => {
    if (await askConfirm(`Take the registration fee${amount ? ` (₦${amount.toLocaleString()})` : ""} off this bill? The rest of the bill stays, and your name is kept in the audit log.`)) m.mutate();
  };
  return (
    <Button size="sm" variant="outline" className={cn("h-7 gap-1 text-xs", className)} disabled={m.isPending} onClick={() => void go()} data-tour-id="take-off-registration">
      {m.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <XCircle className="h-3 w-3" />} Take off registration fee
    </Button>
  );
}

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

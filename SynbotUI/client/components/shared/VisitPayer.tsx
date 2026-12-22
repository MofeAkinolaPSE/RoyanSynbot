/**
 * An HMO patient pays for this visit themselves, or back to the HMO (client, 22 Dec 2026: the HMO does not cover it, or
 * the patient would rather pay; the desk was registering the patient a second time as private). Only this visit
 * changes: the patient keeps their HMO on file, no new registration and no registration fee. Bills not paid yet are
 * raised again for the new payer; a bill with money on it stays as it is.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { askText } from "@/lib/ask";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export type VisitPayerResult = { payer: "private" | "hmo"; bills: { old: string; old_id: number; bill: any }[]; kept: string[] };

/** Which way the visit can go: to private when the HMO or a staff scheme pays, back to the HMO when they have one on file. */
export function payerSwitchTo(payerType?: string | null, hasHmo?: boolean): "private" | "hmo" | null {
  if (payerType === "hmo" || payerType === "staff") return "private";
  if ((payerType ?? "private") === "private" && hasHmo) return "hmo";
  return null;
}

export function VisitPayerSwitch({ encounterId, payerType, hasHmo, onDone, className }: {
  encounterId: number | string; payerType?: string | null; hasHmo?: boolean; onDone?: (r: VisitPayerResult) => void; className?: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const to = payerSwitchTo(payerType, hasHmo);
  const m = useMutation({
    mutationFn: (reason: string) => api.hospital.queue.changeVisitPayer(encounterId, to!, reason || undefined),
    onSuccess: (r) => {
      const owed = r.bills.reduce((s, b) => s + Number(b.bill?.patient_balance ?? 0), 0);
      toast({
        title: r.payer === "private" ? "The patient pays for this visit" : "The HMO pays for this visit",
        description: [
          r.bills.length ? `Bill ${r.bills.map((b) => b.bill?.bill_number ?? b.old).join(", ")} raised again${r.payer === "private" ? `: ₦${owed.toLocaleString()} to pay` : ""}.` : "Nothing was billed yet; what is billed from now follows.",
          r.kept.length ? `Bill ${r.kept.join(", ")} has money on it and stays as it is; the cashier voids the receipt first to change it.` : "",
        ].filter(Boolean).join(" "),
      });
      void qc.invalidateQueries();
      onDone?.(r);
    },
    onError: (e: any) => toast({ title: "Who pays was not changed", description: e.message, variant: "destructive" }),
  });
  if (!to) return null;
  const go = async () => {
    const reason = await askText(to === "private"
      ? "The patient pays for this visit themselves. Their HMO stays on file and nothing is registered again. Bills not paid yet are raised again at the patient's price. Why? (for example: the HMO does not cover it)"
      : "Bill this visit to the patient's HMO. Bills not paid yet are raised again with the HMO's cover. Why?", "");
    if (reason !== null) m.mutate(reason.trim());
  };
  return (
    <Button size="sm" variant="outline" className={cn("h-7 gap-1 bg-card text-xs", className)} disabled={m.isPending} onClick={() => void go()}
      data-tour-id="visit-pay-privately">
      {m.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wallet className="h-3 w-3" />}
      {to === "private" ? "Pay privately for this visit" : "Bill the HMO for this visit"}
    </Button>
  );
}

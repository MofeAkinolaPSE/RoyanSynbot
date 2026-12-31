/**
 * The patient's other bills from this ward stay (client, 31 Dec 2026). A ward patient had a bill per meal and per drug,
 * each on another visit, beside the stay bill. On the stay bill's Detail tab they are listed here, and one press brings
 * them onto the stay: each is voided and its items are billed again on one bill for the whole stay. Before or after
 * the discharge. A bill with money, a discount or a claim on it stays where it is.
 */
import { useMutation } from "@tanstack/react-query";
import { Layers, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { naira } from "@/components/billing/billing-shared";

export function StayOtherBills({ bill, onDone }: { bill: any; onDone: (billId: string) => void }) {
  const { toast } = useToast();
  const others: any[] = bill?.stay_others ?? [];
  const onInvoice: any[] = bill?.stay_on_invoice ?? [];
  const movable = others.filter((o) => o.can_move);
  const go = useMutation({
    mutationFn: () => api.hospital.billing.gatherStay(bill.encounter_id),
    onSuccess: (r: any) => {
      toast({ title: `${r.voided?.length ?? 0} bill${r.voided?.length === 1 ? "" : "s"} brought onto the stay`,
        description: r.bill ? `One bill for the stay: ${r.bill.bill_number}, ${naira(r.bill.patient_due ?? r.bill.patient_balance)}.` : undefined });
      onDone(String(r.bill?.id ?? bill.id));
    },
    onError: (e: any) => toast({ title: "Could not bring the bills onto the stay", description: e?.message, variant: "destructive" }),
  });
  if (!others.length && !onInvoice.length) return null;
  const total = movable.reduce((t, o) => t + Number(o.amount || 0), 0);
  const paidNote = onInvoice.length > 0 && (
    <p className="text-xs text-muted-foreground">
      <b>On the stay invoice too</b> ({onInvoice.length}): {onInvoice.map((b) => `${b.bill_number}${b.status === "paid" ? " (paid)" : ""}`).join(", ")}.
      Press <b>Invoice</b>: every charge of the stay, every payment (the patient card too) and the one balance.
    </p>
  );
  if (!others.length) return <div className="rounded-md border bg-muted/30 px-3 py-2" data-tour-id="bill-stay-on-invoice">{paidNote}</div>;
  return (
    <div className="space-y-2 rounded-md border-2 border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm" data-tour-id="bill-stay-others">
      <p className="font-semibold">This patient has {others.length} other bill{others.length === 1 ? "" : "s"} from this stay</p>
      <p className="text-xs text-muted-foreground">
        They were raised on another visit of the patient's while they were on the ward. Bring them onto this bill: each is voided and its items go on one bill for the whole stay.
      </p>
      <ul className="space-y-0.5 text-xs">
        {others.map((o) => (
          <li key={o.id} className="flex justify-between gap-3">
            <span className="min-w-0 truncate"><b>{o.bill_number}</b> · {o.what || "—"}</span>
            <span className="shrink-0 tabular-nums">{naira(o.amount)}{!o.can_move && <span className="ml-1 text-muted-foreground">(stays: paid in part, discounted or claimed)</span>}</span>
          </li>
        ))}
      </ul>
      {movable.length > 0 && (
        <Button size="sm" className="h-8 gap-1.5" disabled={go.isPending} onClick={() => go.mutate()}>
          {go.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers className="h-3.5 w-3.5" />}
          Bring {movable.length === 1 ? "it" : `the ${movable.length}`} onto this bill ({naira(total)})
        </Button>
      )}
      {paidNote}
    </div>
  );
}

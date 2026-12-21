import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSetDrugPrice } from "@/components/pharmacy/DrugPrice";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { naira } from "@/lib/books-api";

/**
 * "To give" on a private patient's drug (client, 18 Dec 2026): what one sells for, what the patient will pay, and the place to
 * put a wrong price right before it goes for payment. The new price is the drug's price from then on, and the bill follows.
 */
export function PriceCheckDialog({ rxId, canEdit, onClose, onDone }: {
  rxId: string | number; canEdit: boolean; onClose: () => void; onDone: (price: number) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery({ queryKey: ["pharmacy-panel-rx", String(rxId)], queryFn: () => api.hospital.pharmacy.getRx(rxId) });
  const rx: any = data?.prescription ?? {};
  const bill: any = data?.bill;
  const paid = !!bill?.paid;
  const list = Number(data?.price_check?.list_price ?? 0);
  const billed = bill?.unit_price != null ? Number(bill.unit_price) : null;
  const start = paid && billed ? billed : list;           // a drug already paid for opens at what was paid
  const [draft, setDraft] = useState<string | null>(null);
  const price = Number(draft ?? start);
  const qty = Number(rx.quantity ?? 1);
  const unit = String(rx.unit ?? "unit").toLowerCase();
  const batches: any[] = data?.available_batches ?? [];
  const stock = batches.reduce((n, b) => n + Number(b.quantity_on_hand ?? 0), 0);
  const cost = Math.max(0, ...batches.map((b) => Number(b.unit_cost ?? 0))) || null;
  const drugId = data?.resolved_formulary_id;
  const setPrice = useSetDrugPrice(drugId, rx.drug_name ?? "This drug", cost);

  const confirm = useMutation({
    mutationFn: async () => {
      const changed = Math.abs(price - start) > 0.009;
      if (paid && !changed) return api.hospital.pharmacy.confirmRxPrice(rxId, true);
      if (changed && Math.abs(price - list) > 0.009 && !(await setPrice.mutateAsync(price))) return null;
      return api.hospital.pharmacy.confirmRxPrice(rxId);
    },
    onSuccess: (r: any) => {
      if (!r) return;
      toast({ title: `${rx.drug_name}: ${naira(r.unit_price)} each`, description: r.note ?? (paid && !(Number(bill?.extra_due) > 0) ? "Paid already. You can give it." : "Submitted for payment.") });
      void qc.invalidateQueries();
      onDone(Number(r.unit_price));
    },
    onError: (e: any) => toast({ title: "Could not confirm the price", description: e?.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{rx.drug_name ?? "Check the price"}</DialogTitle>
          <DialogDescription>Check the price before it goes for payment.</DialogDescription>
        </DialogHeader>
        {isLoading || !data ? <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div> : (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="price-check">Selling price, for one {unit} (₦)</Label>
              <Input id="price-check" type="number" min="0" step="0.01" className="text-lg font-semibold" value={draft ?? (start ? String(start) : "")}
                readOnly={!canEdit || !drugId} onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && price > 0 && !confirm.isPending) confirm.mutate(); }} />
              <p className="text-xs text-muted-foreground">
                {!canEdit ? "Only a pharmacist changes the price." : !drugId ? "Typed by name, so it has no price list entry. Change the prescription to pick the drug."
                  : "If it is wrong, type the right one. It becomes this drug's price for everyone who pays privately."}
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border p-3 text-sm">
              <dt className="text-muted-foreground">Quantity</dt><dd className="text-right">{qty} {unit}</dd>
              <dt className="font-medium">Patient pays</dt><dd className="text-right font-semibold">{naira(price * qty)}</dd>
              {cost != null && <><dt className="text-muted-foreground">Costs us, for one</dt><dd className={price > 0 && price < cost ? "text-right font-medium text-red-600 dark:text-red-400" : "text-right"}>{naira(cost)}</dd></>}
              {!!drugId && <><dt className="text-muted-foreground">In stock, in date</dt><dd className={stock < qty ? "text-right font-medium text-red-600 dark:text-red-400" : "text-right"}>{stock.toLocaleString()}{batches[0]?.expiry_date ? `, next expiry ${batches[0].expiry_date}` : ""}</dd></>}
              <dt className="text-muted-foreground">Bill</dt>
              <dd className="text-right">{billed == null ? "Not billed yet" : `${naira(billed)} each, ${paid ? "already paid" : "not paid"}`}</dd>
            </dl>
            {paid && Math.abs(price - start) > 0.009 && (
              <p className="text-xs text-amber-700 dark:text-amber-500">{price > start ? "The patient has paid: an extra bill is made for the difference." : "The patient has paid more than this: the cashier refunds it or keeps it as credit."}</p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!(price > 0) || !data || confirm.isPending} onClick={() => confirm.mutate()}>
            {confirm.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}{Math.abs(price - start) > 0.009 ? "Save price and continue" : "Price is right"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

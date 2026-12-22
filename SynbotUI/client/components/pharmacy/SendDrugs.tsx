import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Send } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

/** A private patient's drugs not on a bill yet, with what they come to at today's prices (client, 22 Dec 2026). */
export function drugsToSend(drugs: any[]): { drugs: any[]; total: number } {
  const list = (drugs ?? []).filter((d) => d.to_send && (d.status ?? "pending") === "pending");
  const total = list.reduce((s, d) => s + Number(d.quantity ?? 0) * Number(d.unit_price ?? 0), 0);
  return { drugs: list, total: Math.round(total * 100) / 100 };
}

/**
 * The pharmacy checks a private patient's drugs before the cashier (client, 22 Dec 2026): the summary of what goes on the
 * bill, then Send to the cashier puts them on one bill and tells the cashier. A drug to change is changed first
 * (Change what is given, or Not given); it then goes as changed.
 */
export function SendDrugsDialog({ encounterId, drugs, patient, onDone, onClose }: {
  encounterId: number | string; drugs: any[]; patient?: string; onDone: () => void; onClose: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { total } = drugsToSend(drugs);
  const unpriced = drugs.filter((d) => !(Number(d.unit_price) > 0));
  const mut = useMutation({
    mutationFn: () => api.hospital.pharmacy.sendDrugs(encounterId),
    onSuccess: (r: any) => {
      toast({ title: `Sent to the cashier${r?.bill_number ? `: ${r.bill_number}` : ""}`,
              description: [r?.amount ? `₦${Number(r.amount).toLocaleString()} for the patient to pay. The cashier has been told.` : "The cashier has been told.",
                            r?.unpriced ? `No price yet for ${r.unpriced}: not sent.` : ""].filter(Boolean).join(" ") });
      void qc.invalidateQueries({ queryKey: ["pharmacy-rx"] });
      void qc.invalidateQueries({ queryKey: ["pharmacy-panel-visit-rx", encounterId] });
      void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
      onDone();
      onClose();
    },
    onError: (e: any) => toast({ title: "Could not send them", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Send className="h-4 w-4" /> Drugs for the cashier</DialogTitle>
          <DialogDescription>{patient ? `${patient}: ` : ""}what goes on the bill. Anything to change? Close this, change it on the drug, then send.</DialogDescription>
        </DialogHeader>
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground">
            <th className="py-1 font-medium">Drug</th><th className="py-1 pl-3 text-right font-medium">How many</th>
            <th className="py-1 pl-3 text-right font-medium">Price</th><th className="py-1 pl-3 text-right font-medium">Amount</th>
          </tr></thead>
          <tbody>
            {drugs.map((d) => (
              <tr key={d.id} className="border-b last:border-0">
                <td className="py-1.5 pr-2">{d.drug_name}{d.dosage || d.frequency ? <span className="block text-xs text-muted-foreground">{[d.dosage, d.frequency, d.duration].filter(Boolean).join(" · ")}</span> : null}</td>
                <td className="whitespace-nowrap py-1.5 pl-3 text-right tabular-nums">{Number(d.quantity ?? 0)} {d.unit ?? ""}</td>
                <td className="whitespace-nowrap py-1.5 pl-3 text-right tabular-nums">{Number(d.unit_price) > 0 ? `₦${Number(d.unit_price).toLocaleString()}` : <span className="text-red-600">No price</span>}</td>
                <td className="whitespace-nowrap py-1.5 pl-3 text-right font-medium tabular-nums">₦{(Number(d.quantity ?? 0) * Number(d.unit_price ?? 0)).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={3} className="pt-2 text-right font-semibold">Total</td><td className="pt-2 text-right font-semibold tabular-nums">₦{total.toLocaleString()}</td></tr></tfoot>
        </table>
        {unpriced.length > 0 && <p className="text-xs text-red-600">No price yet for {unpriced.map((d) => d.drug_name).join(", ")}: it stays here until it has one.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Not yet</Button>
          <Button disabled={mut.isPending || unpriced.length === drugs.length} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Send to the cashier
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, Undo2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

/** How much of a drug given is still with the patient: given, less what was brought back already. */
export function givenLeft(records: Array<{ id: any; quantity_dispensed?: any }>, returned: Map<string, number>): number {
  return records.reduce((sum, d) => sum + Math.max(0, Number(d.quantity_dispensed ?? 0) - (returned.get(String(d.id)) ?? 0)), 0);
}

/** Only the pharmacist (or an admin) records a sales return, as on the server. */
export function canRecordReturn(roles: string[] | undefined): boolean {
  return (roles ?? []).some((r) => ["pharmacist", "admin"].includes(String(r).toLowerCase()));
}

/**
 * Sales return (client, 22 Dec 2026): the patient brings back some or all of a drug. It goes back on the shelf it
 * left (unless it cannot be sold again), the bill follows and Roy Books gets it; who, when and why are kept.
 */
export function SalesReturnDialog({ rx, open, onOpenChange, max, dispensingId, onDone }: {
  rx: Record<string, any>; open: boolean; onOpenChange: (o: boolean) => void; max: number;
  dispensingId?: number | string | null; onDone: () => void;
}) {
  const { toast } = useToast();
  const [qty, setQty] = useState("");
  const [restock, setRestock] = useState(true);
  const [reason, setReason] = useState("");
  useEffect(() => { if (open) { setQty(max > 0 ? String(max) : ""); setRestock(true); setReason(""); } }, [open, max]);
  const n = Number(qty);
  const ok = n > 0 && n <= max + 1e-9 && reason.trim().length >= 3;
  const unit = rx.unit ?? "";
  const mut = useMutation({
    mutationFn: () => api.hospital.pharmacy.salesReturn(rx.id, {
      quantity: n, reason: reason.trim(), restock, ...(dispensingId != null ? { dispensing_id: Number(dispensingId) } : {}),
    }),
    onSuccess: (r: any) => {
      toast({ title: r?.all_back ? "Sales return recorded: all of it came back" : `Sales return recorded: ${n} ${unit} came back`,
              description: [r?.restocked ? "Back on the shelf." : "Not put back on the shelf.", r?.bill_note].filter(Boolean).join(" ") });
      onOpenChange(false);
      onDone();
    },
    onError: (e: any) => toast({ title: "Could not record the return", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Undo2 className="h-4 w-4" /> Sales return</DialogTitle>
          <DialogDescription>{rx.drug_name}: the patient brings it back. {max} {unit} given is still with them.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="space-y-1">
            <Label htmlFor="sr-qty">How many came back ({unit || "units"})</Label>
            <Input id="sr-qty" type="number" min="0" step="any" value={qty} onChange={(e) => setQty(e.target.value)} />
            {n > max + 1e-9 && <p className="text-xs text-red-600">Only {max} {unit} can come back.</p>}
          </div>
          <div className="space-y-1">
            <Label>Can it be sold again?</Label>
            <div className="grid grid-cols-2 gap-2">
              {[{ v: true, t: "Yes, back on the shelf", d: "Sealed and in date" }, { v: false, t: "No, not on the shelf", d: "Opened, damaged or expired" }].map((o) => (
                <button key={String(o.v)} type="button" onClick={() => setRestock(o.v)}
                  className={cn("rounded-md border p-2 text-left text-xs", restock === o.v ? "border-primary bg-primary/10" : "hover:bg-muted")}>
                  <span className="block font-medium">{o.t}</span><span className="text-muted-foreground">{o.d}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="sr-why">Why it came back</Label>
            <Textarea id="sr-why" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. the doctor changed the drug; the patient did not need it all" />
          </div>
          <p className="rounded-md bg-muted/60 p-2 text-xs text-muted-foreground">
            The bill follows: not paid yet (or the HMO's), it is reduced; already paid, the cashier is told what to refund or keep as credit.
            {n >= max - 1e-9 && max > 0 ? " All of it back: the prescription is closed as returned." : ""}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button disabled={!ok || mut.isPending} onClick={() => mut.mutate()}>
              {mut.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Record sales return
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

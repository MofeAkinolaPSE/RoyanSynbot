import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const WHY = ["Given away", "Returned to supplier", "Expired", "Broken", "Damaged"];

/** Stock that leaves without being dispensed. The batch and its history stay; Finance approves the write-off in the books. */
export function BatchTakeOutDialog({ batch, onClose }: { batch: any | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [why, setWhy] = useState(""); const [note, setNote] = useState(""); const [qty, setQty] = useState("");
  const held = Number(batch?.quantity_on_hand ?? 0);
  useEffect(() => { if (batch) { setWhy(""); setNote(""); setQty(String(Number(batch.quantity_on_hand ?? 0))); } }, [batch?.id]);
  const out = useMutation({
    mutationFn: () => api.hospital.pharmacy.inventory.disposeBatch(batch.id, { quantity: Number(qty), reason: note.trim() ? `${why}: ${note.trim()}` : why }),
    onSuccess: (d: any) => {
      toast({ title: "Taken off the shelf", description: `${d.disposed} out, ${d.remaining} left. Finance sees it in Roy Books.` });
      ["inventory-drug", "inventory-cards", "inventory-summary", "inventory-report", "expired-batches", "consumables", "books"]
        .forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
      onClose();
    },
    onError: (e: any) => toast({ title: "Could not take it out", description: e?.message, variant: "destructive" }),
  });
  const n = Number(qty);
  return (
    <Dialog open={!!batch} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Take out of batch {batch?.batch_number}</DialogTitle>
          <DialogDescription>{held.toLocaleString()} on the shelf. For stock that leaves without being dispensed to a patient.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label>Why</Label>
            <div className="flex flex-wrap gap-2">
              {WHY.map((w) => <Button key={w} size="sm" variant={why === w ? "default" : "outline"} aria-pressed={why === w} onClick={() => setWhy(w)}>{w}</Button>)}
            </div>
          </div>
          <div className="space-y-1"><Label htmlFor="to-qty">How many</Label><Input id="to-qty" type="number" min="0" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="to-note">Note (optional)</Label><Input id="to-note" value={note} placeholder="Who it went to, or what happened" onChange={(e) => setNote(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={out.isPending || !why || !(n > 0) || n > held} onClick={() => out.mutate()}>
            {out.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Take out
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

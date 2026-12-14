import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

export type BatchPatch = { batch_number?: string; expiry_date?: string | null; manufacture_date?: string | null; location?: string | null };

/** Correct a batch's number, dates or shelf. Every page that counts by expiry is refreshed after it. */
export function useEditBatch(onDone?: () => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: BatchPatch }) => api.hospital.pharmacy.inventory.editBatch(id, patch),
    onSuccess: () => {
      toast({ title: "Batch updated" });
      ["inventory-drug", "inventory-cards", "inventory-summary", "inventory-report", "expired-batches", "consumables", "books"]
        .forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
      onDone?.();
    },
    onError: (e: any) => toast({ title: "Could not change the batch", description: e?.message, variant: "destructive" }),
  });
}

const day = (v?: string | null) => (v ? String(v).slice(0, 10) : "");

export function BatchEditDialog({ batch, onClose }: { batch: any | null; onClose: () => void }) {
  const [f, setF] = useState({ batch_number: "", expiry_date: "", manufacture_date: "", location: "" });
  useEffect(() => {
    if (batch) setF({ batch_number: batch.batch_number ?? "", expiry_date: day(batch.expiry_date), manufacture_date: day(batch.manufacture_date), location: batch.location ?? "" });
  }, [batch?.id]);
  const edit = useEditBatch(onClose);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const past = !!f.expiry_date && f.expiry_date < new Date().toISOString().slice(0, 10);
  return (
    <Dialog open={!!batch} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit batch {batch?.batch_number}</DialogTitle>
          <DialogDescription>Use Adjust to change how many there are. The cost is under Unit costs.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label htmlFor="be-exp">Expiry date</Label><Input id="be-exp" type="date" value={f.expiry_date} onChange={set("expiry_date")} /></div>
          <div className="space-y-1"><Label htmlFor="be-made">Date made</Label><Input id="be-made" type="date" value={f.manufacture_date} onChange={set("manufacture_date")} /></div>
          <div className="space-y-1"><Label htmlFor="be-no">Batch number</Label><Input id="be-no" value={f.batch_number} onChange={set("batch_number")} /></div>
          <div className="space-y-1"><Label htmlFor="be-loc">Shelf / location</Label><Input id="be-loc" value={f.location} onChange={set("location")} /></div>
        </div>
        {past && <p className="text-sm font-medium text-red-600">This date has passed. The batch will count as expired and cannot be dispensed.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={edit.isPending || !f.batch_number.trim()}
            onClick={() => edit.mutate({ id: batch.id, patch: { batch_number: f.batch_number, expiry_date: f.expiry_date || null, manufacture_date: f.manufacture_date || null, location: f.location } })}>
            {edit.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

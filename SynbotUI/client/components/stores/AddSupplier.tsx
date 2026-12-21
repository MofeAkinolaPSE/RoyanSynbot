import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const FIELDS = [["phone", "Phone"], ["contact_name", "Contact person"], ["contact_email", "Email"], ["payment_terms", "Payment terms (for example 30 days)"]] as const;
const EMPTY = { name: "", phone: "", contact_name: "", contact_email: "", payment_terms: "", address: "" };

/** A new supplier, added by the pharmacy or the store that buys from them (pharmacy, 21 Dec 2026). One already on the list
 *  is found by name and used, so nobody is on it twice. Bank details stay with Finance. */
export function AddSupplierDialog({ open, name, onClose, onAdded }: { open: boolean; name?: string; onClose: () => void; onAdded?: (s: { id: string; name: string }) => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [f, setF] = useState(EMPTY);
  useEffect(() => { if (open) setF({ ...EMPTY, name: (name ?? "").trim() }); }, [open, name]);
  const add = useMutation({
    mutationFn: () => api.hospital.stores.post("/suppliers", f),
    onSuccess: (r: any) => {
      toast({ title: r.existed ? `${r.supplier.name} is already on the supplier list` : `${r.supplier.name} added to the suppliers` });
      for (const k of ["store-suppliers", "procurement"]) void qc.invalidateQueries({ queryKey: [k] });
      onAdded?.({ id: String(r.supplier.id), name: r.supplier.name });
      onClose();
    },
    onError: (e: any) => toast({ title: "Not added", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Add a supplier</DialogTitle><DialogDescription>Only the name is needed. Finance adds the bank details.</DialogDescription></DialogHeader>
        {/* the dialog can open from inside another form: Enter here must not submit that one */}
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (f.name.trim().length > 1) add.mutate(); }}>
          <div className="space-y-1"><Label htmlFor="sup-name">Name of the supplier</Label><Input id="sup-name" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map(([k, label]) => <div key={k} className="space-y-1"><Label htmlFor={`sup-${k}`}>{label}</Label><Input id={`sup-${k}`} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>)}
          </div>
          <div className="space-y-1"><Label htmlFor="sup-address">Address</Label><Input id="sup-address" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={f.name.trim().length < 2 || add.isPending}>{add.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Add supplier</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

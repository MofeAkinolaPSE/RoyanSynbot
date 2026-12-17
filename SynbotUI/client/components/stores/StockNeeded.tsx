import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, PackagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { UsedForPicker, type UsePick } from "@/components/stores/StoreUses";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export type NeededItem = { item_name: string; used: number; department: string; known?: boolean };
const EMPTY = { quantity: "", batch_number: "", expiry_date: "" };

/** An item was used that the store has none of on its list (client, 17 Dec 2026): the work is never held up, and the
 *  department is asked, one item at a time, how many are on the shelf now. Later is always allowed. */
export function StockPrompt({ items, onClose }: { items: NeededItem[]; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [at, setAt] = useState(0);
  const [f, setF] = useState(EMPTY);
  useEffect(() => { setAt(0); setF(EMPTY); }, [items]);
  const item = items[at];
  const next = () => { setF(EMPTY); if (at + 1 < items.length) setAt(at + 1); else onClose(); };
  const save = useMutation({
    mutationFn: () => api.hospital.stores.post(`/inventory/departments/${item.department}/items`, {
      item_name: item.item_name, quantity: Number(f.quantity), batch_number: f.batch_number.trim() || undefined,
      expiry_date: f.expiry_date || undefined, reason: "Counted while working" }),
    onSuccess: () => {
      toast({ title: `${item.item_name}: ${f.quantity} in stock`, description: "From now on each one used comes off this number." });
      for (const k of ["stores", "stock-missing", "immunisation-queue", "books"]) void qc.invalidateQueries({ queryKey: [k] });
      next();
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  if (!item) return null;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><PackagePlus className="h-5 w-5 text-primary" /> How many are left?</DialogTitle>
          <DialogDescription><b className="text-foreground">{item.item_name}</b>: {item.used} used, and the store has none on its list. Count what is on the shelf now, without what was used.{items.length > 1 ? ` (${at + 1} of ${items.length})` : ""}</DialogDescription>
        </DialogHeader>
        <form id="stock-prompt" className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); if (Number(f.quantity) > 0) save.mutate(); }}>
          <div className="col-span-2 space-y-1"><Label htmlFor="sp-q">Left on the shelf</Label>
            <Input id="sp-q" autoFocus type="number" min={0} step="any" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></div>
          <div className="space-y-1"><Label htmlFor="sp-b">Batch number</Label><Input id="sp-b" placeholder="optional" value={f.batch_number} onChange={(e) => setF({ ...f, batch_number: e.target.value })} /></div>
          <div className="space-y-1"><Label htmlFor="sp-e">Expiry date</Label><Input id="sp-e" type="date" value={f.expiry_date} onChange={(e) => setF({ ...f, expiry_date: e.target.value })} /></div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={next}>Later</Button>
          <Button type="submit" form="stock-prompt" disabled={!(Number(f.quantity) > 0) || save.isPending}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save the count</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The gentle reminder on the department's own page: what it used and has not counted yet. */
export function StockNeeded({ department, items: given, className }: { department: string; items?: NeededItem[]; className?: string }) {
  const { data } = useQuery({ queryKey: ["stock-missing", department], queryFn: () => api.hospital.stores.get(`/inventory/departments/${department}/missing`), enabled: !given, staleTime: 60_000 });
  const items: NeededItem[] = given ?? data?.items ?? [];
  const [open, setOpen] = useState<NeededItem[] | null>(null);
  return (
    <>
      {items.length > 0 && (
        <div className={cn("flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm", className)} data-tour-id="stock-needed">
          <PackagePlus className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
          <span className="min-w-0 flex-1">Used but not counted yet: {items.slice(0, 4).map((i) => `${i.item_name} (${i.used})`).join(", ")}{items.length > 4 ? ` and ${items.length - 4} more` : ""}</span>
          <Button size="sm" variant="outline" className="h-7 bg-background text-xs" onClick={() => setOpen(items)}>Enter what is left</Button>
        </div>
      )}
      {open && <StockPrompt items={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Write down an item used for a patient even when the store does not list it. */
export function RecordItemUsed({ department, onClose }: { department: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [picked, setPicked] = useState<UsePick[]>([]);
  const [ask, setAsk] = useState<NeededItem[] | null>(null);
  const save = useMutation({
    mutationFn: () => api.hospital.stores.post(`/inventory/departments/${department}/use`, { item_name: name.trim(), quantity: Number(quantity),
      uses: picked.map((p) => ({ patient_id: p.patient_id, lab_order_id: p.lab_order_id, service: p.service })) }),
    onSuccess: (r: any) => {
      toast({ title: `${name.trim()} recorded for ${picked.length} patient${picked.length === 1 ? "" : "s"}` });
      for (const k of ["stores", "stock-missing"]) void qc.invalidateQueries({ queryKey: [k] });
      if (r?.stock_needed) setAsk([r.stock_needed]); else onClose();
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  if (ask) return <StockPrompt items={ask} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Record an item used</DialogTitle>
          <DialogDescription>For an item that is not on the store's list yet. It is kept with the patient, and you are asked how many are left.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <div className="space-y-1"><Label htmlFor="iu-n">Item</Label><Input id="iu-n" autoFocus value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="iu-q">How many in all</Label><Input id="iu-q" type="number" min={0} step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div>
          </div>
          <div className="space-y-1"><Label>Used for</Label><UsedForPicker dept={department} item={name.trim() || "-"} picked={picked} onChange={setPicked} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!name.trim() || !(Number(quantity) > 0) || !picked.length || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Record</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

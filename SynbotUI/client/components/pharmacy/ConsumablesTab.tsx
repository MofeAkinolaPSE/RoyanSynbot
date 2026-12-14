/**
 * Consumables (client, 14 Dec 2026): every consumable the pharmacy keeps in one list, with what is on the shelf, in
 * stock or not. Add, receive, correct the count, edit and remove from here; what wards have opened for their own use
 * is the second view. The stock cards only show items that are in stock, so gloves that had run out could not be found.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, Loader2, PackageOpen, PackagePlus, Pencil, Plus, Search, SlidersHorizontal, Trash2, Undo2 } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { ConsumablesInUseTab } from "@/components/pharmacy/ConsumablesInUseTab";
import { Segmented } from "@/components/shared/Segmented";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Dict = Record<string, any>;
const naira = (v: any) => (v == null || Number(v) === 0 ? "—" : `₦${Number(v).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`);
const num = (v: any) => Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 });
const day = (v: any) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
const inv = () => api.hospital.pharmacy.inventory;

type Show = "all" | "in" | "out" | "low" | "removed";
const isLow = (i: Dict) => i.reorder_level != null && Number(i.on_hand) <= Number(i.reorder_level);

export function ConsumablesTab({ onOpen }: { onOpen: (formularyId: number, tab?: string) => void }) {
  const [view, setView] = useState<"list" | "opened">("list");
  return (
    <div className="space-y-4">
      <Segmented label="Consumables" value={view} onChange={setView} options={[
        { value: "list", label: "All consumables", icon: Boxes }, { value: "opened", label: "Opened for a ward", icon: PackageOpen }]} />
      {view === "opened" ? <ConsumablesInUseTab /> : <ConsumablesList onOpen={onOpen} />}
    </div>
  );
}

function ConsumablesList({ onOpen }: { onOpen: (formularyId: number, tab?: string) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { roles, isPharmTech } = useAuth();
  const canStock = roles.some((r) => r === "pharmacist" || r === "admin");
  const canEdit = canStock && !isPharmTech;
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [editing, setEditing] = useState<Dict | null>(null);
  const [adjusting, setAdjusting] = useState<Dict | null>(null);
  const q = useQuery({ queryKey: ["consumables"], queryFn: () => inv().consumables() });
  const items: Dict[] = q.data?.items ?? [];
  const live = items.filter((i) => i.is_active);
  const pool = show === "removed" ? items.filter((i) => !i.is_active)
    : live.filter((i) => show === "all" || (show === "in" ? Number(i.on_hand) > 0 : show === "out" ? Number(i.on_hand) <= 0 : isLow(i)));
  const rows = pool.filter((i) => !search || `${i.name} ${i.brand_name ?? ""} ${i.code ?? ""}`.toLowerCase().includes(search.toLowerCase()));
  const refresh = () => { for (const k of ["consumables", "inventory-cards", "inventory-summary", "inventory-drug", "books"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const setActive = useMutation({
    mutationFn: ({ i, on }: { i: Dict; on: boolean }) => inv().updateDrug(i.id, { is_active: on }),
    onSuccess: (_r, { i, on }) => { toast({ title: on ? `${i.name} is back on the list` : `${i.name} removed from the list` }); refresh(); },
    onError: (e: any) => toast({ title: "Could not change the list", description: e?.message, variant: "destructive" }),
  });
  const remove = (i: Dict) => {
    if (window.confirm(`Remove ${i.name} from the list? Its past records stay, and you can bring it back from Removed.`)) setActive.mutate({ i, on: false });
  };
  const removed = items.length - live.length;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented size="sm" label="Show" value={show} onChange={setShow} options={[
          { value: "all", label: "All", count: live.length }, { value: "in", label: "In stock", count: live.filter((i) => Number(i.on_hand) > 0).length },
          { value: "out", label: "Out of stock", count: live.filter((i) => Number(i.on_hand) <= 0).length },
          { value: "low", label: "At reorder level", count: live.filter(isLow).length },
          ...(removed ? [{ value: "removed" as Show, label: "Removed", count: removed }] : [])]} />
        <div className="relative ml-auto w-full sm:w-72">
          <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Find a consumable" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {canEdit && <Button onClick={() => setEditing({})}><Plus />Add consumable</Button>}
      </div>
      <div className="rounded-xl border bg-card">
        {q.isLoading ? <Loader2 className="m-6 h-5 w-5 animate-spin text-muted-foreground" />
          : q.isError ? <p className="p-6 text-sm text-red-600">{(q.error as any)?.message || "Could not load the consumables"}</p>
          : rows.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground">Nothing here.</p> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Item</TableHead><TableHead className="text-right">On shelf</TableHead><TableHead className="text-right">Reorder at</TableHead>
              <TableHead className="text-right">Cost</TableHead><TableHead className="text-right">Sells at</TableHead><TableHead>Next expiry</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>{rows.map((i) => {
              const out = Number(i.on_hand) <= 0;
              return (
                <TableRow key={i.id}>
                  <TableCell>
                    <button type="button" className="text-left font-semibold hover:text-primary hover:underline" onClick={() => onOpen(i.id)}>{i.name}</button>
                    <div className="text-xs text-muted-foreground">{i.code}{i.strength ? ` · ${i.strength}` : ""} · per {String(i.unit || "unit").toLowerCase()}</div>
                  </TableCell>
                  <TableCell className="text-right">
                    <span className={cn("text-base font-bold tabular-nums", out && "text-red-600")}>{num(i.on_hand)}</span>
                    {out ? <div className="text-xs text-red-600">out of stock</div> : isLow(i) ? <div className="text-xs text-amber-700 dark:text-amber-400">time to reorder</div> : null}
                    {Number(i.expired) > 0 && <div className="text-xs text-red-600">+{num(i.expired)} expired</div>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{i.reorder_level != null ? num(i.reorder_level) : "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{naira(i.cost)}</TableCell>
                  <TableCell className="text-right tabular-nums">{i.charge_to_patient ? naira(i.price) : <Badge variant="outline" title="Not charged to patients">ward use</Badge>}</TableCell>
                  <TableCell className="text-sm">{day(i.nearest_expiry)}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {i.is_active && canStock && <Button size="sm" variant="outline" onClick={() => onOpen(i.id, "receive")}><PackagePlus />Receive</Button>}
                      {i.is_active && canStock && (i.batches ?? []).length > 0 && <Button size="sm" variant="outline" onClick={() => setAdjusting(i)}><SlidersHorizontal />Adjust</Button>}
                      {i.is_active && canEdit && <Button size="sm" variant="outline" onClick={() => setEditing(i)}><Pencil />Edit</Button>}
                      {i.is_active && canEdit && <Button size="sm" variant="ghost" className="text-red-600" title="Remove from the list" aria-label={`Remove ${i.name}`} disabled={setActive.isPending} onClick={() => remove(i)}><Trash2 /></Button>}
                      {!i.is_active && canEdit && <Button size="sm" variant="outline" disabled={setActive.isPending} onClick={() => setActive.mutate({ i, on: true })}><Undo2 />Bring back</Button>}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}</TableBody>
          </Table>
        )}
      </div>
      {editing && <EditConsumable item={editing.id ? editing : null} onClose={() => setEditing(null)} onSaved={refresh} />}
      {adjusting && <AdjustConsumable item={adjusting} onClose={() => setAdjusting(null)} onSaved={refresh} />}
    </div>
  );
}

/** Add a consumable, bring one filed as a drug onto the list, or correct its details. */
function EditConsumable({ item, onClose, onSaved }: { item: Dict | null; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [f, setF] = useState<Dict>({
    generic_name: item?.name ?? "", unit: item?.unit ?? "Pack", reorder_level: item?.reorder_level != null ? String(item.reorder_level) : "",
    charge_to_patient: item ? !!item.charge_to_patient : true, batch_number: "", quantity: "", unit_cost: "", expiry_date: "",
  });
  const [toDrugs, setToDrugs] = useState(false);
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));
  const name = String(f.generic_name).trim();
  const known = useQuery({ queryKey: ["consumable-known", name], queryFn: () => inv().drugs({ search: name, limit: 6 }), enabled: !item && name.length >= 3, staleTime: 30_000 });
  const matches: Dict[] = known.data?.drugs ?? [];
  const others = matches.filter((d) => d.category !== "consumable");
  const already = !item && matches.some((d) => d.category === "consumable" && String(d.generic_name).trim().toLowerCase() === name.toLowerCase());
  const done = (title: string) => { toast({ title }); onSaved(); onClose(); };
  const fail = (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" });
  const move = useMutation({
    mutationFn: (d: Dict) => inv().updateDrug(d.id, { category: "consumable", is_active: true }),
    onSuccess: (_r, d) => done(`${d.generic_name} is now with the consumables`), onError: fail,
  });
  const save = useMutation({
    mutationFn: async () => {
      if (item) {
        return inv().updateDrug(item.id, { generic_name: name, unit: f.unit, charge_to_patient: f.charge_to_patient,
          ...(f.reorder_level !== "" ? { reorder_level: Number(f.reorder_level) } : {}), ...(toDrugs ? { category: "drug" } : {}) });
      }
      const stocked = Number(f.quantity) > 0;
      const r = await inv().addDrug({ generic_name: name, category: "consumable", form: "other", unit: f.unit || "unit",
        reorder_level: f.reorder_level !== "" ? Number(f.reorder_level) : undefined,
        ...(stocked ? { batch_number: f.batch_number.trim() || `OPEN-${new Date().toISOString().slice(0, 10)}`, quantity_received: Number(f.quantity),
          unit_cost: Number(f.unit_cost), expiry_date: f.expiry_date || undefined } : {}) });
      // an item of that name may exist already, removed earlier: it comes back onto the list
      await inv().updateDrug(r.drug.id, { category: "consumable", is_active: true, charge_to_patient: f.charge_to_patient });
      return r;
    },
    onSuccess: () => done(item ? "Saved" : `${name} added`), onError: fail,
  });
  const needsCost = !item && Number(f.quantity) > 0 && f.unit_cost === "";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{item ? `Edit ${item.name}` : "Add a consumable"}</DialogTitle>
          <DialogDescription>{item ? "The stock itself is changed with Adjust or Receive." : "Leave the quantity empty if there is none on the shelf yet."}</DialogDescription></DialogHeader>
        <div className="space-y-1.5"><Label htmlFor="cons-name">Name</Label>
          <Input id="cons-name" autoFocus value={f.generic_name} placeholder="e.g. Surgical glove 7.5" onChange={(e) => set("generic_name", e.target.value)} /></div>
        {already && <p className="text-sm font-semibold text-amber-700 dark:text-amber-400">{name} is already on the list. Use Receive on it to add stock.</p>}
        {others.length > 0 && !item && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
            <p className="font-semibold">Already in the pharmacy, filed as a drug. Is it one of these?</p>
            {others.map((d) => (
              <div key={d.id} className="mt-1 flex items-center justify-between gap-2"><span>{d.generic_name}</span>
                <Button size="sm" variant="outline" disabled={move.isPending} onClick={() => move.mutate(d)}>Move to consumables</Button></div>
            ))}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5"><Label>Counted and sold per</Label><Input list="consumable-units" value={f.unit} onChange={(e) => set("unit", e.target.value)} />
            <datalist id="consumable-units">{["Pack", "unit", "bottle", "roll", "box", "pair", "bag", "tube"].map((u) => <option key={u} value={u} />)}</datalist></div>
          <div className="space-y-1.5"><Label>Reorder when down to</Label><Input type="number" min="0" value={f.reorder_level} onChange={(e) => set("reorder_level", e.target.value)} /></div>
          {!item && (
            <>
              <div className="space-y-1.5"><Label>Quantity on the shelf</Label><Input type="number" min="0" value={f.quantity} onChange={(e) => set("quantity", e.target.value)} /></div>
              <div className="space-y-1.5"><Label>Cost of one (₦)</Label><Input type="number" min="0" step="0.01" value={f.unit_cost} onChange={(e) => set("unit_cost", e.target.value)} /></div>
              <div className="space-y-1.5"><Label>Batch number</Label><Input value={f.batch_number} placeholder="optional" onChange={(e) => set("batch_number", e.target.value)} /></div>
              <div className="space-y-1.5"><Label>Expiry date</Label><Input type="date" value={f.expiry_date} onChange={(e) => set("expiry_date", e.target.value)} /></div>
            </>
          )}
        </div>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.charge_to_patient} onChange={(e) => set("charge_to_patient", e.target.checked)} />
          <span>Charged to the patient it is used on <span className="text-muted-foreground">(untick for the ward's own use, like Dettol or plaster: opened at cost, nobody billed)</span></span></label>
        {item && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={toDrugs} onChange={(e) => setToDrugs(e.target.checked)} /> This is a drug, not a consumable: move it to the drugs</label>}
        {needsCost && <p className="text-xs text-amber-700 dark:text-amber-400">Enter what one cost, so finance can value the stock.</p>}
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!name || already || needsCost || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="animate-spin" />}{item ? "Save" : "Add"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What was counted, batch by batch: the difference moves the shelf and reaches finance as a stock adjustment. */
function AdjustConsumable({ item, onClose, onSaved }: { item: Dict; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const batches: Dict[] = item.batches ?? [];
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const changes = batches.map((b) => ({ b, to: counted[b.id] })).filter(({ b, to }) => to != null && to !== "" && Number(to) >= 0 && Number(to) !== Number(b.quantity));
  const net = changes.reduce((s, { b, to }) => s + Number(to) - Number(b.quantity), 0);
  const worth = changes.reduce((s, { b, to }) => s + (Number(to) - Number(b.quantity)) * Number(b.unit_cost ?? 0), 0);
  const save = useMutation({
    mutationFn: async () => { for (const { b, to } of changes) await inv().adjustBatch(b.id, { adjustment: Number(to) - Number(b.quantity), reason: reason.trim() }); },
    onSuccess: () => { toast({ title: `${item.name}: stock corrected`, description: "The difference goes to finance as a stock adjustment." }); onSaved(); onClose(); },
    onError: (e: any) => { toast({ title: "Could not adjust the stock", description: e?.message, variant: "destructive" }); onSaved(); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Adjust {item.name}</DialogTitle>
          <DialogDescription>Type what you counted on the shelf for each batch. To add a delivery, use Receive instead.</DialogDescription></DialogHeader>
        <div className="space-y-2">{batches.map((b) => (
          <div key={b.id} className="flex items-center gap-3 rounded-md border bg-card px-3 py-2">
            <div className="flex-1 text-sm"><div className="font-mono font-semibold">{b.batch_number}</div>
              <div className={cn("text-xs", b.expired ? "text-red-600" : "text-muted-foreground")}>{b.expiry_date ? `${b.expired ? "expired" : "expires"} ${day(b.expiry_date)}` : "no expiry date"} · {num(b.quantity)} recorded</div></div>
            <Input type="number" min="0" className="w-28 text-right" placeholder={String(Number(b.quantity))} aria-label={`Counted, batch ${b.batch_number}`}
              value={counted[b.id] ?? ""} onChange={(e) => setCounted((c) => ({ ...c, [b.id]: e.target.value }))} />
          </div>
        ))}</div>
        <div className="space-y-1.5"><Label>Why</Label><Input value={reason} placeholder="e.g. Shelf count, damaged" onChange={(e) => setReason(e.target.value)} /></div>
        {changes.length > 0 && <p className="text-sm font-semibold">{net > 0 ? "+" : ""}{num(net)}{worth ? `, ${worth < 0 ? "-" : "+"}₦${num(Math.abs(worth))} at cost` : ""}</p>}
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!changes.length || !reason.trim() || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="animate-spin" />}Save the count</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

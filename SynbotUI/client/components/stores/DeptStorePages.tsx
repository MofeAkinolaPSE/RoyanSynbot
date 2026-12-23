import { VaccinePrices } from "@/components/mch/VaccinePrices";
import { useContext, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Boxes, Package, AlertTriangle, AlertOctagon, CheckCircle2, Clock, Plus, Search,
  Truck, Syringe, FlaskConical, LayoutGrid, List, Pencil, Trash2, Boxes as BoxesIcon, ChevronRight, PackageCheck, PackagePlus, ScanLine,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AddSupplierDialog } from "@/components/stores/AddSupplier";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Segmented } from "@/components/shared/Segmented";
import { cn } from "@/lib/utils";
import { StoreApiContext, DeptAdjust, DeptAdd, DEPT_LABEL } from "@/components/books/DepartmentStock";
import { act } from "@/components/books/kit";
import { StoreUsesReport } from "@/components/stores/StoreUses";
import { ServiceItems, PharmacyItems } from "@/components/stores/StoreLinks";
import { toast } from "sonner";
import { api as apiClient } from "@/lib/api-client";
import { Dict, naira, num, fmtDate, today } from "@/lib/books-api";

/** Read the department-store API provided by the page (the Department Stores page uses /stock/stores). */
function useStore<T = any>(path: string, params?: Dict, enabled = true) {
  const api = useContext(StoreApiContext);
  return useQuery<T>({ queryKey: [api.prefix, path, params], queryFn: () => api.get(path, params), enabled, staleTime: 0 });
}

const STORE_ICON: Record<string, typeof Boxes> = {
  LAB: FlaskConical, IMMUNISATION: Syringe, UROLOGY: Package, WARD: Package,
  THEATRE: Package, PHYSIOTHERAPY: Package, CENTRAL_STORES: BoxesIcon, SCANCARE: ScanLine,
};

/** One KPI tile, the same shape as Pharmacy Inventory's metric cards. */
function Kpi({ label, value, sub, icon, tone }: { label: string; value: React.ReactNode; sub?: string; icon: React.ReactNode; tone?: string }) {
  // depth, so the figures stand off the page (admin, 23 Dec 2026: "it just looks white")
  return (
    <Card className="border-l-4 border-l-primary/50 bg-gradient-to-br from-card to-muted/50 shadow-sm">
      <CardContent className="px-3 pb-4 pt-4 sm:px-6 sm:pb-6 sm:pt-5">
        <div className="flex items-start justify-between gap-1 sm:gap-2">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-lg font-bold tabular-nums sm:text-xl">{value}</p>
            {sub && <p className="text-[11px] text-muted-foreground mt-0.5">{sub}</p>}
          </div>
          <span className={cn("shrink-0", tone ?? "text-muted-foreground")}>{icon}</span>
        </div>
      </CardContent>
    </Card>
  );
}

/** A plain-language explainer for the "In the books" status — the client asked what it means and how to count a store. */
function InBooksExplainer() {
  return (
    <Card className="border-dashed">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-emerald-500" /> What "In the books" means
        </CardTitle>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground space-y-1.5">
        <p>A department's stock starts off <span className="font-medium text-foreground">not in the books</span> — the shelf is tracked here, but its value is not yet in the accounts.</p>
        <p><span className="font-medium text-foreground">To count a store and put it in the books:</span> open the store, press <span className="font-medium text-foreground">Adjust</span> on each item and choose <span className="font-medium text-foreground">Counted</span> (enter the quantity on the shelf), then finance presses <span className="font-medium text-foreground">Put in the books</span> in Roy Books › Stock.</p>
        <p>From then on it reads <span className="font-medium text-emerald-600 dark:text-emerald-400">Yes</span>, and every movement — a delivery, stock used, a count difference — posts its own journal automatically, so the shelf and the accounts always agree.</p>
      </CardContent>
    </Card>
  );
}

// ─── Overview across all stores ────────────────────────────────────────────
export function StoresOverview() {
  const nav = useNavigate();
  const { data, isLoading } = useStore<Dict>("/inventory/departments");
  const depts: Dict[] = (data?.departments ?? []).filter((d: Dict) => d.department !== "PHARMACY");
  const totals = useMemo(() => depts.reduce((a, d) => ({
    value: a.value + Number(d.value || 0),
    soon: a.soon + Number(d.expiring_90_value || 0),
    soonBatches: a.soonBatches + Number(d.expiring_90_batches || 0),
    items: a.items + Number(d.items || 0),
    inBooks: a.inBooks + (d.in_books ? 1 : 0),
  }), { value: 0, soon: 0, soonBatches: 0, items: 0, inBooks: 0 }), [depts]);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="On the shelves" value={`₦${num(Math.round(Number(totals.value)))}`} sub={`${num(totals.items)} items across ${depts.length} stores`} icon={<Package className="h-4 w-4" />} />
        <Kpi label="Expires in 90 days" value={`₦${num(Math.round(Number(totals.soon)))}`} sub={`${num(totals.soonBatches)} batches`} icon={<AlertOctagon className="h-4 w-4" />} tone={totals.soonBatches > 0 ? "text-amber-500" : "text-muted-foreground"} />
        <Kpi label="In the books" value={`${totals.inBooks}/${depts.length}`} sub={totals.inBooks === depts.length ? "all stores posted" : "count the rest, then post"} icon={<CheckCircle2 className="h-4 w-4" />} tone={totals.inBooks === depts.length ? "text-emerald-500" : "text-amber-500"} />
        <Kpi label="Stores" value={num(depts.length)} sub="each keeps its own stock" icon={<Boxes className="h-4 w-4" />} />
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16"><Clock className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {depts.map((d) => {
            const Icon = STORE_ICON[d.department] ?? Boxes;
            return (
              <Card key={d.department} className="cursor-pointer transition-colors hover:border-primary/40 hover:bg-muted/30"
                    onClick={() => nav(`/hospital/stores/${d.department.toLowerCase()}`)}>
                <CardContent className="pt-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <p className="text-sm font-semibold truncate">{d.name ?? DEPT_LABEL[d.department] ?? d.department}</p>
                    </div>
                    <Badge variant="outline" className={cn("text-xs shrink-0", d.in_books ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400" : "border-amber-500/40 text-amber-600 dark:text-amber-400")}>
                      {d.in_books ? "In books" : "Not yet"}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="whitespace-nowrap text-2xl font-bold tabular-nums">{naira(d.value)}</span>
                    <span className="text-xs text-muted-foreground">{num(d.items)} items · {num(d.batches)} batches</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {Number(d.expiring_90_batches) > 0 && <Badge variant="outline" className="gap-1 border-amber-400/40 text-amber-600 dark:text-amber-400"><AlertTriangle className="h-3 w-3" />{num(d.expiring_90_batches)} expire within 90 days</Badge>}
                    {d.last_movement && <span className="text-muted-foreground">Last moved {fmtDate(d.last_movement)}</span>}
                    {!d.last_movement && <span className="text-muted-foreground">No movements yet</span>}
                  </div>
                  <div className="flex items-center justify-end text-xs text-primary">Open store <ChevronRight className="h-3.5 w-3.5" /></div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <ReordersSection />

      <InBooksExplainer />
    </div>
  );
}

// ─── A grouped item (several batches of the same item on one shelf) ─────────
type ItemGroup = { rep: Dict; name: string; code?: string; qty: number; batches: number; value: number; nearest?: string; reorder?: number; expiredQty: number; expiredOn?: string; freeQty: number };

/** The quantity, value and next expiry of an item count only what is in date; the expired part is kept apart (18 Dec 2026). */
export function groupItems(rows: Dict[]): ItemGroup[] {
  const m = new Map<string, ItemGroup>();
  for (const r of rows) {
    const key = (r.item_name || "").toUpperCase();
    const g: ItemGroup = m.get(key) ?? { rep: r, name: r.item_name, code: r.item_code, qty: 0, batches: 0, value: 0, nearest: undefined, reorder: undefined, expiredQty: 0, freeQty: 0 };
    const held = Number(r.quantity || 0);
    const q = r.expired ? 0 : held;
    if (r.expired && held > 0) {
      g.expiredQty += held;
      if (!g.expiredOn || r.expiry_date > g.expiredOn) g.expiredOn = r.expiry_date;
    }
    g.qty += q;
    if (q > 0) g.batches += 1;
    if (q > 0) g.value += Number(r.value ?? q * Number(r.unit_cost || 0));
    if (q > 0 && r.expiry_date && (!g.nearest || r.expiry_date < g.nearest)) g.nearest = r.expiry_date;
    if (r.reorder_level != null) g.reorder = Number(r.reorder_level);
    if (r.is_free && q > 0) g.freeQty += q;
    m.set(key, g);
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function daysUntil(iso?: string): number | null {
  if (!iso) return null;
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

/** One item card — the department-store equivalent of Pharmacy's DrugInventoryCard. */
function ItemCard({ g, onOpen, onReorder, onRefill }: { g: ItemGroup; onOpen: (r: Dict) => void; onReorder: (g: ItemGroup) => void;
  /** Receive a new delivery of this item straight away (as on the pharmacy's drug cards). */
  onRefill: (r: Dict) => void }) {
  const belowReorder = g.reorder != null && g.qty <= g.reorder;
  const expDays = daysUntil(g.nearest);
  const expiringSoon = expDays != null && expDays >= 0 && expDays <= 30;
  return (
    <Card className="cursor-pointer shadow-sm transition-all hover:border-primary/50 hover:bg-primary/[0.06] hover:shadow-md" onClick={() => onOpen(g.rep)}>
      <CardContent className="pt-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold leading-tight truncate">{g.name}</p>
            {g.code && <p className="text-xs text-muted-foreground font-mono truncate">{g.code}</p>}
          </div>
          {belowReorder && <Badge variant="outline" className="shrink-0 text-amber-600 dark:text-amber-400 border-amber-400/40 gap-1"><Truck className="h-3 w-3" />Low</Badge>}
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-bold tabular-nums">{num(g.qty)}</span>
          <span className="text-xs text-muted-foreground">on shelf · {g.batches} batch{g.batches === 1 ? "" : "es"}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Badge variant="outline" className="text-muted-foreground">{naira(g.value)}</Badge>
          {g.nearest && (
            <Badge variant="outline" className={cn("gap-1", expiringSoon && "text-amber-500 border-amber-400/40")}>
              Exp {fmtDate(g.nearest)}{expDays != null && expDays >= 0 ? ` (${expDays}d)` : ""}
            </Badge>
          )}
          {g.freeQty > 0 && <Badge variant="outline" className="text-emerald-700 border-emerald-400/50 dark:text-emerald-300">{num(g.freeQty)} free</Badge>}
        </div>
        <div className="flex gap-1.5">
          <Button size="sm" variant="outline" className="flex-1 gap-1.5 h-7 text-xs"
                  onClick={(e) => { e.stopPropagation(); onRefill(g.rep); }}>
            <PackagePlus className="h-3.5 w-3.5" /> Refill
          </Button>
          {belowReorder && (
            <Button size="sm" variant="outline" className="flex-1 gap-1.5 h-7 text-xs border-amber-400/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
                    onClick={(e) => { e.stopPropagation(); onReorder(g); }}>
              <Truck className="h-3.5 w-3.5" /> Reorder{g.reorder != null ? ` ${num(Math.max(1, g.reorder * 2 - g.qty))}` : ""}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Reorder: create request ───────────────────────────────────────────────
function ReorderDialog({ dept, item, onClose, onDone }: { dept: string; item: ItemGroup | null; onClose: () => void; onDone: () => void }) {
  const api = useContext(StoreApiContext);
  const suggested = item && item.reorder != null ? Math.max(1, item.reorder * 2 - item.qty) : 0;
  const [qty, setQty] = useState("");
  const [urgency, setUrgency] = useState("routine");
  const [supplier, setSupplier] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  // reset when a new item opens
  const key = item?.name ?? "";
  useEffect(() => { setQty(suggested ? String(suggested) : ""); setUrgency("routine"); setSupplier(""); setNotes(""); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [key]);

  const submit = async () => {
    if (!item) return;
    setBusy(true);
    const r = await act(() => api.post("/reorders", {
      department: dept, item_name: item.name, item_code: item.code || undefined,
      requested_qty: qty || suggested || 1, urgency, supplier_name: supplier || undefined, notes: notes || undefined,
    }), "Reorder requested");
    setBusy(false);
    if (r) { onDone(); onClose(); }
  };

  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Reorder — {item?.name}</DialogTitle></DialogHeader>
        <div className="space-y-3 py-1">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label className="text-xs">Quantity</Label>
              <Input type="number" value={qty} onChange={(e) => setQty(e.target.value)} placeholder={suggested ? String(suggested) : "How many"} /></div>
            <div className="space-y-1"><Label className="text-xs">Urgency</Label>
              <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={urgency} onChange={(e) => setUrgency(e.target.value)}>
                <option value="routine">Routine</option><option value="urgent">Urgent</option><option value="stat">STAT</option>
              </select></div>
          </div>
          <div className="space-y-1"><Label className="text-xs">Supplier (optional)</Label>
            <Input value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Who usually supplies this" /></div>
          <div className="space-y-1"><Label className="text-xs">Notes (optional)</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything procurement should know" /></div>
          <p className="text-[11px] text-muted-foreground">Goes to the reorder queue. Finance approves and orders it; when the delivery arrives it is received here and the supplier bill is posted in Roy Books.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy} onClick={submit}>{busy ? "Saving…" : "Request reorder"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Reorder: receive a delivery (adds stock + posts the supplier bill) ─────
function ReceiveDialog({ reorder, onClose, onDone }: { reorder: Dict | null; onClose: () => void; onDone: () => void }) {
  const api = useContext(StoreApiContext);
  const blank = () => ({ quantity: reorder?.requested_qty != null ? String(reorder.requested_qty) : "", unit_cost: "", batch_number: "", manufacture_date: "", expiry_date: "", supplier_invoice_number: "", invoice_amount: "", bill_date: today() });
  const [f, setF] = useState(blank);
  const [supplierId, setSupplierId] = useState("");
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [supplierText, setSupplierText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const key = reorder?.id ?? "";
  useEffect(() => { setF(blank()); setSupplierId(""); setSupplierText(reorder?.supplier_name ?? ""); setFile(null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [key]);

  const { data: supData } = useStore<Dict>("/suppliers", { search: supplierText || undefined }, !!reorder && supplierText.length >= 2);
  const suppliers: Dict[] = supData?.suppliers ?? [];
  const goods = Number(f.quantity) * Number(f.unit_cost) || 0;
  const hasInvoice = !!f.supplier_invoice_number.trim();
  const invoiceReady = !hasInvoice || ((!!supplierId || !!supplierText.trim()) && (!!f.invoice_amount || !!f.unit_cost));

  const submit = async () => {
    if (!reorder) return;
    setBusy(true);
    const r: any = await act(() => api.post(`/reorders/${reorder.id}/receive`, {
      quantity: f.quantity || undefined, unit_cost: f.unit_cost || undefined,
      batch_number: f.batch_number || undefined, manufacture_date: f.manufacture_date || undefined, expiry_date: f.expiry_date || undefined,
      supplier_id: supplierId || undefined, supplier_name: !supplierId && supplierText.trim() ? supplierText.trim() : undefined,
      supplier_invoice_number: f.supplier_invoice_number || undefined, invoice_amount: f.invoice_amount || undefined, bill_date: f.bill_date || undefined,
    }), "Delivery received");
    if (r?.invoice?.invoice_id && file) {               // the scan / photo goes with the invoice record
      await act(() => apiClient.hospital.supplierInvoices.upload(r.invoice.invoice_id, file), "Invoice attached");
    }
    if (r?.invoice) {
      toast.message(r.invoice.status === "BILLED" ? `Bill ${r.invoice.bill_number} posted to Purchases & Payables` : "Invoice saved for Finance",
        { description: r.invoice.status_note ?? undefined });
    }
    setBusy(false);
    if (r) { onDone(); onClose(); }
  };

  return (
    <Dialog open={!!reorder} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Receive delivery — {reorder?.item_name}</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-3 py-1">
          <div className="space-y-1"><Label className="text-xs">Quantity received</Label><Input type="number" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Unit cost</Label><Input type="number" value={f.unit_cost} onChange={(e) => setF({ ...f, unit_cost: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Batch</Label><Input value={f.batch_number} onChange={(e) => setF({ ...f, batch_number: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Manufactured</Label><Input type="date" value={f.manufacture_date} onChange={(e) => setF({ ...f, manufacture_date: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Expiry</Label><Input type="date" value={f.expiry_date} onChange={(e) => setF({ ...f, expiry_date: e.target.value })} /></div>
          <div className="col-span-2 border-t pt-2 mt-1"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Supplier's invoice</p>
            <p className="text-[11px] text-muted-foreground">Enter the invoice that came with the delivery and attach a photo or scan. It goes to Finance as a supplier bill - posted at once when this store is in the books. Leave the invoice number blank if there was no invoice.</p></div>
          <div className="space-y-1 relative">
            <Label className="text-xs">Supplier</Label>
            <Input value={supplierText} onChange={(e) => { setSupplierText(e.target.value); setSupplierId(""); }} placeholder="Search suppliers…" />
            {supplierText.length >= 2 && suppliers.length > 0 && !supplierId && (
              <div className="absolute z-50 mt-1 w-full max-h-40 overflow-y-auto rounded-md border bg-popover shadow-md">
                {suppliers.map((s) => (
                  <button key={s.id} type="button" onMouseDown={() => { setSupplierId(String(s.id)); setSupplierText(s.name); }}
                          className="w-full px-3 py-1.5 text-left text-sm hover:bg-accent">{s.name}</button>
                ))}
              </div>
            )}
            {supplierId && <p className="text-[11px] text-emerald-600 dark:text-emerald-400">On the supplier list.</p>}
            {!supplierId && <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setAddingSupplier(true)}>Add a new supplier</button>}
            <AddSupplierDialog open={addingSupplier} name={supplierText} onClose={() => setAddingSupplier(false)} onAdded={(s) => { setSupplierId(s.id); setSupplierText(s.name); }} />
          </div>
          <div className="space-y-1"><Label className="text-xs">Invoice no.</Label><Input value={f.supplier_invoice_number} onChange={(e) => setF({ ...f, supplier_invoice_number: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Invoice date</Label><Input type="date" value={f.bill_date} onChange={(e) => setF({ ...f, bill_date: e.target.value })} /></div>
          <div className="space-y-1">
            <Label className="text-xs">Invoice amount (₦)</Label>
            <Input type="number" value={f.invoice_amount} onChange={(e) => setF({ ...f, invoice_amount: e.target.value })} placeholder={goods ? String(goods) : "total on the invoice"} />
            {goods > 0 && Number(f.invoice_amount) > goods && <p className="text-[11px] text-muted-foreground">₦{(Number(f.invoice_amount) - goods).toLocaleString()} over the stock value - booked as delivery / other charges.</p>}
            {!f.unit_cost && Number(f.invoice_amount) > 0 && Number(f.quantity) > 0 && <p className="text-[11px] text-muted-foreground">Unit cost will be ₦{(Number(f.invoice_amount) / Number(f.quantity)).toLocaleString(undefined, { maximumFractionDigits: 2 })}.</p>}
          </div>
          <div className="col-span-2 space-y-1">
            <Label className="text-xs">Photo or scan of the invoice (PDF, JPG, PNG - up to 10 MB)</Label>
            <Input type="file" accept="application/pdf,image/*" capture="environment" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !f.quantity || !invoiceReady} onClick={submit}>{busy ? "Saving…" : "Receive"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const REORDER_TONE: Record<string, string> = {
  requested: "border-amber-500/40 text-amber-600 dark:text-amber-400",
  approved: "border-blue-500/40 text-blue-600 dark:text-blue-400",
  ordered: "border-purple-500/40 text-purple-600 dark:text-purple-400",
  received: "border-emerald-500/40 text-emerald-600 dark:text-emerald-400",
  cancelled: "border-slate-500/40 text-slate-500",
};

/** The reorder queue for one store (or all, when dept omitted). */
export function ReordersSection({ dept }: { dept?: string }) {
  const api = useContext(StoreApiContext);
  const qc = useQueryClient();
  const { data } = useStore<Dict>("/reorders", { department: dept || undefined });
  const rows: Dict[] = data?.reorders ?? [];
  const [receiving, setReceiving] = useState<Dict | null>(null);
  const open = rows.filter((r) => r.status !== "received" && r.status !== "cancelled");
  const refresh = () => qc.invalidateQueries({ queryKey: [api.prefix] });
  const setStatus = async (r: Dict, status: string) => {
    if (await act(() => api.post(`/reorders/${r.id}/status`, { status }), status === "cancelled" ? "Reorder cancelled" : `Marked ${status}`)) refresh();
  };
  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2"><Truck className="h-4 w-4" /> Reorders {open.length > 0 && <Badge variant="outline" className="text-amber-600 dark:text-amber-400 border-amber-400/40">{open.length} open</Badge>}</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <div className="divide-y divide-border/60">
          {rows.slice(0, 20).map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
              <div className="min-w-0">
                <p className="font-medium truncate">{r.item_name} <span className="text-xs text-muted-foreground">· {num(r.requested_qty)}{r.unit ? ` ${r.unit}` : ""}{dept ? "" : ` · ${DEPT_LABEL[r.department] ?? r.department}`}</span></p>
                <p className="text-xs text-muted-foreground">
                  {r.urgency !== "routine" && <span className="uppercase text-amber-600 dark:text-amber-400">{r.urgency} · </span>}
                  requested {fmtDate(r.requested_at)}{r.supplier_name ? ` · ${r.supplier_name}` : ""}{r.bill_number ? ` · bill ${r.bill_number}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Badge variant="outline" className={cn("text-xs capitalize", REORDER_TONE[r.status])}>{r.status}</Badge>
                {r.status === "requested" && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setStatus(r, "approved")}>Approve</Button>}
                {r.status === "approved" && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setStatus(r, "ordered")}>Mark ordered</Button>}
                {(r.status === "ordered" || r.status === "approved") && <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => setReceiving(r)}><PackageCheck className="h-3.5 w-3.5" />Receive</Button>}
                {r.status !== "received" && r.status !== "cancelled" && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-red-500" onClick={() => setStatus(r, "cancelled")}>Cancel</Button>}
              </div>
            </div>
          ))}
        </div>
      </CardContent>
      <ReceiveDialog reorder={receiving} onClose={() => setReceiving(null)} onDone={refresh} />
    </Card>
  );
}

const FILTERS = [
  { value: "all", label: "All" },
  { value: "reorder", label: "Below reorder" },
  { value: "expiring", label: "Expiring ≤30d" },
];

// ─── Quick-add: the same on every store ───────────────────────────────────
const QUICK_ORDER = ["used", "consumable", "other_store"];
const QUICK_SHOWN = 24;

function QuickAddCard({ dept, title, groups, rows, onAdd, startOpen }: {
  dept: string; title?: string; groups: Dict; rows: Dict[]; onAdd: (r: Dict) => void; startOpen: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [all, setAll] = useState<Record<string, boolean>>({});
  const [term, setTerm] = useState("");
  const Icon = dept === "IMMUNISATION" ? Syringe : (STORE_ICON[dept] ?? Package);
  const t = term.trim().toLowerCase();
  const byGroup = QUICK_ORDER.map((g) => ({ g, items: rows.filter((r) => (r.group ?? "used") === g && (!t || String(r.item).toLowerCase().includes(t))) }))
    .filter((x) => x.items.length > 0);
  return (
    <Card className="border-dashed">
      <CardHeader className="pb-2">
        <button className="flex w-full items-center justify-between gap-2 text-left" data-tour-id="store-quick-add" onClick={() => setOpen(!open)}>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold"><Icon className="h-4 w-4" /> Quick add · {title ?? "Known items"}
            <span className="text-xs font-normal text-muted-foreground">{rows.length} not on the shelf</span></CardTitle>
          <ChevronRight className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-90")} />
        </button>
        {open && <p className="text-xs text-muted-foreground">Click an item to add it to this store: its name{dept === "IMMUNISATION" ? "" : ", code and last cost"} are filled in, so just set the quantity and expiry.</p>}
      </CardHeader>
      {open && (
        <CardContent className="space-y-3">
          {rows.length > 12 && (
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input placeholder="Filter…" value={term} onChange={(e) => setTerm(e.target.value)} className="h-8 pl-8 text-sm" />
            </div>
          )}
          {byGroup.length === 0 && <p className="text-xs text-muted-foreground">Nothing matches.</p>}
          {byGroup.map(({ g, items }) => (
            <div key={g}>
              {groups[g] && <p className="mb-1.5 text-[11px] text-muted-foreground">{groups[g]}</p>}
              <div className="flex flex-wrap gap-1.5">
                {(all[g] || t ? items : items.slice(0, QUICK_SHOWN)).map((r) => (
                  <button key={`${g}-${r.item}`} onClick={() => onAdd(r)}
                          title={[r.given ? `${num(r.given)} times` : null, r.last_given ? `last ${fmtDate(r.last_given)}` : null, r.unit_cost ? naira(r.unit_cost) : null].filter(Boolean).join(" · ")}
                          className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors hover:border-primary hover:bg-primary/5">
                    <Plus className="h-3 w-3 text-muted-foreground" />{r.item}
                    {r.given ? <span className="tabular-nums text-muted-foreground">· {num(r.given)}</span> : null}
                  </button>
                ))}
                {!t && items.length > QUICK_SHOWN && !all[g] && (
                  <button onClick={() => setAll({ ...all, [g]: true })} className="rounded-full px-2.5 py-1 text-xs text-primary hover:underline">
                    {items.length - QUICK_SHOWN} more
                  </button>
                )}
              </div>
            </div>
          ))}
        </CardContent>
      )}
    </Card>
  );
}

/** The store's items as one list: what is on the shelf and everything that can be done about it, as on the pharmacy's
 *  Consumables page (client, 14 Dec 2026). Only what is on the shelf and in date; the rest is under Expired or finished. */
function ItemList({ items, onOpen, onEdit, onReorder }: {
  items: ItemGroup[]; onOpen: (r: Dict, tab?: "detail" | "adjust") => void; onEdit: (g: ItemGroup) => void; onReorder: (g: ItemGroup) => void;
}) {
  return (
    <div data-tour-id="store-item-grid" className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <Table>
        <TableHeader className="bg-muted/70"><TableRow>
          <TableHead>Item</TableHead><TableHead className="text-right">On shelf</TableHead><TableHead className="text-right">Reorder at</TableHead>
          <TableHead className="text-right">Value</TableHead><TableHead>Next expiry</TableHead><TableHead />
        </TableRow></TableHeader>
        <TableBody>{items.map((g) => {
          const out = g.qty <= 0, low = g.reorder != null && g.qty <= g.reorder;
          return (
            <TableRow key={g.name} className="even:bg-muted/25 hover:bg-primary/[0.07]">
              <TableCell><button type="button" className="text-left font-semibold hover:text-primary hover:underline" onClick={() => onOpen(g.rep)}>{g.name}</button>
                <div className="text-xs text-muted-foreground">{g.code ? `${g.code} · ` : ""}{g.batches} batch{g.batches === 1 ? "" : "es"}</div></TableCell>
              <TableCell className="text-right"><span className={cn("text-base font-bold tabular-nums", out && "text-red-600")}>{num(g.qty)}</span>
                {out ? <div className="text-xs text-red-600">out of stock</div> : low ? <div className="text-xs text-amber-700 dark:text-amber-400">time to reorder</div> : null}</TableCell>
              <TableCell className="text-right tabular-nums">{g.reorder != null ? num(g.reorder) : "—"}</TableCell>
              <TableCell className="text-right tabular-nums">{g.value ? naira(g.value) : "—"}</TableCell>
              <TableCell className="text-sm">{g.nearest ? fmtDate(g.nearest) : "—"}</TableCell>
              <TableCell><div className="flex flex-wrap justify-end gap-1.5">
                {low && <Button size="sm" variant="outline" className="border-amber-500/60 font-semibold text-amber-700 shadow-sm hover:bg-amber-500/10 dark:text-amber-400" onClick={() => onReorder(g)}><Truck />Reorder</Button>}
                <Button size="sm" variant="outline" className="border-primary/50 font-semibold text-primary shadow-sm hover:bg-primary/10" onClick={() => onOpen(g.rep, "adjust")}><PackagePlus />Receive / Adjust</Button>
                <Button size="sm" variant="outline" className="font-semibold shadow-sm hover:bg-muted" onClick={() => onEdit(g)}><Pencil />Edit</Button>
              </div></TableCell>
            </TableRow>
          );
        })}</TableBody>
      </Table>
    </div>
  );
}

/** History: the items with nothing in date on the shelf, and every expired batch. Nothing here counts as stock, in the store
 *  or in Roy Books. Receive puts an item back on the list; an expired batch is written off or its date corrected. */
function StoreHistory({ items, batches, search, onOpen, onEdit }: {
  items: ItemGroup[]; batches: Dict[]; search: string; onOpen: (r: Dict, tab?: "detail" | "adjust") => void; onEdit: (g: ItemGroup) => void;
}) {
  const t = search.trim().toLowerCase();
  const its = items.filter((g) => !t || `${g.name} ${g.code ?? ""}`.toLowerCase().includes(t));
  const bts = batches.filter((r) => !t || `${r.item_name} ${r.item_code ?? ""} ${r.batch_number ?? ""}`.toLowerCase().includes(t))
    .sort((a, b) => (a.expiry_date < b.expiry_date ? 1 : -1));
  return (
    <div className="space-y-5" data-tour-id="store-expired">
      <p className="text-sm">These are not counted as stock. Press Receive when a new delivery comes and the item returns to In stock.</p>
      <div className="rounded-xl border bg-card">
        <Table>
          <TableHeader><TableRow><TableHead>Item ({its.length})</TableHead><TableHead>Why it is here</TableHead><TableHead className="text-right">Reorder at</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{its.length === 0 ? <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">Nothing here.</TableCell></TableRow> : its.map((g) => (
            <TableRow key={g.name}>
              <TableCell><button type="button" className="text-left font-semibold hover:text-primary hover:underline" onClick={() => onOpen(g.rep)}>{g.name}</button>
                {g.code && <div className="text-xs text-muted-foreground">{g.code}</div>}</TableCell>
              <TableCell className="text-sm">{g.expiredQty > 0 ? `Expired ${fmtDate(g.expiredOn)}, ${num(g.expiredQty)} left` : "Finished"}</TableCell>
              <TableCell className="text-right tabular-nums">{g.reorder != null ? num(g.reorder) : "—"}</TableCell>
              <TableCell><div className="flex flex-wrap justify-end gap-1.5">
                <Button size="sm" variant="outline" onClick={() => onOpen(g.rep, "adjust")}><PackagePlus />Receive</Button>
                <Button size="sm" variant="outline" onClick={() => onEdit(g)}><Pencil />Edit</Button></div></TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      </div>
      {bts.length > 0 && (
        <div className="rounded-xl border bg-card">
          <div className="px-4 pt-4"><h3 className="font-semibold">Expired batches ({bts.length})</h3>
            <p className="text-sm text-muted-foreground">Open one to write it off (Adjust, Expired) or, if the pack has a later date, to correct it.</p></div>
          <Table>
            <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>Batch</TableHead><TableHead>Expired on</TableHead><TableHead className="text-right">Left</TableHead><TableHead className="text-right">Cost</TableHead></TableRow></TableHeader>
            <TableBody>{bts.map((r) => (
              <TableRow key={r.id} className="cursor-pointer hover:bg-muted/50" onClick={() => onOpen(r)}>
                <TableCell className="font-medium">{r.item_name}</TableCell><TableCell className="font-mono text-xs">{r.batch_number ?? "—"}</TableCell>
                <TableCell>{fmtDate(r.expiry_date)}</TableCell><TableCell className="text-right tabular-nums">{num(r.quantity)}</TableCell>
                <TableCell className="text-right tabular-nums">{naira(r.value ?? 0)}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

/** Correct an item's name, code or reorder level, or take it off the store's list once none is left. */
function EditItemDialog({ dept, item, onClose, onDone }: { dept: string; item: ItemGroup; onClose: () => void; onDone: () => void }) {
  const api = useContext(StoreApiContext);
  const [f, setF] = useState({ new_name: item.name, item_code: item.code ?? "", reorder_level: item.reorder != null ? String(item.reorder) : "" });
  const [busy, setBusy] = useState(false);
  const send = async (body: Dict, done: string) => {
    setBusy(true);
    const r = await act(() => api.post(`/inventory/departments/${dept}/items/edit`, { item_name: item.name, ...body }), done);
    setBusy(false);
    if (r) { onDone(); onClose(); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Edit {item.name}</DialogTitle></DialogHeader>
        <div className="space-y-1.5"><Label>Name</Label><Input value={f.new_name} onChange={(e) => setF({ ...f, new_name: e.target.value })} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5"><Label>Code</Label><Input value={f.item_code} onChange={(e) => setF({ ...f, item_code: e.target.value })} /></div>
          <div className="space-y-1.5"><Label>Reorder when down to</Label><Input type="number" min="0" value={f.reorder_level} onChange={(e) => setF({ ...f, reorder_level: e.target.value })} /></div>
        </div>
        <p className="text-sm text-muted-foreground">{item.qty > 0
          ? `${num(item.qty)} are on the shelf. To remove the item, first use them, count them to zero or write them off.`
          : "None is on the shelf, so the item can be removed. Its past movements stay."}</p>
        <DialogFooter className="sm:justify-between">
          <Button variant="ghost" className="text-red-600" disabled={busy || item.qty > 0}
            onClick={() => { if (window.confirm(`Remove ${item.name} from this store's list?`)) void send({ remove: true }, `${item.name} removed`); }}><Trash2 />Remove</Button>
          <div className="flex gap-2"><Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button disabled={busy || !f.new_name.trim()} onClick={() => void send(f, "Saved")}>Save</Button></div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── One store page ────────────────────────────────────────────────────────
export function StorePage({ dept }: { dept: string }) {
  const qc = useQueryClient();
  const api = useContext(StoreApiContext);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [adjusting, setAdjusting] = useState<Dict | null>(null);
  const [adjustTab, setAdjustTab] = useState<"detail" | "adjust">("detail");
  const open = (r: Dict, tab: "detail" | "adjust" = "detail") => { setAdjustTab(tab); setAdjusting(r); };
  const [adding, setAdding] = useState(false);
  const [prefillItem, setPrefillItem] = useState<Dict | undefined>(undefined);
  const [reorderItem, setReorderItem] = useState<ItemGroup | null>(null);
  const [look, setLook] = useState<"list" | "cards">("list");
  const [editItem, setEditItem] = useState<ItemGroup | null>(null);

  const { data: overview } = useStore<Dict>("/inventory/departments");
  const cur: Dict | undefined = (overview?.departments ?? []).find((d: Dict) => d.department === dept);
  // include_empty brings every batch: what is in date is the stock; an item that expired or ran out is kept under
  // Expired or finished, one click from being received again (client, 18 Dec 2026: the same as the pharmacy).
  const { data: rowsData, isLoading, error } = useStore<Dict[]>(`/inventory/departments/${dept}`, { include_empty: true });
  const rows: Dict[] = rowsData ?? [];

  // Quick-add (6.3): what this store is known to use - vaccines given, items dispensed to its patients, the hospital's
  // consumables, what the other stores stock - as chips, so no store starts as a blank page.
  const { data: usageData } = useStore<Dict>(`/inventory/departments/${dept}/usage`);

  const everything = useMemo(() => groupItems(rows), [rows]);
  const groups = useMemo(() => everything.filter((g) => g.qty > 0), [everything]);
  const gone = useMemo(() => everything.filter((g) => g.qty <= 0), [everything]);
  // an item with a reorder level that has run out or expired still has to be bought
  const toReorder = useMemo(() => everything.filter((g) => g.reorder != null && g.qty <= g.reorder), [everything]);
  const belowReorder = toReorder.length;
  const expiredBatches = useMemo(() => rows.filter((r) => r.expired && Number(r.quantity || 0) > 0), [rows]);

  const matches = (g: ItemGroup) => !search || `${g.name} ${g.code ?? ""}`.toLowerCase().includes(search.toLowerCase());
  const goneMatches = search ? gone.filter(matches).length : 0;
  const shown = (filter === "reorder" ? toReorder : groups).filter((g) => {
    if (!matches(g)) return false;
    if (filter === "expiring") { const d = daysUntil(g.nearest); return d != null && d >= 0 && d <= 30; }
    return true;
  });

  const label = DEPT_LABEL[dept] ?? dept;

  // Known items that are not already on the shelf — the quick-add list.
  const norm = (v: any) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  const onShelf = new Set(everything.map((g) => norm(g.name)));
  const known: Dict[] = ((usageData?.rows as Dict[]) ?? []).filter((r) => r.item && !onShelf.has(norm(r.item)));

  const [params] = useSearchParams();      // ?view=uses: the lab's page opens the report straight away
  type View = "stock" | "history" | "uses" | "services" | "pharmacy";
  const [view, setView] = useState<View>((["uses", "history", "services", "pharmacy"] as const).find((v) => v === params.get("view")) ?? "stock");
  const openAdd = (item?: Dict) => { setPrefillItem(item ? { item_name: String(item.item).trim(), item_code: item.item_code, unit_cost: item.unit_cost } : undefined); setAdding(true); };

  const views = (
    <div className="inline-flex flex-wrap gap-0.5 rounded-lg border bg-muted p-1 text-sm shadow-inner" role="tablist" data-tour-id="store-views">
      {([["stock", `In stock (${groups.length})`], ["history", `Expired or finished (${gone.length})`], ["uses", "Who it was used for"],
         ...(dept === "LAB" ? [] : [["services", "What services use"]]), ["pharmacy", "At the pharmacy"]] as [View, string][]).map(([k, l]) => (
        <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}
                className={cn("rounded-md px-3 py-1.5 font-semibold transition-colors", view === k ? "bg-primary text-primary-foreground shadow" : "text-foreground/80 hover:bg-background hover:text-foreground hover:shadow-sm")}>{l}</button>
      ))}
    </div>
  );
  if (view === "uses") return <div className="space-y-5">{views}<StoreUsesReport dept={dept} label={label} /></div>;
  if (view === "services") return <div className="space-y-5">{views}<ServiceItems dept={dept} /></div>;
  if (view === "pharmacy") return <div className="space-y-5">{views}<PharmacyItems dept={dept} /></div>;

  const dialogs = <>
      {editItem && <EditItemDialog dept={dept} item={editItem} onClose={() => setEditItem(null)} onDone={() => { void qc.invalidateQueries({ queryKey: [api.prefix] }); }} />}
      <DeptAdjust item={adjusting} initialTab={adjustTab} onClose={() => setAdjusting(null)} />
  </>;
  if (view === "history") return (
    <div className="space-y-5">{views}
      <div className="relative w-full sm:w-72"><Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
        <Input placeholder="Search item, code or batch…" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 pl-8 text-sm" /></div>
      <StoreHistory items={gone} batches={expiredBatches} search={search} onOpen={open} onEdit={setEditItem} />
      {dialogs}
    </div>
  );

  return (
    <div className="space-y-5">
      {views}
      {/* KPI row — the pharmacy-inventory metric look */}
      <div data-tour-id="store-kpis" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label="On the shelves" value={`₦${num(Math.round(Number(cur?.value ?? 0)))}`} icon={<Package className="h-4 w-4" />} />
        <Kpi label="Items" value={num(cur?.items ?? groups.length)} sub={`${num(cur?.batches ?? 0)} batches`} icon={<Boxes className="h-4 w-4" />} />
        <Kpi label="Expires in 90 days" value={`₦${num(Math.round(Number(cur?.expiring_90_value ?? 0)))}`} sub={`${num(cur?.expiring_90_batches ?? 0)} batches`} icon={<AlertOctagon className="h-4 w-4" />} tone={Number(cur?.expiring_90_batches) > 0 ? "text-amber-500" : "text-muted-foreground"} />
        <Kpi label="Below reorder" value={num(belowReorder)} icon={<Truck className="h-4 w-4" />} tone={belowReorder > 0 ? "text-amber-500" : "text-muted-foreground"} />
        <Kpi label="In the books" value={cur?.in_books ? "Yes" : "Not yet"} icon={<CheckCircle2 className="h-4 w-4" />} tone={cur?.in_books ? "text-emerald-500" : "text-amber-500"} />
        <Kpi label="Last movement" value={cur?.last_movement ? fmtDate(cur.last_movement) : "—"} icon={<Clock className="h-4 w-4" />} />
      </div>

      {/* Not-in-the-books notice (informational; finance posts it) */}
      {cur && !cur.in_books && Number(cur.batches) > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          These figures have not been counted. Count each item (Adjust › Counted), then finance puts the store in the books in Roy Books › Stock.
        </div>
      )}

      {/* Filters + add */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button key={f.value} onClick={() => setFilter(f.value)}
                    className={cn("rounded-full border px-3 py-1 text-xs transition-colors",
                      filter === f.value ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented size="sm" label="Show as" value={look} onChange={setLook} options={[{ value: "list", label: "List", icon: List }, { value: "cards", label: "Cards", icon: LayoutGrid }]} />
          <div className="relative w-full sm:w-56">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input placeholder="Search item or code…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-8 h-8 text-sm" />
          </div>
          <Button size="sm" className="gap-1.5 shrink-0" data-tour-id="stock-add-item" onClick={() => openAdd()}>
            <Plus className="h-3.5 w-3.5" /> Add item
          </Button>
        </div>
      </div>

      {/* Quick-add: what this store is known to use, not on the shelf yet */}
      {known.length > 0 && <QuickAddCard dept={dept} title={usageData?.title} groups={usageData?.groups ?? {}} rows={known} onAdd={openAdd} startOpen={rows.length === 0} />}

      {goneMatches > 0 && (
        <button type="button" className="text-sm font-medium text-primary underline underline-offset-2" onClick={() => setView("history")}>
          {goneMatches} more under Expired or finished</button>
      )}

      {/* Item cards */}
      {isLoading ? (
        <div className="flex justify-center py-16"><Clock className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : error ? (
        <Card><CardContent className="py-10 text-center text-sm text-red-500">Could not load this store's stock.</CardContent></Card>
      ) : shown.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">
          <Package className="mx-auto mb-2 h-6 w-6 opacity-30" />
          {rows.length === 0 ? `Nothing is on the ${label} shelves yet.` : groups.length === 0 ? `Nothing in date is on the ${label} shelves.` : "No items match."}
          {rows.length === 0 && (
            <p className="mt-1 text-xs">
              {known.length > 0
                ? "Click an item above to stock it, or use Add item."
                : <>Add each item with <span className="font-medium">Add item</span> (or count the store).</>}
            </p>
          )}
        </CardContent></Card>
      ) : look === "list" ? (
        <ItemList items={shown} onOpen={open} onEdit={setEditItem} onReorder={setReorderItem} />
      ) : (
        <div data-tour-id="store-item-grid" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((g) => <ItemCard key={g.name} g={g} onOpen={(r) => open(r)} onRefill={(r) => open(r, "adjust")} onReorder={setReorderItem} />)}
        </div>
      )}

      {/* Reorder queue for this store */}
      <ReordersSection dept={dept} />

      {/* What each vaccine is charged at: set here by the team that stocks them */}
      {dept === "IMMUNISATION" && <VaccinePrices defaultOpen />}

      {dialogs}
      <DeptAdd open={adding} dept={dept} initialItem={prefillItem as any} onClose={() => { setAdding(false); setPrefillItem(undefined); }} />
      <ReorderDialog dept={dept} item={reorderItem} onClose={() => setReorderItem(null)} onDone={() => qc.invalidateQueries({ queryKey: [api.prefix] })} />
    </div>
  );
}

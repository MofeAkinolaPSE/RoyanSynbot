import { useContext, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Boxes, Package, AlertTriangle, AlertOctagon, CheckCircle2, Clock, Plus, Search,
  Truck, Syringe, FlaskConical, Boxes as BoxesIcon, ChevronRight, PackageCheck,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { StoreApiContext, DeptAdjust, DeptAdd, DEPT_LABEL } from "@/components/books/DepartmentStock";
import { act } from "@/components/books/kit";
import { Dict, naira, num, fmtDate, today } from "@/lib/books-api";

/** Read the department-store API provided by the page (the Department Stores page uses /stock/stores). */
function useStore<T = any>(path: string, params?: Dict, enabled = true) {
  const api = useContext(StoreApiContext);
  return useQuery<T>({ queryKey: [api.prefix, path, params], queryFn: () => api.get(path, params), enabled, staleTime: 0 });
}

const STORE_ICON: Record<string, typeof Boxes> = {
  LAB: FlaskConical, IMMUNISATION: Syringe, UROLOGY: Package, WARD: Package,
  THEATRE: Package, PHYSIOTHERAPY: Package, CENTRAL_STORES: BoxesIcon,
};

/** One KPI tile, the same shape as Pharmacy Inventory's metric cards. */
function Kpi({ label, value, sub, icon, tone }: { label: string; value: React.ReactNode; sub?: string; icon: React.ReactNode; tone?: string }) {
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-xl font-bold tabular-nums truncate">{value}</p>
            {sub && <p className="text-[11px] text-muted-foreground mt-0.5 truncate">{sub}</p>}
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
        <p><span className="font-medium text-foreground">To count a store and put it in the books:</span> open the store, press <span className="font-medium text-foreground">Adjust</span> on each item and choose <span className="font-medium text-foreground">Counted</span> (enter the quantity on the shelf), write off anything expired, then finance presses <span className="font-medium text-foreground">Put in the books</span> in Roy Books › Stock.</p>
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
    expired: a.expired + Number(d.expired_value || 0),
    expiredBatches: a.expiredBatches + Number(d.expired_batches || 0),
    items: a.items + Number(d.items || 0),
    inBooks: a.inBooks + (d.in_books ? 1 : 0),
  }), { value: 0, expired: 0, expiredBatches: 0, items: 0, inBooks: 0 }), [depts]);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="On the shelves" value={naira(totals.value)} sub={`${num(totals.items)} items across ${depts.length} stores`} icon={<Package className="h-4 w-4" />} />
        <Kpi label="Expired" value={naira(totals.expired)} sub={`${num(totals.expiredBatches)} batches`} icon={<AlertOctagon className="h-4 w-4" />} tone={totals.expired > 0 ? "text-red-500" : "text-muted-foreground"} />
        <Kpi label="In the books" value={`${totals.inBooks}/${depts.length}`} sub={totals.inBooks === depts.length ? "all stores posted" : "count the rest, then post"} icon={<CheckCircle2 className="h-4 w-4" />} tone={totals.inBooks === depts.length ? "text-emerald-500" : "text-amber-500"} />
        <Kpi label="Stores" value={num(depts.length)} sub="each keeps its own stock" icon={<Boxes className="h-4 w-4" />} />
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16"><Clock className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {depts.map((d) => {
            const Icon = STORE_ICON[d.department] ?? Boxes;
            const expired = Number(d.expired_value || 0);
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
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-bold tabular-nums">{naira(d.value)}</span>
                    <span className="text-xs text-muted-foreground">{num(d.items)} items · {num(d.batches)} batches</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {expired > 0 && <Badge variant="outline" className="gap-1 text-red-500 border-red-400/40"><AlertTriangle className="h-3 w-3" />{num(d.expired_batches)} expired · {naira(expired)}</Badge>}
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
type ItemGroup = { rep: Dict; name: string; code?: string; qty: number; batches: number; value: number; nearest?: string; reorder?: number; expiredQty: number };

function groupItems(rows: Dict[]): ItemGroup[] {
  const m = new Map<string, ItemGroup>();
  for (const r of rows) {
    const key = (r.item_name || "").toUpperCase();
    const g = m.get(key) ?? { rep: r, name: r.item_name, code: r.item_code, qty: 0, batches: 0, value: 0, nearest: undefined, reorder: undefined, expiredQty: 0 };
    const q = Number(r.quantity || 0);
    g.qty += q;
    if (q > 0) g.batches += 1;
    g.value += Number(r.value ?? q * Number(r.unit_cost || 0));
    if (r.expiry_date && (!g.nearest || r.expiry_date < g.nearest)) g.nearest = r.expiry_date;
    if (r.reorder_level != null) g.reorder = Number(r.reorder_level);
    if (r.expired && q > 0) g.expiredQty += q;
    m.set(key, g);
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function daysUntil(iso?: string): number | null {
  if (!iso) return null;
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

/** One item card — the department-store equivalent of Pharmacy's DrugInventoryCard. */
function ItemCard({ g, onOpen, onReorder }: { g: ItemGroup; onOpen: (r: Dict) => void; onReorder: (g: ItemGroup) => void }) {
  const belowReorder = g.reorder != null && g.qty <= g.reorder;
  const expDays = daysUntil(g.nearest);
  const expiringSoon = expDays != null && expDays >= 0 && expDays <= 30;
  const expired = expDays != null && expDays < 0;
  return (
    <Card className="cursor-pointer transition-colors hover:border-primary/40 hover:bg-muted/30" onClick={() => onOpen(g.rep)}>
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
            <Badge variant="outline" className={cn("gap-1", (expiringSoon || expired) && "text-amber-500 border-amber-400/40", expired && "text-red-500 border-red-400/40")}>
              Exp {fmtDate(g.nearest)}{expDays != null && expDays >= 0 ? ` (${expDays}d)` : expired ? " (expired)" : ""}
            </Badge>
          )}
          {g.expiredQty > 0 && <Badge variant="outline" className="text-red-500 border-red-400/40">{num(g.expiredQty)} expired</Badge>}
        </div>
        {belowReorder && (
          <Button size="sm" variant="outline" className="w-full gap-1.5 h-7 text-xs border-amber-400/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
                  onClick={(e) => { e.stopPropagation(); onReorder(g); }}>
            <Truck className="h-3.5 w-3.5" /> Prompt reorder{g.reorder != null ? ` — ${num(Math.max(1, g.reorder * 2 - g.qty))}` : ""}
          </Button>
        )}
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
  const [f, setF] = useState({ quantity: "", unit_cost: "", batch_number: "", manufacture_date: "", expiry_date: "", supplier_invoice_number: "", bill_date: today() });
  const [supplierId, setSupplierId] = useState("");
  const [supplierText, setSupplierText] = useState("");
  const [busy, setBusy] = useState(false);
  const key = reorder?.id ?? "";
  useEffect(() => { setF({ quantity: reorder?.requested_qty != null ? String(reorder.requested_qty) : "", unit_cost: "", batch_number: "", manufacture_date: "", expiry_date: "", supplier_invoice_number: "", bill_date: today() }); setSupplierId(""); setSupplierText(reorder?.supplier_name ?? ""); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [key]);

  const { data: supData } = useStore<Dict>("/suppliers", { search: supplierText || undefined }, !!reorder && supplierText.length >= 2);
  const suppliers: Dict[] = supData?.suppliers ?? [];

  const submit = async () => {
    if (!reorder) return;
    setBusy(true);
    const r = await act(() => api.post(`/reorders/${reorder.id}/receive`, {
      quantity: f.quantity || undefined, unit_cost: f.unit_cost || undefined,
      batch_number: f.batch_number || undefined, manufacture_date: f.manufacture_date || undefined, expiry_date: f.expiry_date || undefined,
      supplier_id: supplierId || undefined, supplier_invoice_number: f.supplier_invoice_number || undefined, bill_date: f.bill_date || undefined,
    }), "Delivery received");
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
          <div className="col-span-2 border-t pt-2 mt-1"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Supplier bill (optional)</p>
            <p className="text-[11px] text-muted-foreground">Pick the supplier and enter their invoice number to post the bill in Roy Books now. Leave blank to just take the stock in and enter the bill later.</p></div>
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
            {supplierId && <p className="text-[11px] text-emerald-600 dark:text-emerald-400">Supplier selected — the bill will post.</p>}
          </div>
          <div className="space-y-1"><Label className="text-xs">Supplier invoice no.</Label><Input value={f.supplier_invoice_number} onChange={(e) => setF({ ...f, supplier_invoice_number: e.target.value })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !f.quantity} onClick={submit}>{busy ? "Saving…" : "Receive"}</Button>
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

// ─── One store page ────────────────────────────────────────────────────────
export function StorePage({ dept }: { dept: string }) {
  const qc = useQueryClient();
  const api = useContext(StoreApiContext);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [adjusting, setAdjusting] = useState<Dict | null>(null);
  const [adding, setAdding] = useState(false);
  const [prefillName, setPrefillName] = useState<string | undefined>(undefined);
  const [reorderItem, setReorderItem] = useState<ItemGroup | null>(null);

  const { data: overview } = useStore<Dict>("/inventory/departments");
  const cur: Dict | undefined = (overview?.departments ?? []).find((d: Dict) => d.department === dept);
  // include_empty keeps a previously-stocked item on the page after it runs to zero, so it stays a
  // clickable card to restock instead of vanishing and having to be re-typed.
  const { data: rowsData, isLoading, error } = useStore<Dict[]>(`/inventory/departments/${dept}`, { include_empty: true });
  const rows: Dict[] = rowsData ?? [];

  // Immunisation: the vaccines we know from the records (what has been given) — shown as quick-add
  // chips so this store is not a blank page even before anything is stocked.
  const { data: usageData } = useStore<Dict>(`/inventory/departments/${dept}/usage`, undefined, dept === "IMMUNISATION");

  const groups = useMemo(() => groupItems(rows), [rows]);
  const belowReorder = groups.filter((g) => g.reorder != null && g.qty <= g.reorder).length;
  const expiredBatches = useMemo(() => rows.filter((r) => r.expired && Number(r.quantity || 0) > 0), [rows]);

  const shown = groups.filter((g) => {
    if (search && !`${g.name} ${g.code ?? ""}`.toLowerCase().includes(search.toLowerCase())) return false;
    if (filter === "reorder") return g.reorder != null && g.qty <= g.reorder;
    if (filter === "expiring") { const d = daysUntil(g.nearest); return d != null && d >= 0 && d <= 30; }
    return true;
  });

  const label = DEPT_LABEL[dept] ?? dept;

  // Known vaccines from the records that are not already on the shelf — the quick-add list.
  const onShelf = new Set(groups.map((g) => g.name.trim().toUpperCase().replace(/\s+/g, " ")));
  const knownVaccines: string[] = ((usageData?.rows as Dict[]) ?? [])
    .map((r) => String(r.item || "").trim())
    .filter((n) => n && !onShelf.has(n.toUpperCase().replace(/\s+/g, " ")))
    .slice(0, 40);

  const openAdd = (name?: string) => { setPrefillName(name); setAdding(true); };

  return (
    <div className="space-y-5">
      {/* KPI row — the pharmacy-inventory metric look */}
      <div data-tour-id="store-kpis" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi label="On the shelves" value={naira(cur?.value ?? 0)} icon={<Package className="h-4 w-4" />} />
        <Kpi label="Items" value={num(cur?.items ?? groups.length)} sub={`${num(cur?.batches ?? 0)} batches`} icon={<Boxes className="h-4 w-4" />} />
        <Kpi label="Expired" value={naira(cur?.expired_value ?? 0)} sub={`${num(cur?.expired_batches ?? expiredBatches.length)} batches`} icon={<AlertOctagon className="h-4 w-4" />} tone={Number(cur?.expired_value) > 0 ? "text-red-500" : "text-muted-foreground"} />
        <Kpi label="Below reorder" value={num(belowReorder)} icon={<Truck className="h-4 w-4" />} tone={belowReorder > 0 ? "text-amber-500" : "text-muted-foreground"} />
        <Kpi label="In the books" value={cur?.in_books ? "Yes" : "Not yet"} icon={<CheckCircle2 className="h-4 w-4" />} tone={cur?.in_books ? "text-emerald-500" : "text-amber-500"} />
        <Kpi label="Last movement" value={cur?.last_movement ? fmtDate(cur.last_movement) : "—"} icon={<Clock className="h-4 w-4" />} />
      </div>

      {/* Not-in-the-books notice (informational; finance posts it) */}
      {cur && !cur.in_books && Number(cur.batches) > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          These figures have not been counted. Count each item (Adjust › Counted), write off what has expired, then finance puts the store in the books in Roy Books › Stock.
        </div>
      )}

      {/* Filters + add */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button key={f.value} onClick={() => setFilter(f.value)}
                    className={cn("rounded-full border px-3 py-1 text-xs transition-colors",
                      filter === f.value ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted")}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative w-full sm:w-56">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input placeholder="Search item or code…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-8 h-8 text-sm" />
          </div>
          <Button size="sm" className="gap-1.5 shrink-0" data-tour-id="stock-add-item" onClick={() => openAdd()}>
            <Plus className="h-3.5 w-3.5" /> Add item
          </Button>
        </div>
      </div>

      {/* Known vaccines from the records — quick-add so the Immunisation store is not a blank page */}
      {knownVaccines.length > 0 && (
        <Card className="border-dashed">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2"><Syringe className="h-4 w-4" /> Vaccines from the records</CardTitle>
            <p className="text-xs text-muted-foreground">These vaccines have been given here but are not on the shelf yet. Click one to add it to the store (its name is filled in — just set the quantity and expiry).</p>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-1.5">
              {knownVaccines.map((v) => (
                <button key={v} onClick={() => openAdd(v)}
                        className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors hover:border-primary hover:bg-primary/5">
                  <Plus className="h-3 w-3 text-muted-foreground" />{v}
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Item cards */}
      {isLoading ? (
        <div className="flex justify-center py-16"><Clock className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : error ? (
        <Card><CardContent className="py-10 text-center text-sm text-red-500">Could not load this store's stock.</CardContent></Card>
      ) : shown.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">
          <Package className="mx-auto mb-2 h-6 w-6 opacity-30" />
          {rows.length === 0 ? `Nothing is on the ${label} shelves yet.` : "No items match."}
          {rows.length === 0 && (
            <p className="mt-1 text-xs">
              {knownVaccines.length > 0
                ? "Click a vaccine above to stock it, or use Add item."
                : <>Add each item with <span className="font-medium">Add item</span> (or count the store).</>}
            </p>
          )}
        </CardContent></Card>
      ) : (
        <div data-tour-id="store-item-grid" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((g) => <ItemCard key={g.name} g={g} onOpen={setAdjusting} onReorder={setReorderItem} />)}
        </div>
      )}

      {/* Reorder queue for this store */}
      <ReordersSection dept={dept} />

      {/* Expired stock — grouped on its own, ACE-style, each with Adjust to write off or correct */}
      {expiredBatches.length > 0 && (
        <Card data-tour-id="store-expired" className="border-red-300/50 dark:border-red-500/30">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2 text-red-600 dark:text-red-400">
              <AlertOctagon className="h-4 w-4" /> Expired stock ({expiredBatches.length})
            </CardTitle>
            <p className="text-xs text-muted-foreground">Past their expiry date and still on the shelf. Open one to write it off (Adjust › Expired) or correct a wrong date (Adjust › Received with the right expiry).</p>
          </CardHeader>
          <CardContent className="p-0">
            <div className="divide-y divide-border/60">
              {expiredBatches.map((r) => (
                <button key={r.id} onClick={() => setAdjusting(r)}
                        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-muted/40">
                  <div className="min-w-0">
                    <p className="font-medium truncate">{r.item_name}</p>
                    <p className="text-xs text-muted-foreground">
                      Batch {r.batch_number ?? "—"} · expired {r.expiry_date ? fmtDate(r.expiry_date) : "—"} · {num(r.quantity)} on shelf · {naira(r.value ?? Number(r.quantity || 0) * Number(r.unit_cost || 0))}
                    </p>
                  </div>
                  <Badge variant="outline" className="shrink-0 text-red-500 border-red-400/40">Adjust</Badge>
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <DeptAdjust item={adjusting} onClose={() => setAdjusting(null)} />
      <DeptAdd open={adding} dept={dept} initialName={prefillName} onClose={() => { setAdding(false); setPrefillName(undefined); }} />
      <ReorderDialog dept={dept} item={reorderItem} onClose={() => setReorderItem(null)} onDone={() => qc.invalidateQueries({ queryKey: [api.prefix] })} />
    </div>
  );
}

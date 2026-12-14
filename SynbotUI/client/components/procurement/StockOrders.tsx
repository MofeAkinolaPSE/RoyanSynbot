/**
 * Stock orders: one list, whoever asked and wherever they look (client, 14 Dec 2026: a request sent from the reorder
 * plan "disappeared", because Inventory kept its own copy of the list). Shown on Pharmacy procurement and on
 * Pharmacy › Inventory. Requested -> approved (the money is agreed) -> with the supplier -> received. Nobody ticks
 * "received": it closes when the stock is recorded on arrival, which is also what puts it in the books.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ArrowRight, PackagePlus } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/components/AuthProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FilterBar } from "@/components/workspace/FilterBar";
import { api } from "@/lib/api-client";
import { fmtDay, ReportButton } from "@/pages/ReportComposer";

type Dict = Record<string, any>;
const N = (v: any) => (v === null || v === undefined ? "—" : Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 }));
const M = (v: any) => {
  const n = Number(v ?? 0);
  return Math.abs(n) >= 1e6 ? `₦${(n / 1e6).toFixed(1)}M` : `₦${Math.round(n).toLocaleString()}`;
};
const ORDER: Record<string, string> = { recommended: "Requested", approved: "Approved", ordered: "With supplier", received: "Received", cancelled: "Cancelled" };
const TONE: Record<string, string> = {
  recommended: "border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  approved: "border-blue-400 bg-blue-50 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300",
  ordered: "border-violet-400 bg-violet-50 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300",
  received: "border-emerald-400 bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
};
const PLACERS = ["pharmacist", "ops", "management", "admin"];
const APPROVERS = ["pharmacist", "ops", "finance", "management", "admin"];
const RECEIVERS = ["pharmacist", "admin"];

/** Anything that changes an order refreshes every place that shows it. */
export function useOrdersChanged() {
  const qc = useQueryClient();
  return () => { for (const k of ["procurement", "inventory-summary", "inventory-cards"]) void qc.invalidateQueries({ queryKey: [k] }); };
}

export function StockOrders() {
  const { roles } = useAuth();
  const nav = useNavigate();
  const onChange = useOrdersChanged();
  const [status, setStatus] = useState("open");
  const [placing, setPlacing] = useState<Dict | null>(null);
  const [cancelling, setCancelling] = useState<Dict | null>(null);
  const q = useQuery({ queryKey: ["procurement", "orders", status], queryFn: () => api.stores.orders(status || undefined) });
  const can = (list: string[]) => roles.some((r) => list.includes(r));
  const approve = useMutation({
    mutationFn: (id: number) => api.stores.approve(id),
    onSuccess: () => { toast.success("Approved"); onChange(); }, onError: (e: any) => toast.error(e?.message || "Could not approve"),
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border bg-card px-3 py-2 text-sm">
        {[["1. Requested", "from the reorder plan or Inventory"], ["2. Approved", "the money is agreed"], ["3. With supplier", "ordered, with a delivery date"], ["4. Received", "record it on arrival: the shelf and the books update together"]].map(([s, d], i) => (
          <span key={s} className="inline-flex items-center gap-2">{i > 0 && <ArrowRight className="h-4 w-4 text-primary" />}<span><b>{s}</b> <span className="text-muted-foreground">{d}</span></span></span>
        ))}
      </div>
      <FilterBar selects={[{ label: "Status", value: status, onChange: setStatus, placeholder: "All orders",
        options: [{ value: "open", label: "Open" }, ...Object.entries(ORDER).map(([k, v]) => ({ value: k, label: v }))] }]} />
      <div className="rounded-xl border bg-card">
        <Table>
          <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>Drug</TableHead><TableHead className="text-right">Qty</TableHead>
            <TableHead>Status</TableHead><TableHead>Supplier · expected</TableHead><TableHead>Raised</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {q.isError && <TableRow><TableCell colSpan={7} className="py-6 text-center text-sm text-red-600">{(q.error as any)?.message || "Could not load the orders"}</TableCell></TableRow>}
            {!q.isError && !q.isLoading && (q.data?.orders ?? []).length === 0 && <TableRow><TableCell colSpan={7} className="py-6 text-center text-sm text-muted-foreground">{status === "open" ? "No open orders. Request stock from the Reorder plan, or Reorder on a drug in Inventory." : "No orders."}</TableCell></TableRow>}
            {(q.data?.orders ?? []).map((r: Dict) => (
              <TableRow key={r.id}>
                <TableCell className="text-xs text-muted-foreground">#{r.id}{r.urgency && r.urgency !== "routine" ? <Badge variant="outline" className="ml-1 border-red-400 text-xs text-red-600">{r.urgency}</Badge> : null}</TableCell>
                <TableCell className="font-medium">{r.drug}</TableCell>
                <TableCell className="text-right tabular-nums">{N(r.requested_qty)}{r.received_qty ? <div className="text-xs text-muted-foreground">got {N(r.received_qty)}</div> : null}</TableCell>
                <TableCell><Badge variant="outline" className={TONE[r.status]}>{ORDER[r.status] ?? r.status}</Badge>{r.overdue && <div className="text-xs text-red-600">overdue</div>}</TableCell>
                <TableCell className="text-xs">{r.supplier ?? "—"}{r.expected_date ? <div className="text-muted-foreground">expected {fmtDay(r.expected_date)}</div> : null}
                  {r.status === "received" && <div className="text-muted-foreground">received {fmtDay(r.fulfilled_at)} ({(r.received_source ?? "").replace(/_/g, " ")})</div>}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{fmtDay(r.created_at)}<div>{r.created_by_name}</div></TableCell>
                <TableCell className="text-right">
                  <div className="flex flex-wrap justify-end gap-1">
                    {r.status === "recommended" && can(APPROVERS) && <Button size="sm" variant="outline" disabled={approve.isPending} onClick={() => approve.mutate(r.id)}>Approve</Button>}
                    {r.status === "approved" && can(PLACERS) && <Button size="sm" variant="outline" onClick={() => setPlacing(r)}>Place with supplier</Button>}
                    {["approved", "ordered"].includes(r.status) && r.formulary_id && can(RECEIVERS) && <Button size="sm" variant={r.status === "ordered" ? "default" : "outline"} onClick={() => nav(`/hospital/pharmacy/inventory?receive=${r.formulary_id}`)}><PackagePlus />Record arrival</Button>}
                    {["recommended", "approved", "ordered"].includes(r.status) && can(PLACERS) && <Button size="sm" variant="ghost" className="text-red-600" onClick={() => setCancelling(r)}>Cancel</Button>}
                    <ReportButton type="stock_order" kind="stock_order" id={r.id} label="Report" />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <PlaceDialog order={placing} onClose={() => setPlacing(null)} onDone={onChange} />
      <CancelDialog order={cancelling} onClose={() => setCancelling(null)} onDone={onChange} />
    </div>
  );
}

function PlaceDialog({ order, onClose, onDone }: { order: Dict | null; onClose: () => void; onDone: () => void }) {
  const sup = useQuery({ queryKey: ["procurement", "suppliers"], queryFn: () => api.stores.suppliers(), enabled: !!order });
  const [supplier, setSupplier] = useState("");
  const [date, setDate] = useState("");
  const [forId, setForId] = useState<number | null>(null);
  if (order && forId !== order.id) {
    setForId(order.id); setSupplier(order.supplier_id ?? "");
    setDate(new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
  }
  const list: Dict[] = sup.data?.suppliers ?? [];
  const m = useMutation({
    mutationFn: () => api.stores.place(order!.id, { supplier_id: supplier, expected_date: date }),
    onSuccess: () => { toast.success("Placed - it will close when the stock is received"); onDone(); onClose(); },
    onError: (e: any) => toast.error(e?.message || "Could not place the order"),
  });
  return (
    <Dialog open={!!order} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Place with supplier: {order?.drug}</DialogTitle>
          <DialogDescription>{order ? `${N(order.requested_qty)} units` : ""}</DialogDescription></DialogHeader>
        <div className="space-y-1.5">
          <Label>Supplier</Label>
          <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            <option value="">Choose a supplier</option>
            {list.map((s) => <option key={s.id} value={s.id}>{s.name}{s.spend_12m ? ` - ${M(s.spend_12m)} in 12 months` : ""}</option>)}
          </select>
        </div>
        <div className="space-y-1.5"><Label>Expected delivery</Label><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <DialogFooter><Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!supplier || !date || m.isPending} onClick={() => m.mutate()}>Place order</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CancelDialog({ order, onClose, onDone }: { order: Dict | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => api.stores.cancel(order!.id, reason),
    onSuccess: () => { toast.success("Order cancelled"); setReason(""); onDone(); onClose(); },
    onError: (e: any) => toast.error(e?.message || "Could not cancel"),
  });
  return (
    <Dialog open={!!order} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Cancel order #{order?.id}</DialogTitle><DialogDescription>{order?.drug}</DialogDescription></DialogHeader>
        <div className="space-y-1.5"><Label>Reason</Label><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        <DialogFooter><Button variant="ghost" onClick={onClose}>Keep it</Button>
          <Button variant="destructive" disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()}>Cancel order</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

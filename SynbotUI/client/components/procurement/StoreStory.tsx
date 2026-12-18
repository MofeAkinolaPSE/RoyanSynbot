/**
 * Procurement & Stores › By store (item 6.2): every store's shelf, spend, orders and deliveries, and the story behind
 * each one. Click a delivery for its side panel: what came in, the supplier, the invoice and bill, and where the stock
 * went - to which patients, under which payer, at what cost and what was charged. Click an order for its steps.
 * Data checks (records that look wrong) show at the top for the roles they affect and on the delivery they are about.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowRight, Boxes, CheckCircle2, ChevronRight, CircleDot, ClipboardList, FileText, Info,
  PackageCheck, PackageOpen, ShieldAlert, Store, Truck, Users, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Dict = Record<string, any>;
const N = (v: any) => (v === null || v === undefined ? "—" : Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 }));
const M = (v: any) => {
  const n = Number(v ?? 0);
  return Math.abs(n) >= 1e6 ? `₦${(n / 1e6).toFixed(1)}M` : `₦${Math.round(n).toLocaleString()}`;
};
const NAIRA = (v: any) => `₦${Number(v ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const day = (v?: string | null) => (v ? new Date(v.length === 10 ? `${v}T00:00:00` : v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-GB", { month: "short" });

const ORDER_TONE: Record<string, string> = {
  received: "border-emerald-500 text-emerald-700 dark:text-emerald-300",
  cancelled: "text-muted-foreground",
};

// ── The tab ───────────────────────────────────────────────────────────────────────────────────────────────

export function ByStore() {
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ["procurement", "by-store"], queryFn: () => api.stores.byStore() });
  const stores: Dict[] = q.data?.stores ?? [];
  const tot: Dict = q.data?.totals ?? {};
  const [only, setOnly] = useState("");
  const delivery = params.get("open");
  const order = params.get("order");
  const setParam = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    setParams(p, { replace: true });
  };
  const shown = only ? stores.filter((s) => s.code === only) : stores;

  return (
    <div className="space-y-4">
      <KpiStrip items={[
        { label: "Stock on the shelves", value: M(tot.stock_value), icon: Boxes, sub: `across ${stores.length} stores, at cost` },
        { label: "Received in 30 days", value: M(tot.received_30d), icon: Truck, sub: `${N(tot.deliveries_30d)} deliveries · ${N(tot.suppliers_90d)} suppliers in 90 days` },
        { label: "Orders open", value: N(tot.open), icon: ClipboardList, tone: tot.overdue ? "danger" : "default", sub: tot.overdue ? `${tot.overdue} overdue` : "none overdue" },
        { label: "Data checks", value: N(tot.flags), icon: ShieldAlert, tone: tot.flags ? "warning" : "success", sub: tot.flags ? "records that look wrong" : "nothing looks wrong" },
      ]} />

      <FlagsPanel onOpen={(ref) => setParam("open", ref)} />

      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant={only ? "outline" : "default"} onClick={() => setOnly("")}>All stores</Button>
        {stores.map((s) => (
          <Button key={s.code} size="sm" variant={only === s.code ? "default" : "outline"} onClick={() => setOnly(s.code)}>
            {s.name}
            {s.flags ? <AlertTriangle className="ml-1.5 h-3.5 w-3.5 text-amber-500" /> : null}
            {s.open ? <Badge variant="secondary" className="ml-1.5 px-1.5 text-[10px]">{s.open}</Badge> : null}
          </Button>
        ))}
      </div>

      {q.isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading the stores...</p> : (
        <div className="grid gap-4 xl:grid-cols-2">
          {shown.map((s) => <StoreCard key={s.code} s={s} onDelivery={(k) => setParam("open", k)} onOrder={(k) => setParam("order", k)} />)}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Click a delivery to see what came in, what it cost, the supplier's invoice and bill, and where it went. Pharmacy deliveries before go-live
        are Hope's goods-received notes. A delivery dated after today is left out of "recent" and shown as a data check instead.
      </p>

      <DeliverySheet refKey={delivery} onClose={() => setParam("open", null)} onOrder={(k) => setParam("order", k)} />
      <OrderSheet orderKey={order} onClose={() => setParam("order", null)} onDelivery={(k) => { setParam("order", null); setParam("open", k); }} />
    </div>
  );
}

// ── One store ─────────────────────────────────────────────────────────────────────────────────────────────

function StoreCard({ s, onDelivery, onOrder }: { s: Dict; onDelivery: (k: string) => void; onOrder: (k: string) => void }) {
  const nav = useNavigate();
  const empty = !s.orders.length && !s.deliveries.length;
  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 border-b bg-muted/30 pb-3">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <Store className="h-4 w-4 text-primary" />{s.name}
            {s.flags ? <Badge variant="outline" className="border-amber-400 text-[10px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mr-1 h-3 w-3" />{s.flags} to check</Badge> : null}
          </CardTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {s.last_delivery ? `Last delivery ${day(s.last_delivery)}` : "Nothing received yet"}
            {s.open ? ` · ${s.open} order${s.open === 1 ? "" : "s"} open` : " · no open orders"}
            {s.overdue ? <span className="text-red-600"> · {s.overdue} overdue</span> : null}
          </p>
        </div>
        <Button size="sm" variant="outline" className="shrink-0 text-xs"
          onClick={() => nav(s.code === "PHARMACY" ? "/hospital/pharmacy/inventory" : `/hospital/stores/${s.code.toLowerCase()}`)}>
          Open store <ArrowRight className="ml-1 h-3 w-3" />
        </Button>
      </CardHeader>
      <CardContent className="space-y-4 pt-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="On the shelf" value={M(s.stock_value)} sub={`${N(s.items)} items`} />
          <Stat label="Received, 30 days" value={M(s.received_30d)} sub={`${N(s.deliveries_30d)} deliveries`} />
          <Stat label="Expires within 90 days" value={s.expiring_value ? M(s.expiring_value) : "—"} tone={s.expiring_value ? "warn" : undefined} />
          <MonthBars months={s.months} />
        </div>
        {empty ? (
          <div className="rounded-md border border-dashed p-5 text-center text-sm text-muted-foreground">
            <PackageOpen className="mx-auto mb-1.5 h-5 w-5 opacity-50" />
            No orders or deliveries yet. They appear here once the store raises a reorder or receives stock.
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <SectionTitle icon={Truck}>Latest deliveries</SectionTitle>
              {s.deliveries.length === 0 ? <p className="text-xs text-muted-foreground">Nothing received yet.</p> : (
                <div className="divide-y rounded-md border">
                  {s.deliveries.map((d: Dict) => (
                    <button key={d.key} onClick={() => onDelivery(d.key)}
                      className="group flex w-full items-start gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/50">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium">{d.supplier || d.first_item}</span>
                          <span className="shrink-0 font-medium tabular-nums">{d.amount ? M(d.amount) : "—"}</span>
                        </div>
                        <div className="truncate text-muted-foreground">
                          {day(d.date)}{d.supplier ? ` · ${d.first_item}${d.lines > 1 ? ` +${d.lines - 1} more` : ""}` : ""}
                        </div>
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {d.ref && d.source === "Hope" && <Chip>{d.ref}</Chip>}
                          {d.invoice_number && <Chip>inv {d.invoice_number}</Chip>}
                          {d.bill_number && <Chip tone="good">bill {d.bill_number}</Chip>}
                          {d.invoice_status === "AWAITING_FINANCE" && <Chip tone="warn">with Finance</Chip>}
                          {d.flagged && <Chip tone="warn"><AlertTriangle className="mr-0.5 h-2.5 w-2.5" />check</Chip>}
                        </div>
                      </div>
                      <ChevronRight className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-40 group-hover:opacity-100" />
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <SectionTitle icon={ClipboardList}>Latest orders</SectionTitle>
              {s.orders.length === 0 ? <p className="text-xs text-muted-foreground">No orders raised yet.</p> : (
                <div className="divide-y rounded-md border">
                  {s.orders.map((o: Dict) => (
                    <button key={o.key} onClick={() => onOrder(o.key)}
                      className="group flex w-full items-start gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/50">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium">{o.item}</span>
                          <Badge variant="outline" className={cn("shrink-0 text-[10px]", o.overdue ? "border-red-400 text-red-600" : ORDER_TONE[o.status] ?? "border-amber-400 text-amber-700 dark:text-amber-300")}>
                            {o.overdue ? "overdue" : o.status_label}
                          </Badge>
                        </div>
                        <div className="truncate text-muted-foreground">
                          {N(o.qty)}{o.unit ? ` ${o.unit}` : ""} · {day(o.date)}{o.supplier ? ` · ${o.supplier}` : ""}
                          {o.urgency && o.urgency !== "routine" ? <span className="text-red-600"> · {o.urgency}</span> : null}
                        </div>
                        {o.status === "received" && (
                          <div className="text-muted-foreground">got {N(o.received_qty)} on {day(o.received_at)}{o.bill_number ? ` · bill ${o.bill_number}` : o.invoice_number ? ` · inv ${o.invoice_number}` : ""}</div>
                        )}
                      </div>
                      <ChevronRight className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-40 group-hover:opacity-100" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "danger" | "good" | "warn" }) {
  return (
    <div className="rounded-md border bg-background px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className={cn("text-sm font-semibold tabular-nums", tone === "danger" && "text-red-600", tone === "good" && "text-emerald-600", tone === "warn" && "text-amber-600")}>{value}</p>
      {sub && <p className="truncate text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

function Chip({ children, tone }: { children: React.ReactNode; tone?: "good" | "warn" }) {
  return (
    <span className={cn("inline-flex items-center rounded border px-1.5 py-px text-[10px] text-muted-foreground",
      tone === "good" && "border-emerald-300 text-emerald-700 dark:text-emerald-300",
      tone === "warn" && "border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300")}>{children}</span>
  );
}

function SectionTitle({ icon: Icon, children }: { icon: any; children: React.ReactNode }) {
  return <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Icon className="h-3.5 w-3.5" />{children}</p>;
}

/** Six months of deliveries by value: one series, one hue, hover for the figure. */
function MonthBars({ months }: { months: Dict[] }) {
  const max = Math.max(...months.map((m) => m.value), 0);
  return (
    <div className="rounded-md border bg-background px-3 py-2">
      <p className="text-[11px] text-muted-foreground">Deliveries, 6 months</p>
      {max <= 0 ? <p className="text-sm font-semibold">—</p> : (
        <div className="mt-1 flex h-10 items-end gap-[2px]" role="img" aria-label={months.map((m) => `${monthLabel(m.month)} ${M(m.value)}`).join(", ")}>
          {months.map((m) => (
            <div key={m.month} className="group relative flex h-full flex-1 flex-col items-center justify-end">
              <div className="w-full rounded-t-[3px] bg-primary/70 transition-colors group-hover:bg-primary" style={{ height: `${Math.max((m.value / max) * 100, m.value ? 4 : 0)}%` }} />
              <span className="pointer-events-none absolute -top-7 z-10 hidden whitespace-nowrap rounded bg-popover px-1.5 py-0.5 text-[10px] shadow group-hover:block">
                {monthLabel(m.month)}: {M(m.value)}
              </span>
            </div>
          ))}
        </div>
      )}
      {max > 0 && <div className="mt-0.5 flex justify-between text-[9px] text-muted-foreground"><span>{monthLabel(months[0].month)}</span><span>{monthLabel(months[months.length - 1].month)}</span></div>}
    </div>
  );
}

// ── Data checks ───────────────────────────────────────────────────────────────────────────────────────────

export function FlagsPanel({ onOpen, compact }: { onOpen?: (ref: string) => void; compact?: boolean }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["data-flags"], queryFn: () => api.dataFlags.list(), staleTime: 60_000 });
  const flags: Dict[] = q.data?.flags ?? [];
  const [open, setOpen] = useState(false);
  const [dismissing, setDismissing] = useState<Dict | null>(null);
  if (!flags.length) return null;
  const show = open ? flags : flags.slice(0, compact ? 3 : 4);
  const go = (f: Dict) => {
    const ref = f.link?.match(/[?&]open=([^&]+)/)?.[1];
    if (ref && onOpen && f.link?.startsWith("/procurement")) onOpen(decodeURIComponent(ref));
    else if (f.link) nav(f.link);
  };
  return (
    <Card className="border-amber-300 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/20">
      <CardContent className="space-y-2 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
            <ShieldAlert className="h-4 w-4" />{flags.length} record{flags.length === 1 ? "" : "s"} to check
          </p>
          <p className="text-xs text-amber-800/80 dark:text-amber-300/80">Found by the system; each clears itself once the record is corrected.</p>
        </div>
        <div className="divide-y divide-amber-200 rounded-md border border-amber-200 bg-background dark:divide-amber-900 dark:border-amber-900">
          {show.map((f) => (
            <div key={f.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2">
              <AlertTriangle className={cn("mt-0.5 h-4 w-4 shrink-0", f.severity === "info" ? "text-sky-500" : "text-amber-500")} />
              <div className="min-w-[12rem] flex-1">
                <p className="text-sm font-medium">{f.title}</p>
                <p className="text-xs text-muted-foreground">{f.message}</p>
              </div>
              <div className="flex shrink-0 gap-1">
                {f.link && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => go(f)}>Show</Button>}
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setDismissing(f)}>Not a problem</Button>
              </div>
            </div>
          ))}
        </div>
        {flags.length > show.length && <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => setOpen(true)}>Show all {flags.length}</Button>}
        {open && flags.length > 4 && <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => setOpen(false)}>Show fewer</Button>}
      </CardContent>
      <DismissSheet flag={dismissing} onClose={() => setDismissing(null)} onDone={() => { void qc.invalidateQueries({ queryKey: ["data-flags"] }); void qc.invalidateQueries({ queryKey: ["procurement"] }); }} />
    </Card>
  );
}

function DismissSheet({ flag, onClose, onDone }: { flag: Dict | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  useEffect(() => { setNote(""); }, [flag?.id]);
  const m = useMutation({
    mutationFn: () => api.dataFlags.dismiss(flag!.id, note),
    onSuccess: () => { toast.success("Marked as not a problem"); onDone(); onClose(); },
    onError: (e: any) => toast.error(e?.message || "Could not dismiss"),
  });
  return (
    <DetailSheet open={!!flag} onOpenChange={(o) => !o && onClose()} title="Not a problem?" icon={CheckCircle2}
      description={flag?.title}
      footer={<><Button variant="ghost" onClick={onClose}>Keep it open</Button>
        <Button disabled={!note.trim() || m.isPending} onClick={() => m.mutate()}>Dismiss</Button></>}>
      <p className="text-sm text-muted-foreground">{flag?.message}</p>
      <p className="text-sm">Say why this is right as it stands. If the record is wrong, correct it instead - the check clears itself.</p>
      <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Checked the pack: the expiry is correct, the supplier replaced it." />
    </DetailSheet>
  );
}

// ── A delivery's story ────────────────────────────────────────────────────────────────────────────────────

export function DeliverySheet({ refKey, onClose, onOrder }: { refKey: string | null; onClose: () => void; onOrder: (k: string) => void }) {
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["procurement", "delivery", refKey], queryFn: () => api.stores.delivery(refKey!), enabled: !!refKey });
  const d: Dict = q.data ?? {};
  const t: Dict = d.totals ?? {};
  const isStore = d.kind === "store_delivery";
  const usedPct = t.qty ? Math.min(100, Math.round(((t.used ?? 0) / t.qty) * 100)) : 0;

  return (
    <DetailSheet open={!!refKey} onOpenChange={(o) => !o && onClose()} size="wide" icon={PackageCheck}
      title={q.isLoading ? "Loading the delivery..." : d.title ?? "Delivery"}
      description={d.store_name ? `${d.store_name} · received ${day(d.date)}${d.source === "Hope" ? " · recorded in Hope" : ""}` : undefined}>
      {q.isError && <p className="text-sm text-red-600">{(q.error as any)?.message || "Could not load this delivery."}</p>}
      {q.data && (
        <>
          {(d.flags ?? []).length > 0 && (
            <div className="space-y-1.5 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
              {d.flags.map((f: Dict) => (
                <div key={f.id} className="flex gap-2 text-sm">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                  <div><p className="font-medium">{f.title}</p><p className="text-xs text-muted-foreground">{f.message}</p></div>
                </div>
              ))}
            </div>
          )}

          {/* 1. The money */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Cost of the delivery" value={NAIRA(t.cost)} sub={`${N(t.qty)} units`} />
            <Stat label={isStore ? "Used so far, at cost" : "Dispensed, at cost"} value={NAIRA(t.used_cost)} sub={`${N(t.used)} units`} />
            {!isStore && <Stat label="Charged to patients" value={NAIRA(t.revenue)} sub={`${N(t.patients)} patients`} />}
            {!isStore && <Stat label="Margin so far" value={NAIRA(t.margin)} tone={(t.margin ?? 0) < 0 ? "danger" : "good"}
              sub={t.used_cost ? `${Math.round(((t.margin ?? 0) / t.used_cost) * 100)}% on cost` : undefined} />}
            {isStore && <Stat label="Lost (expired, damaged, returned)" value={N(t.lost)} tone={t.lost ? "danger" : undefined} />}
            <Stat label="Not yet used" value={NAIRA(t.left_cost)} sub={isStore ? "still on the shelf" : "at cost"} />
          </div>
          <div>
            <div className="mb-1 flex justify-between text-xs text-muted-foreground">
              <span>{usedPct}% of the delivery {isStore ? "used" : "dispensed"}{t.first_out ? ` · first out ${day(t.first_out)}, last ${day(t.last_out)}` : ""}</span>
              <span>{N(t.used)} of {N(t.qty)}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${usedPct}%` }} /></div>
          </div>

          {/* 2. Supplier, invoice, bill */}
          <div className="grid gap-3 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><Truck className="h-4 w-4 text-primary" />Supplier</CardTitle></CardHeader>
              <CardContent className="space-y-1 text-sm">
                {d.supplier ? (
                  <>
                    <p className="font-medium">{d.supplier.name}</p>
                    <p className="text-xs text-muted-foreground">{[d.supplier.contact_name, d.supplier.phone, d.supplier.payment_terms].filter(Boolean).join(" · ") || "no contact recorded"}</p>
                    {d.supplier.on_file ? (
                      <p className="text-xs">{N(d.supplier.deliveries_12m)} deliveries, {M(d.supplier.spend_12m)} in the 12 months to this one
                        {d.supplier.owed ? <> · we owe <span className={d.supplier.overdue ? "text-red-600" : ""}>{M(d.supplier.owed)}</span></> : null}</p>
                    ) : <p className="text-xs text-amber-700">Not on the supplier list yet.</p>}
                    <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => nav("/procurement?tab=suppliers")}>All suppliers</Button>
                  </>
                ) : <p className="text-xs text-muted-foreground">No supplier recorded.</p>}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><Wallet className="h-4 w-4 text-primary" />Invoice and payment</CardTitle></CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  {d.invoice_number && <span>Invoice <b>{d.invoice_number}</b></span>}
                  {d.grn_number && <span>GRN <b>{d.grn_number}</b></span>}
                  {d.po_number && <span>PO <b>{d.po_number}</b></span>}
                  {d.received_by && <span>Received by <b>{d.received_by}</b></span>}
                </div>
                {d.bill ? (
                  <div className="rounded-md border p-2 text-xs">
                    <p>Supplier bill <b>{d.bill.bill_number}</b> · {String(d.bill.status).replace(/_/g, " ").toLowerCase()}</p>
                    <p className="text-muted-foreground">{NAIRA(d.bill.total)} · paid {NAIRA(d.bill.paid)} · {d.bill.balance ? `${NAIRA(d.bill.balance)} due ${day(d.bill.due_date)}` : "settled"}</p>
                    <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => nav("/finance/books/purchases")}>Open in Purchases & Payables</Button>
                  </div>
                ) : d.invoice ? (
                  <div className="rounded-md border border-amber-300 p-2 text-xs">
                    <p>Invoice saved for Finance{d.invoice.amount ? ` · ${NAIRA(d.invoice.amount)}` : ""}</p>
                    {d.invoice.note && <p className="text-muted-foreground">{d.invoice.note}</p>}
                    <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => nav("/finance/books/purchases?tab=stores")}>Purchases & Payables › From the stores</Button>
                  </div>
                ) : null}
                {d.invoice?.files?.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {d.invoice.files.map((f: Dict) => (
                      <Button key={f.id} size="sm" variant="outline" className="h-7 text-xs" onClick={() => api.hospital.supplierInvoices.open(d.invoice.id, f.id)}>
                        <FileText className="mr-1 h-3 w-3" />{f.filename}
                      </Button>
                    ))}
                  </div>
                ) : null}
                {d.books_note && <p className="flex gap-1.5 text-xs text-muted-foreground"><Info className="mt-0.5 h-3 w-3 shrink-0" />{d.books_note}</p>}
                {d.reorder && <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => onOrder(`store/${d.reorder.id}`)}>From reorder #{d.reorder.id}</Button>}
              </CardContent>
            </Card>
          </div>

          {/* 3. What came in */}
          <div>
            <SectionTitle icon={Boxes}>What came in</SectionTitle>
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Item</TableHead><TableHead>Batch · expiry</TableHead><TableHead className="text-right">Qty</TableHead>
                  <TableHead className="text-right">Unit cost</TableHead><TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">{isStore ? "Used" : "Dispensed"}</TableHead><TableHead className="text-right">Left</TableHead>
                  {!isStore && <TableHead className="text-right">Patients</TableHead>}
                </TableRow></TableHeader>
                <TableBody>
                  {(d.lines ?? []).map((l: Dict, i: number) => (
                    <TableRow key={i}>
                      <TableCell><div className="font-medium">{l.item}</div><div className="text-xs text-muted-foreground">{l.code}</div></TableCell>
                      <TableCell className="text-xs">{l.batch_number ?? "—"}
                        <div className={l.expired_on_arrival ? "font-medium text-red-600" : "text-muted-foreground"}>
                          {l.expiry_date ? `exp ${day(l.expiry_date)}` : "no expiry"}{l.expired_on_arrival ? " - expired on arrival" : ""}</div></TableCell>
                      <TableCell className="text-right tabular-nums">{N(l.quantity)}</TableCell>
                      <TableCell className="text-right tabular-nums">{NAIRA(l.unit_cost)}</TableCell>
                      <TableCell className="text-right tabular-nums">{NAIRA(l.amount)}</TableCell>
                      <TableCell className="text-right tabular-nums">{N(l.used)}{l.first_out ? <div className="text-[11px] text-muted-foreground">{day(l.first_out)} - {day(l.last_out)}</div> : null}</TableCell>
                      <TableCell className="text-right tabular-nums">{N(l.left)}</TableCell>
                      {!isStore && <TableCell className="text-right tabular-nums">{N(l.patients)}</TableCell>}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>

          {/* 4. Where it went */}
          {isStore ? <StoreUse d={d} /> : <WhereItWent d={d} onPatient={(mrn) => nav(`/hospital/patients/${encodeURIComponent(mrn)}`)} />}
        </>
      )}
    </DetailSheet>
  );
}

function ShareBars({ rows, label, value, sub }: { rows: Dict[]; label: (r: Dict) => string; value: (r: Dict) => number; sub: (r: Dict) => string }) {
  const total = rows.reduce((a, r) => a + value(r), 0) || 1;
  return (
    <div className="space-y-2">
      {rows.map((r, i) => {
        const pct = Math.round((value(r) / total) * 100);
        return (
          <div key={i} className="group" title={`${label(r)}: ${sub(r)}`}>
            <div className="flex justify-between gap-2 text-xs"><span className="font-medium">{label(r)}</span><span className="tabular-nums text-muted-foreground">{pct}%</span></div>
            <div className="mt-0.5 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary/80 group-hover:bg-primary" style={{ width: `${Math.max(pct, 1)}%` }} /></div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{sub(r)}</p>
          </div>
        );
      })}
    </div>
  );
}

function WhereItWent({ d, onPatient }: { d: Dict; onPatient: (mrn: string) => void }) {
  const t: Dict = d.totals ?? {};
  const [payer, setPayer] = useState("");
  const pts: Dict[] = useMemo(() => (d.patients ?? []).filter((p: Dict) => !payer || p.payer_type === payer), [d, payer]);
  if (!t.dispensings) {
    return (
      <div className="rounded-md border border-dashed p-5 text-center text-sm text-muted-foreground">
        <Users className="mx-auto mb-1.5 h-5 w-5 opacity-50" />
        None of this delivery has been dispensed yet{d.source === "Hope" ? " (Hope's dispensing records run to 1 Dec 2026)" : ""}.
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <SectionTitle icon={Users}>Where it went</SectionTitle>
      <p className="flex gap-1.5 text-xs text-muted-foreground">
        <Info className="mt-0.5 h-3 w-3 shrink-0" />
        {d.trace === "exact"
          ? "Exact: every dispensing records the batch it came from."
          : "Estimated: Hope did not record which delivery each dispensing came from, so this shows the first units of each drug dispensed after this delivery arrived, up to the quantity delivered (first in, first out)."}
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        <Card className="md:col-span-2">
          <CardHeader className="pb-2"><CardTitle className="text-sm">By payer: what it cost us and what we charged</CardTitle></CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Payer</TableHead><TableHead className="text-right">Units</TableHead><TableHead className="text-right">Patients</TableHead>
                  <TableHead className="text-right">Cost</TableHead><TableHead className="text-right">Charged</TableHead><TableHead className="text-right">Margin</TableHead><TableHead className="w-[28%]">Share of cost</TableHead></TableRow></TableHeader>
                <TableBody>
                  {(d.by_payer ?? []).map((r: Dict) => {
                    const margin = r.revenue - r.cost;
                    const share = t.used_cost ? Math.round((r.cost / t.used_cost) * 100) : 0;
                    return (
                      <TableRow key={r.payer_type} className={cn("cursor-pointer", payer === r.payer_type && "bg-muted/60")} onClick={() => setPayer(payer === r.payer_type ? "" : r.payer_type)}>
                        <TableCell className="font-medium">{r.label}</TableCell>
                        <TableCell className="text-right tabular-nums">{N(r.qty)}</TableCell>
                        <TableCell className="text-right tabular-nums">{N(r.patients)}</TableCell>
                        <TableCell className="text-right tabular-nums">{NAIRA(r.cost)}</TableCell>
                        <TableCell className="text-right tabular-nums">{NAIRA(r.revenue)}</TableCell>
                        <TableCell className={cn("text-right tabular-nums", margin < 0 ? "text-red-600" : "text-emerald-600")}>{NAIRA(margin)}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2" title={`${r.label}: ${share}% of the cost dispensed`}>
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary/80" style={{ width: `${Math.max(share, 1)}%` }} /></div>
                            <span className="w-8 text-right text-[11px] tabular-nums text-muted-foreground">{share}%</span>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">Click a payer to see only its patients below. Cost is this delivery's unit cost; charged is the price on each dispensing.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">By department</CardTitle></CardHeader>
          <CardContent>
            <ShareBars rows={d.by_department ?? []} label={(r) => r.department} value={(r) => r.cost}
              sub={(r) => `${N(r.qty)} units · ${NAIRA(r.cost)} at cost`} />
            {(d.by_month ?? []).length > 1 && (
              <div className="mt-4">
                <p className="mb-1 text-[11px] text-muted-foreground">Units dispensed by month</p>
                <ShareBars rows={d.by_month} label={(r) => new Date(`${r.month}-01T00:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}
                  value={(r) => r.qty} sub={(r) => `${N(r.qty)} units`} />
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      <div>
        <p className="mb-1.5 text-xs text-muted-foreground">
          {payer ? `${pts.length} dispensings to ${d.by_payer.find((r: Dict) => r.payer_type === payer)?.label} patients` : `The latest ${pts.length} of ${N(t.dispensings)} dispensings`}
          {!payer && d.patients_more ? ` (${N(d.patients_more)} earlier ones not listed)` : ""}. Click a patient to open their record.
        </p>
        <div className="max-h-[420px] overflow-auto rounded-md border">
          <Table>
            <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Patient</TableHead><TableHead>Drug</TableHead><TableHead className="text-right">Qty</TableHead>
              <TableHead>Payer</TableHead><TableHead className="text-right">Cost</TableHead><TableHead className="text-right">Charged</TableHead></TableRow></TableHeader>
            <TableBody>
              {pts.map((p, i) => (
                <TableRow key={i} className={p.mrn ? "cursor-pointer hover:bg-muted/50" : ""} onClick={() => p.mrn && onPatient(p.mrn)}>
                  <TableCell className="whitespace-nowrap text-xs">{day(p.date)}</TableCell>
                  <TableCell><div className="text-sm font-medium">{p.patient}</div><div className="text-[11px] text-muted-foreground"><Mrn v={p.mrn} /></div></TableCell>
                  <TableCell className="text-xs">{p.drug}</TableCell>
                  <TableCell className="text-right tabular-nums">{N(p.qty)}</TableCell>
                  <TableCell className="text-xs">{p.payer_label}{p.payer && p.payer !== p.payer_label ? <div className="text-[11px] text-muted-foreground">{p.payer}</div> : null}</TableCell>
                  <TableCell className="text-right tabular-nums">{NAIRA(p.cost)}</TableCell>
                  <TableCell className="text-right tabular-nums">{NAIRA(p.revenue)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}

function StoreUse({ d }: { d: Dict }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">What it was used for</CardTitle></CardHeader>
        <CardContent>
          {(d.uses ?? []).length ? <ShareBars rows={d.uses} label={(r) => r.reason} value={(r) => r.qty} sub={(r) => `${N(r.qty)} used · ${NAIRA(r.cost)} at cost`} />
            : <p className="text-xs text-muted-foreground">Nothing has been used from this delivery yet.</p>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Every move since it arrived</CardTitle></CardHeader>
        <CardContent>
          {(d.moves ?? []).length === 0 ? <p className="text-xs text-muted-foreground">No moves yet.</p> : (
            <ol className="space-y-2 border-l pl-4">
              {d.moves.map((m: Dict) => (
                <li key={m.id} className="relative text-xs">
                  <CircleDot className="absolute -left-[22px] top-0.5 h-3 w-3 bg-background text-primary" />
                  <p className="font-medium">{String(m.move_type).replace(/_/g, " ").toLowerCase()} · {N(Math.abs(m.quantity))} <span className="font-normal text-muted-foreground">(left {N(m.quantity_after)})</span></p>
                  <p className="text-muted-foreground">{day(m.created_at)}{m.created_by ? ` · ${m.created_by}` : ""}{m.reason ? ` · ${m.reason}` : ""}</p>
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ── An order's story ──────────────────────────────────────────────────────────────────────────────────────

function OrderSheet({ orderKey, onClose, onDelivery }: { orderKey: string | null; onClose: () => void; onDelivery: (k: string) => void }) {
  const q = useQuery({ queryKey: ["procurement", "order-story", orderKey], queryFn: () => api.stores.orderStory(orderKey!), enabled: !!orderKey });
  const o: Dict = q.data ?? {};
  return (
    <DetailSheet open={!!orderKey} onOpenChange={(v) => !v && onClose()} icon={ClipboardList}
      title={q.isLoading ? "Loading the order..." : `Order #${o.id ?? ""}: ${o.item ?? ""}`}
      description={o.store_name ?? (o.store === "PHARMACY" ? "Pharmacy" : undefined)}>
      {q.isError && <p className="text-sm text-red-600">{(q.error as any)?.message || "Could not load this order."}</p>}
      {q.data && (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Quantity" value={N(o.qty)} />
            <Stat label="Status" value={o.overdue ? "Overdue" : String(o.status).replace(/_/g, " ")} tone={o.overdue ? "danger" : o.status === "received" ? "good" : undefined} />
            <Stat label="Supplier" value={o.supplier ?? "—"} />
          </div>
          <ol className="space-y-3 border-l pl-5">
            {(o.steps ?? []).map((s: Dict, i: number) => (
              <li key={i} className="relative">
                <span className={cn("absolute -left-[27px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 bg-background",
                  s.at ? "border-primary" : "border-muted-foreground/30")}>{s.at && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}</span>
                <p className={cn("text-sm font-medium", !s.at && "text-muted-foreground")}>{s.step}</p>
                <p className="text-xs text-muted-foreground">{s.at ? day(s.at) : "not yet"}{s.by ? ` · ${s.by}` : ""}{s.note ? ` · ${s.note}` : ""}</p>
              </li>
            ))}
          </ol>
          {o.notes && <p className="rounded-md bg-muted/50 p-2 text-xs">{o.notes}</p>}
          {o.delivery_ref && <Button variant="outline" onClick={() => onDelivery(o.delivery_ref)}><PackageCheck className="mr-1.5 h-4 w-4" />Open the delivery</Button>}
        </>
      )}
    </DetailSheet>
  );
}

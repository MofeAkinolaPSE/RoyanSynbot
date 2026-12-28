import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Boxes, Loader2, Truck, Wand2
} from "lucide-react";
import { api } from "@/lib/api-client";
import { StockKindChoice, SupplierInvoiceFields, afterReceive, askIfRepeat, emptyInvoice, invoicePayload, invoiceReady, type InvoiceState } from "@/components/stores/SupplierInvoiceFields";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/hooks/use-toast";
import { RiskTierBadge, DetailRow } from "@/components/pharmacy/pharmacy-shared";
import { BatchTable } from "@/components/pharmacy/BatchTable";
import { BatchEditDialog } from "@/components/pharmacy/BatchEditDialog";
import { BatchTakeOutDialog } from "@/components/pharmacy/BatchTakeOutDialog";
import { BinCard } from "@/components/pharmacy/BinCard";
import { DispensingTrendChart } from "@/components/pharmacy/DispensingTrendChart";
import { PANEL_WIDTH } from "@/components/shared/panel-shared";
import { cn } from "@/lib/utils";
import { DrugPrice, useSetDrugPrice } from "@/components/pharmacy/DrugPrice";
import { PriceHistory, ShelfPrices } from "@/components/pharmacy/ShelfPrices";
import { DrugDetailsDialog } from "@/components/pharmacy/DrugDetailsDialog";

const INVENTORY_WRITE_ROLES = ["pharmacist", "admin"];

const emptyReceiveForm = { batch_number: "", quantity_received: "", unit_cost: "", selling_price: "", supplier: "", location: "", expiry_date: "", manufacture_date: "" };

export function InventoryDrugPanel({ formularyId, onClose, onReorder, initialTab }: {
  formularyId: number;
  onClose: () => void;
  onReorder: (formularyId: number, drugName: string, suggestedQty?: number | null) => void;
  /** Open straight to a tab, e.g. "receive" for a one-click Refill. */
  initialTab?: string;
}) {
  const { roles, isPharmTech } = useAuth();
  const canWrite = roles.some(r => INVENTORY_WRITE_ROLES.includes(r) || r === "admin");
  const { toast } = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState(initialTab ?? "detail");
  const [receiveForm, setReceiveForm] = useState({ ...emptyReceiveForm });
  const [invoice, setInvoice] = useState<InvoiceState>(emptyInvoice); // item 6.1: the supplier's invoice with the delivery
  const [adjustingId, setAdjustingId] = useState<number | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editBatch, setEditBatch] = useState<any | null>(null);
  const [takeOut, setTakeOut] = useState<any | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["inventory-drug", formularyId],
    queryFn: () => api.hospital.pharmacy.inventory.drug(formularyId),
    refetchInterval: 20_000,
  });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["inventory-drug", formularyId] });
    void qc.invalidateQueries({ queryKey: ["inventory-cards"] });
    void qc.invalidateQueries({ queryKey: ["inventory-summary"] });
    void qc.invalidateQueries({ queryKey: ["consumables"] });
    void qc.invalidateQueries({ queryKey: ["expired-batches"] });
    void qc.invalidateQueries({ queryKey: ["procurement"] });   // receiving closes the open stock order
  };

  // Prefill from the last delivery: "if they say it's amoxiclav, you can just
  // type a-m-o and the rest comes in." Fetched only when the tab is open so the
  // panel does not pay for it on every drug.
  const { data: suggestion } = useQuery({
    queryKey: ["restock-suggestion", formularyId],
    queryFn: () => api.hospital.pharmacy.inventory.restockSuggestion(formularyId),
    enabled: tab === "receive",
  });

  const applySuggestion = () => {
    const sg = suggestion?.suggested ?? {};
    setReceiveForm((f) => ({
      ...f,
      // batch_number is deliberately NOT prefilled — two deliveries sharing a
      // batch number cannot be told apart on a recall.
      quantity_received: sg.quantity != null ? String(sg.quantity) : f.quantity_received,
      unit_cost: sg.unit_cost != null ? String(sg.unit_cost) : f.unit_cost,
      supplier: sg.supplier ?? f.supplier,
      location: sg.location ?? f.location,
      expiry_date: sg.expiry_date ?? f.expiry_date,
    }));
    if (sg.supplier) setInvoice((v) => (v.supplier_name ? v : { ...v, supplier_name: sg.supplier }));
  };

  const receiveMut = useMutation({
    mutationFn: () => askIfRepeat((repeat_ok) => api.hospital.pharmacy.inventory.receiveBatch(formularyId, {
      repeat_ok,
      batch_number: receiveForm.batch_number,
      quantity_received: Number(receiveForm.quantity_received),
      unit_cost: receiveForm.unit_cost ? Number(receiveForm.unit_cost) : undefined,
      location: receiveForm.location || undefined,
      expiry_date: receiveForm.expiry_date || undefined,
      selling_price: Number(receiveForm.selling_price) || undefined,
      manufacture_date: receiveForm.manufacture_date || undefined,
      ...invoicePayload(invoice),
    })),
    onSuccess: async (r: any) => {
      toast({ title: "Batch received" });
      await afterReceive(r, invoice.file, (title, description, bad) => toast({ title, description, variant: bad ? "destructive" : undefined }));
      setReceiveForm({ ...emptyReceiveForm });
      setInvoice(emptyInvoice());
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Failed to receive batch", description: e.message, variant: "destructive" }),
  });

  const adjustMut = useMutation({
    mutationFn: ({ batchId, adjustment, reason }: { batchId: number; adjustment: number; reason: string }) =>
      api.hospital.pharmacy.inventory.adjustBatch(batchId, { adjustment, reason }),
    onMutate: ({ batchId }) => setAdjustingId(batchId),
    onSuccess: () => { toast({ title: "Batch adjusted" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Adjustment failed", description: e.message, variant: "destructive" }),
    onSettled: () => setAdjustingId(null),
  });

  const formulary = data?.formulary;
  // Only stock that can actually be dispensed. Expired and emptied batches are
  // returned separately and shown behind a toggle: this panel opened on 112
  // rows for Clarithromycin, 111 of them long-empty, with the one batch holding
  // 285 units at the very bottom.
  const batches = data?.batches ?? [];
  const historical = data?.historical_batches ?? [];
  const historicalCount = Number(data?.historical_batch_count ?? 0);
  const [showHistory, setShowHistory] = useState(false);

  // Migrated per-batch pricing — the only place actual margin is visible, since
  // royan_inventory_batches carries a single unit_cost and no retail price.
  const { data: ratesData, isLoading: ratesLoading } = useQuery({
    queryKey: ["inventory-drug-rates", formularyId],
    queryFn: () => api.hospital.pharmacy.inventory.drugRates(formularyId),
    enabled: tab === "pricing",
    staleTime: 300_000,
  });
  // a price set in Roy has no batch: it belongs to Price changes, not to the old software's list
  const allRates: any[] = (ratesData?.rates ?? []).filter((r: any) => r.batch_number || r.expiry_date || r.purchase_price != null || !r.is_active);
  const inDate = allRates.filter((r) => !r.expiry_date || new Date(r.expiry_date) >= new Date());
  const [oldPrices, setOldPrices] = useState(false);
  const [hopePrices, setHopePrices] = useState(false);
  const rates = oldPrices ? allRates : inDate;
  const risk = data?.risk;
  const demand = data?.demand ?? { current_window_qty: 0, prior_window_qty: 0, direction: "stable", confidence: "no_recent_demand" };
  const drugName = formulary?.generic_name || formulary?.brand_name || formulary?.code || "Drug";
  // the dearest unit on the shelf: a price under it loses money on every sale
  const shelfCost = Math.max(0, ...batches.filter((b: any) => !b.is_free).map((b: any) => Number(b.unit_cost) || 0)) || null;
  const setPrice = useSetDrugPrice(formularyId, drugName, shelfCost);
  const canPrice = canWrite && !isPharmTech;
  const priceBox = <DrugPrice formularyId={formularyId} name={drugName} price={data?.selling_price ?? null} cost={shelfCost} unit={formulary?.unit} canEdit={canPrice} />;

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className={cn(PANEL_WIDTH.default, "overflow-y-auto p-0 flex flex-col")} side="right">
        {isLoading && !data ? (
          <div className="p-5 space-y-3">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : !formulary ? (
          <div className="p-5 text-sm text-muted-foreground">Drug not found.</div>
        ) : (
          <>
            <SheetHeader className="px-5 pt-5 pb-4 border-b shrink-0">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <Boxes className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <SheetTitle className="text-base leading-tight">{drugName}</SheetTitle>
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    {formulary.code && <Badge variant="outline" className="text-xs font-mono">{formulary.code}</Badge>}
                    {risk && <RiskTierBadge tier={risk.tier} />}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {[formulary.form, formulary.strength, formulary.category].filter(Boolean).join(" · ")}
                  </p>
                </div>
              </div>
            </SheetHeader>

            <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col min-h-0">
              <TabsList className="mx-5 mt-3 bg-muted border border-border shrink-0 flex-wrap h-auto">
                <TabsTrigger value="detail">Detail</TabsTrigger>
                <TabsTrigger value="batches">Stock ({batches.length})</TabsTrigger>
                <TabsTrigger value="pricing">Price</TabsTrigger>
                <TabsTrigger value="trend">Trend</TabsTrigger>
                <TabsTrigger value="bincard">Bin card</TabsTrigger>
                {canWrite && <TabsTrigger value="receive">Receive Stock</TabsTrigger>}
              </TabsList>

              <div className="flex-1 overflow-y-auto px-5 py-4">
                <BatchEditDialog batch={editBatch} onClose={() => setEditBatch(null)} />
                <BatchTakeOutDialog batch={takeOut} onClose={() => setTakeOut(null)} />
                {/* ── Detail ── */}
                <TabsContent value="detail" className="mt-0 space-y-3">
                  {priceBox}
                  <section className="rounded-md border p-3 text-sm flex items-center justify-between">
                    <div>
                      <p className="text-xs text-muted-foreground">Total On Hand</p>
                      <p className="font-semibold text-lg tabular-nums">{data?.total_qty_on_hand ?? 0}</p>
                    </div>
                    {risk?.recommended_reorder_qty ? (
                      <Button size="sm" variant="outline" className="gap-1.5 border-amber-400/40 text-amber-500 hover:bg-amber-500/10"
                        onClick={() => onReorder(formularyId, drugName, risk.recommended_reorder_qty)}>
                        <Truck className="h-3.5 w-3.5" /> Reorder {risk.recommended_reorder_qty}
                      </Button>
                    ) : null}
                  </section>

                  {/* every batch on the shelf with its expiry, changed right here (pharmacy, 28 Dec 2026: they could not find it) */}
                  <section className="rounded-md border p-3" data-tour-id="drug-expiry-dates">
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Expiry dates</p>
                    {batches.length === 0 ? <p className="text-xs text-muted-foreground">No stock on the shelf.</p> : (
                      <div className="divide-y">
                        {[...batches].sort((a: any, b: any) => String(a.expiry_date ?? "9999").localeCompare(String(b.expiry_date ?? "9999"))).map((b: any) => {
                          const days = b.expiry_date ? Math.floor((new Date(b.expiry_date).getTime() - Date.now()) / 86_400_000) : null;
                          return (
                            <div key={b.id} className="flex items-center gap-2 py-1.5 text-sm">
                              <span className="min-w-0 flex-1">
                                <span className="font-mono text-xs">{b.batch_number || "No batch number"}</span>
                                <span className="ml-2 text-xs text-muted-foreground tabular-nums">{Number(b.quantity_on_hand ?? 0)} on hand</span>
                              </span>
                              <span className={cn("text-xs font-medium tabular-nums", days == null ? "text-amber-700 dark:text-amber-400"
                                : days < 0 ? "text-red-600" : days <= 90 ? "text-amber-700 dark:text-amber-400" : "")}>
                                {b.expiry_date ? `exp ${String(b.expiry_date).slice(0, 10)}` : "No expiry date"}
                              </span>
                              {canWrite && (
                                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setEditBatch(b)}>Change expiry</Button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  <section className="rounded-md border p-3 space-y-1">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1">Why this tier</p>
                    <DetailRow label="Risk tier" value={risk?.tier} />
                    <DetailRow label="Stock coverage" value={risk?.stock_coverage_days != null ? `${risk.stock_coverage_days} days` : "No demand signal"} />
                    <DetailRow label="Lead time" value={formulary.lead_time_days ? `${formulary.lead_time_days} days` : "Default (14 days)"} />
                    <DetailRow label="Safety stock" value={formulary.safety_stock_days ? `${formulary.safety_stock_days} days` : "Default (7 days)"} />
                    <DetailRow label="Predicted stockout" value={risk?.predicted_stockout_date} />
                    <DetailRow label="Manual reorder floor" value={formulary.reorder_level != null ? String(formulary.reorder_level) : null} />
                  </section>

                  <section className="rounded-md border p-3 space-y-1">
                    <DetailRow label="Category" value={formulary.category} />
                    <DetailRow label="Drug class" value={formulary.drug_class} />
                    <DetailRow label="Unit" value={formulary.unit} />
                    <DetailRow label="Requires prescription" value={formulary.requires_prescription ? "Yes" : "No"} />
                    <DetailRow label="Controlled substance" value={formulary.is_controlled ? "Yes" : "No"} />
                    {canWrite && !isPharmTech && (
                      <Button size="sm" variant="outline" className="mt-2 w-full" onClick={() => setEditOpen(true)}>Edit drug details (name, form, unit…)</Button>
                    )}
                  </section>
                  <DrugDetailsDialog drug={formulary?.id ? formulary : null} open={editOpen} onOpenChange={setEditOpen}
                    onSaved={() => { void qc.invalidateQueries(); }} />
                </TabsContent>

                {/* ── Batches ── */}
                <TabsContent value="batches" className="mt-0 space-y-2">
                  {canWrite && <Button size="sm" className="gap-1.5" onClick={() => setTab("receive")}><Boxes className="h-4 w-4" /> Receive more</Button>}
                  {batches.length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      No dispensable stock. Any quantity this drug had has been used
                      or has expired — use Receive Stock to bring more in.
                    </p>
                  ) : (
                    <BatchTable
                      batches={batches}
                      adjustingId={adjustingId}
                      onEdit={canWrite ? setEditBatch : undefined}
                      onTakeOut={canWrite ? setTakeOut : undefined}
                      onAdjust={(batch, adjustment, reason) => adjustMut.mutate({ batchId: batch.id, adjustment, reason })}
                    />
                  )}

                  {historicalCount > 0 && (
                    <div className="pt-1">
                      <button
                        onClick={() => setShowHistory((v) => !v)}
                        className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                      >
                        {showHistory ? "Hide" : "Show"} {historicalCount} past batch
                        {historicalCount === 1 ? "" : "es"} (used up or expired)
                      </button>
                      {showHistory && (
                        <div className="mt-2 opacity-70">
                          <BatchTable batches={historical} adjustingId={null} onAdjust={() => {}} onEdit={canWrite ? setEditBatch : undefined} onTakeOut={canWrite ? setTakeOut : undefined} />
                        </div>
                      )}
                    </div>
                  )}
                </TabsContent>

                {/* ── Pricing (migrated per-batch rates) ── */}
                <TabsContent value="pricing" className="mt-0 space-y-2">
                  {priceBox}
                  <ShelfPrices name={drugName} batches={batches} price={data?.selling_price ?? null} canEdit={canPrice} />
                  <PriceHistory formularyId={formularyId} />
                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setHopePrices((v) => !v)}>{hopePrices ? "Hide" : "Show"} the prices from the old software</Button>
                  {!hopePrices ? null : ratesLoading ? (
                    <p className="text-xs text-muted-foreground">Loading…</p>
                  ) : allRates.length === 0 ? (
                    <p className="text-xs italic text-muted-foreground">
                      No historical pricing for this drug.
                    </p>
                  ) : (
                    <>
                      <p className="text-xs text-muted-foreground">
                        What one sold for on the old software, for reference. They do not change what is charged now, unless you press Use this price.
                        {rates.length === 0 && " None of them is still in date."}
                      </p>
                      <div className="overflow-x-auto rounded-md border">
                        <table className="w-full text-xs">
                          <thead className="bg-muted/40">
                            <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                              <th className="px-2 py-1.5">Batch</th>
                              <th className="px-2 py-1.5 text-right">Cost</th>
                              <th className="px-2 py-1.5 text-right">Price</th>
                              <th className="px-2 py-1.5">Expiry</th>
                              {canPrice && <th className="w-[1%]" />}
                            </tr>
                          </thead>
                          <tbody>
                            {rates.map((r: any) => {
                              const expired = r.expiry_date && new Date(r.expiry_date) < new Date();
                              return (
                                <tr key={r.id} className="border-t">
                                  <td className="px-2 py-1.5 font-mono">{r.batch_number}</td>
                                  <td className="px-2 py-1.5 text-right tabular-nums">
                                    {r.purchase_price != null ? `₦${Number(r.purchase_price).toLocaleString()}` : "—"}
                                  </td>
                                  <td className="px-2 py-1.5 text-right tabular-nums">
                                    {r.mrp != null ? `₦${Number(r.mrp).toLocaleString()}` : "—"}
                                  </td>
                                  <td className={`px-2 py-1.5 ${expired ? "text-red-600" : "text-muted-foreground"}`}>
                                    {r.expiry_date ?? "—"}
                                    {expired && <span className="ml-1 text-xs">expired</span>}
                                  </td>
                                  {canPrice && (
                                    <td className="px-2 py-1">
                                      {Number(r.mrp) > 0 && (Number(r.mrp) === Number(data?.selling_price)
                                        ? <span className="whitespace-nowrap text-xs text-muted-foreground">In use</span>
                                        : <Button size="sm" variant="outline" className="h-7 whitespace-nowrap px-2 text-xs" disabled={setPrice.isPending}
                                            onClick={() => setPrice.mutate(Number(r.mrp))}>Use this price</Button>)}
                                    </td>
                                  )}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {allRates.length > inDate.length && (
                        <button className="text-xs text-muted-foreground hover:text-foreground hover:underline" onClick={() => setOldPrices((v) => !v)}>
                          {oldPrices ? "Hide" : "Show"} {allRates.length - inDate.length} from expired batches
                        </button>
                      )}
                    </>
                  )}
                </TabsContent>

                {/* ── Trend ── */}
                <TabsContent value="trend" className="mt-0">
                  <DispensingTrendChart events={data?.recent_dispensing ?? []} demand={demand} />
                </TabsContent>

                {/* ── Bin card (shared component, same data as Roy Books › Stock) ── */}
                <TabsContent value="bincard" className="mt-0">
                  <BinCard formularyId={formularyId} />
                </TabsContent>

                {/* ── Receive Stock ── */}
                {canWrite && (
                  <TabsContent value="receive" className="mt-0 space-y-3">
                    <StockKindChoice free={!!invoice.free}
                      onChange={(free) => setInvoice((v) => ({ ...v, free, ...(free ? { number: "", amount: "" } : {}) }))} />
                    {suggestion?.based_on && (
                      <div className="rounded-md border bg-muted/40 p-2.5 text-xs">
                        <p className="font-medium">Last delivery</p>
                        <p className="mt-0.5 text-muted-foreground">
                          {[
                            suggestion.based_on.last_received_at
                              ? new Date(suggestion.based_on.last_received_at).toLocaleDateString()
                              : null,
                            suggestion.suggested?.supplier,
                            suggestion.suggested?.unit_cost != null
                              ? `₦${Number(suggestion.suggested.unit_cost).toLocaleString()} each`
                              : null,
                          ].filter(Boolean).join(" · ") || "no details recorded"}
                        </p>
                        {suggestion.based_on.observed_shelf_life_days > 0 && (
                          <p className="mt-0.5 text-muted-foreground">
                            Shelf life was {suggestion.based_on.observed_shelf_life_days} days, so
                            the suggested expiry is {suggestion.suggested?.expiry_date} — moved
                            forward from the last date rather than copied.
                          </p>
                        )}
                        <Button
                          size="sm" variant="outline"
                          className="mt-1.5 h-7 gap-1 px-2 text-xs"
                          onClick={applySuggestion}
                        >
                          <Wand2 className="h-3 w-3" /> Fill from last delivery
                        </Button>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="col-span-2 space-y-1">
                        <Label className="text-xs">Batch Number *</Label>
                        <Input value={receiveForm.batch_number} onChange={e => setReceiveForm(f => ({ ...f, batch_number: e.target.value }))} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Quantity Received *</Label>
                        <Input type="number" value={receiveForm.quantity_received} onChange={e => setReceiveForm(f => ({ ...f, quantity_received: e.target.value }))} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Unit Cost</Label>
                        {invoice.free
                          ? <Input disabled value="Free (nil cost)" />
                          : <Input type="number" value={receiveForm.unit_cost} onChange={e => setReceiveForm(f => ({ ...f, unit_cost: e.target.value }))} />}
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Selling price, for one</Label>
                        <Input type="number" value={receiveForm.selling_price} onChange={e => setReceiveForm(f => ({ ...f, selling_price: e.target.value }))}
                          placeholder={data?.selling_price != null ? `Stays ₦${Number(data.selling_price).toLocaleString()}` : "No price yet"} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Expiry Date</Label>
                        <Input type="date" value={receiveForm.expiry_date} onChange={e => setReceiveForm(f => ({ ...f, expiry_date: e.target.value }))} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Manufactured</Label>
                        <Input type="date" value={receiveForm.manufacture_date} onChange={e => setReceiveForm(f => ({ ...f, manufacture_date: e.target.value }))} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Location</Label>
                        <Input value={receiveForm.location} onChange={e => setReceiveForm(f => ({ ...f, location: e.target.value }))} />
                      </div>
                    </div>
                    <SupplierInvoiceFields value={invoice} onChange={setInvoice} kindAbove
                      goods={Number(receiveForm.quantity_received) * Number(receiveForm.unit_cost) || undefined} />
                    <Button size="sm" className="w-full gap-1.5"
                      disabled={!receiveForm.batch_number.trim() || !receiveForm.quantity_received.trim() || !invoiceReady(invoice, receiveForm.unit_cost) || receiveMut.isPending}
                      onClick={() => receiveMut.mutate()}>
                      {receiveMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Boxes className="h-3.5 w-3.5" />}
                      {invoice.free ? "Receive free stock" : "Receive Batch"}
                    </Button>
                  </TabsContent>
                )}
              </div>
            </Tabs>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

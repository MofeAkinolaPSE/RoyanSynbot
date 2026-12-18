import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, CsvButton, Empty, ErrorNote, Loading, Section, Stat, useBooks } from "@/components/books/kit";
import { books, Dict, fmtDate, naira, num } from "@/lib/books-api";
import { useToast } from "@/hooks/use-toast";
import { DrugDetailsDialog } from "@/components/pharmacy/DrugDetailsDialog";

/**
 * Unit cost and selling price of every batch in the department chosen in the bar (finance meeting, 9 Dec 2026):
 * the pharmacy's drugs, or a department store's items (Laboratory, Immunisation, Theatre...).
 *  - Unit cost: what the supplier charged for ONE. Value at cost = quantity x unit cost (2 x N4,000 = N8,000): what the
 *    stock on the shelf cost the hospital. It becomes cost of sales when used or dispensed.
 *  - Selling price: what ONE is sold for. Value at price = quantity x selling price: what the shelf brings in if all sold.
 *  - Profit each = selling price - unit cost. Profit if all sold = value at price - value at cost.
 *  - In the books: whether Roy Books holds the batch. A pharmacy batch with no cost was left out of the go-live opening
 *    stock: entering its cost brings it in. A store comes in when it is put in the books (All departments).
 * Changing the cost of a batch the books already hold revalues what is left of it, with an audit record.
 */

type Row = {
  key: string; id: string | number; formulary_id?: string; name: string; code?: string; batch?: string; expiry?: string; expired?: boolean;
  qty: number; unit_cost: number | null; price: number | null; in_books: boolean; book_qty?: number; is_free?: boolean; store: boolean;
  /** Pharmacy only: this batch's own (promo / near-expiry) price, and the drug's normal price. */
  batch_price?: number | null; drug_price?: number | null;
};

const fromPharmacy = (r: Dict): Row => ({
  key: `p${r.ops_batch_id}`, id: r.ops_batch_id, formulary_id: r.formulary_id, name: `${r.product_name}${r.strength ? ` ${r.strength}` : ""}`,
  code: r.sku, batch: r.batch_number, expiry: r.expiry_date, expired: !!r.expired, qty: Number(r.shelf_qty ?? 0),
  unit_cost: r.no_cost ? null : Number(r.unit_cost), price: r.selling_price ? Number(r.selling_price) : null,
  in_books: r.batch_status !== "NOT IN BOOKS", book_qty: Number(r.book_qty ?? 0), is_free: !!r.is_free, store: false,
  batch_price: r.batch_price != null ? Number(r.batch_price) : null, drug_price: r.drug_price != null ? Number(r.drug_price) : null,
});

/** The price a below-cost save needs: the server refuses it unless it is meant, with a reason. */
export const belowCostReason = (what: string, price: number, cost: number): string | null => {
  const why = window.prompt(`${what}: ${naira(price)} is below what the stock cost (${naira(cost)} each) - every sale loses money.\n\nIf this is meant, say why (it is kept with the price). Cancel to check the price again.`);
  return why && why.trim() ? why.trim() : null;
};

/**
 * Prices to confirm (pharmacy meeting, Dec 2026). Hope held several prices for some drugs (one per old price list);
 * the go-live kept the one that matches the latest cost, but the pharmacist confirms each. Below-cost drugs first.
 */
function PriceReview() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const pr = useBooks<Dict>(["price-review"], "/inventory/price-review");
  const [val, setVal] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [editDrug, setEditDrug] = useState<number | string | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState(false);
  const drugs: Dict[] = pr.data?.drugs ?? [];
  if (!pr.data || drugs.length === 0) return null;
  const shown = drugs.filter((d) => !filter || `${d.name} ${d.sku ?? ""}`.toLowerCase().includes(filter.toLowerCase()));

  const confirm = async (d: Dict, price: number) => {
    if (!(price > 0)) { toast({ title: "Enter a selling price above zero", variant: "destructive" }); return; }
    const cost = d.cost != null ? Number(d.cost) : null;
    let reason: string | null = null;
    if (cost != null && price < cost) {
      reason = belowCostReason(d.name, price, cost);
      if (!reason) return;
    }
    setBusy(String(d.formulary_id));
    try {
      const res: Dict = await books.post(`/inventory/items/${d.formulary_id}/selling-price`,
        { price, ...(reason ? { allow_below_cost: true, reason } : { reason: "Price confirmed (price check list)" }) });
      toast({ title: `${res.name}: sells at ${naira(res.selling_price)}`, description: "Confirmed - off the list." });
      setVal((v) => { const n = { ...v }; delete n[d.formulary_id]; return n; });
      void qc.invalidateQueries({ queryKey: ["books"] });
    } catch (e: any) {
      toast({ title: "Could not confirm the price", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const ready = drugs.filter((d) => d.price != null && !d.below_cost).length;
  const confirmAll = async () => {
    const left = drugs.length - ready;
    if (!window.confirm(`Confirm the price now of ${num(ready)} drugs?\n\nEach keeps the price it sells at today and comes off this list.`
      + (left ? ` ${num(left)} stay on the list to be set one by one: they sell below cost or have no price.` : ""))) return;
    setBusy("all");
    try {
      const res: Dict = await books.post("/inventory/price-review/confirm-all", {});
      toast({ title: `${num(res.confirmed)} prices confirmed`, description: Number(res.left) ? `${num(res.left)} still need a price of their own.` : "The list is clear." });
      void qc.invalidateQueries({ queryKey: ["books"] });
    } catch (e: any) {
      toast({ title: "Could not confirm the prices", description: e?.message, variant: "destructive" });
    } finally { setBusy(null); }
  };

  return (
    <div className="mb-4 rounded-lg border-2 border-amber-300 bg-amber-50/60 p-3 dark:border-amber-700 dark:bg-amber-950/20">
      <DrugDetailsDialog drug={editDrug != null ? { id: editDrug } : null} open={editDrug != null} onOpenChange={(o) => { if (!o) setEditDrug(null); }} onSaved={() => void qc.invalidateQueries({ queryKey: ["books"] })} />
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1">
          <p className="font-semibold">Prices to confirm: {num(pr.data.count)} drugs{Number(pr.data.below_cost) ? <span className="text-red-700 dark:text-red-400"> · {num(pr.data.below_cost)} below cost</span> : null}</p>
          <p className="text-sm text-foreground/75">Hope had more than one price for these, or the price is below what the stock cost. The price kept is the one on the batch in stock with the furthest expiry date; check it against the shelf and confirm, or pick another.</p>
        </div>
        <Button variant="outline" onClick={() => setOpen((o) => !o)}>{open ? "Hide" : "Review prices"}</Button>
        {ready > 0 && <Button disabled={busy === "all"} onClick={() => void confirmAll()}>{busy === "all" ? "Confirming…" : `Confirm all ${num(ready)}`}</Button>}
      </div>
      {open && (
        <div className="mt-3">
          <Input className="mb-2 h-10 w-72" placeholder="Find a drug" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <div className="max-h-[480px] overflow-auto rounded-md border bg-background">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Drug</TableHead><TableHead className="text-right">Cost (one)</TableHead><TableHead className="text-right">Price now</TableHead>
                <TableHead>Prices Hope had (click to use)</TableHead><TableHead className="w-[230px]">Confirm</TableHead>
              </TableRow></TableHeader>
              <TableBody>{shown.slice(0, 300).map((d) => {
                const k = String(d.formulary_id);
                const cur = d.price != null ? Number(d.price) : null;
                const cost = d.cost != null ? Number(d.cost) : null;
                return (
                  <TableRow key={k} className="align-top">
                    <TableCell>{d.name}<div className="font-mono text-xs text-foreground/70">{d.sku}{d.unit ? ` · per ${String(d.unit).toLowerCase()}` : ""}{d.on_hand != null ? ` · ${num(d.on_hand)} on shelf` : ""} · <button type="button" className="font-sans text-primary hover:underline" onClick={() => setEditDrug(d.formulary_id)}>edit drug</button></div></TableCell>
                    <TableCell className="text-right">{cost == null ? "—" : naira(cost)}</TableCell>
                    <TableCell className={`text-right font-medium ${d.below_cost ? "text-red-600" : ""}`}>{cur == null ? "none" : naira(cur)}{d.below_cost && <div className="text-xs">below cost</div>}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">{(d.prices ?? []).map((p: any) => {
                        const n = Number(p);
                        return (
                          <button key={p} type="button" onClick={() => setVal((v) => ({ ...v, [k]: String(n) }))}
                                  className={`rounded border px-2 py-0.5 text-xs ${n === cur ? "border-primary bg-primary/10 font-semibold" : "bg-background"} ${cost != null && n < cost ? "text-red-600" : ""}`}>
                            {naira(n)}
                          </button>
                        );
                      })}</div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <Input type="number" min="0" step="0.01" className="h-9 w-28 text-right" placeholder={cur != null ? String(cur) : "price"}
                               value={val[k] ?? ""} onChange={(e) => setVal((v) => ({ ...v, [k]: e.target.value }))} />
                        <Button size="sm" className="h-9" disabled={busy === k || (val[k] == null && cur == null)}
                                onClick={() => void confirm(d, Number(val[k] ?? cur))}>{val[k] ? "Set" : "Confirm"}</Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}</TableBody>
            </Table>
          </div>
          {shown.length > 300 && <p className="mt-1 text-xs text-muted-foreground">Showing 300 of {num(shown.length)}. Search to narrow it.</p>}
        </div>
      )}
    </div>
  );
}
const fromStore = (r: Dict): Row => ({
  key: `s${r.id}`, id: r.id, name: r.item_name, code: r.item_code, batch: r.batch_number, expiry: r.expiry_date, expired: !!r.expired,
  qty: Number(r.quantity ?? 0), unit_cost: Number(r.unit_cost) ? Number(r.unit_cost) : null, price: Number(r.sale_price) ? Number(r.sale_price) : null,
  in_books: !!r.in_books, store: true,
});

const LABEL: Record<string, string> = {
  PHARMACY: "Pharmacy", LAB: "Laboratory", UROLOGY: "Urology", WARD: "Ward", THEATRE: "Theatre",
  PHYSIOTHERAPY: "Physiotherapy", CENTRAL_STORES: "Central stores", IMMUNISATION: "Immunisation",
};

export function UnitCostsPanel({ dept = "PHARMACY" }: { dept?: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const pharmacy = dept === "PHARMACY";
  const where = LABEL[dept] ?? dept.charAt(0) + dept.slice(1).toLowerCase();
  const [filter, setFilter] = useState("");
  const [show, setShow] = useState("");
  const [cost, setCost] = useState<Record<string, string>>({});
  const [price, setPrice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [editDrug, setEditDrug] = useState<number | string | null>(null);
  const ph = useBooks<Dict>(["count-overview"], "/inventory/counts/overview", undefined, pharmacy);
  const st = useQuery<Dict[]>({ queryKey: ["books", "unit-costs-store", dept], queryFn: () => books.get(`/inventory/departments/${dept}`), enabled: !pharmacy, staleTime: 0 });
  const isLoading = pharmacy ? ph.isLoading : st.isLoading;
  const error = pharmacy ? ph.error : st.error;
  const every: Row[] = pharmacy ? (ph.data?.lines ?? []).map(fromPharmacy) : (st.data ?? []).map(fromStore);
  // expired batches are not for sale: kept out of the list and the totals, and shown on their own when asked for
  const gone = every.filter((r) => r.expired);
  const all: Row[] = every.filter((r) => !r.expired);
  const loaded = pharmacy ? !!ph.data : !!st.data;

  const match = (r: Row) => {
    if (show === "nocost") return r.unit_cost == null && !r.is_free;
    if (show === "noprice") return r.price == null;
    if (show === "loss") return r.unit_cost != null && r.price != null && r.price <= r.unit_cost;
    if (show === "notinbooks") return !r.in_books;
    return true;
  };
  const rows = (show === "expired" ? gone : all).filter((r) => (!filter || `${r.name} ${r.batch ?? ""} ${r.code ?? ""}`.toLowerCase().includes(filter.toLowerCase())) && match(r));
  const atCost = all.reduce((s, r) => s + r.qty * (r.unit_cost ?? 0), 0);
  const priced = all.filter((r) => r.price != null);
  const atPrice = priced.reduce((s, r) => s + r.qty * (r.price ?? 0), 0);
  const both = all.filter((r) => r.price != null && r.unit_cost != null);
  const profit = both.reduce((s, r) => s + r.qty * ((r.price ?? 0) - (r.unit_cost ?? 0)), 0);
  const noCost = all.filter((r) => r.unit_cost == null && !r.is_free).length;
  const noPrice = new Set(all.filter((r) => r.price == null).map((r) => (pharmacy ? r.formulary_id : r.key))).size;
  const notInBooks = all.filter((r) => !r.in_books).length;
  const sample = all.find((r) => r.qty > 1 && r.unit_cost && r.price && r.price > r.unit_cost) ?? null;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["books"] });

  const saveCost = async (r: Row) => {
    const v = cost[r.key];
    if (!v || Number(v) <= 0) { toast({ title: "Enter a unit cost above zero", variant: "destructive" }); return; }
    if (r.price != null && Number(v) > r.price && !r.is_free
        && !window.confirm(`${r.name}: a cost of ${naira(v)} is above its selling price (${naira(r.price)}) - every sale would lose money.\n\nIs the cost for ONE unit (not a whole pack)? Save it anyway? (Then raise the selling price.)`)) return;
    if (r.unit_cost != null && r.in_books
        && !window.confirm(`Change ${r.name} batch ${r.batch ?? ""} from ${naira(r.unit_cost)} to ${naira(v)} each? What is left of the batch is revalued in the books.`)) return;
    setBusy(`c${r.key}`);
    try {
      if (r.store) {
        await books.post(`/inventory/department-stock/${r.id}/prices`, { unit_cost: Number(v) });
        toast({ title: `${r.name}: ${naira(v)} each`, description: r.in_books ? "What is left on the shelf is revalued in the books." : `${where} is not in the books yet; the cost is used when it is put in.` });
      } else {
        const res: Dict = await books.post(`/inventory/batches/${r.id}/unit-cost`, { unit_cost: Number(v) });
        toast({
          title: `${r.name}: ${naira(res.unit_cost)} each`,
          description: res.revalued
            ? (Number(res.value) ? `${num(res.quantity)} left revalued: stock ${Number(res.value) > 0 ? "up" : "down"} ${naira(Math.abs(Number(res.value)))} (${res.journal}).` : "Saved; the books already held this cost.")
            : `${num(res.quantity)} on the shelf, ${naira(res.value)} added to the books (${res.journal}).`,
        });
      }
      setCost((c) => { const n = { ...c }; delete n[r.key]; return n; });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not set the cost", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const savePrice = async (r: Row) => {
    const k = r.store ? r.key : String(r.formulary_id);
    const v = price[k];
    if (!v || Number(v) <= 0) { toast({ title: "Enter a selling price above zero", variant: "destructive" }); return; }
    setBusy(`p${r.key}`);
    try {
      if (r.store) {
        await books.post(`/inventory/department-stock/${r.id}/prices`, { sale_price: Number(v) });
        toast({ title: `${r.name}: sells at ${naira(v)}` });
      } else {
        let extra: Dict = {};
        if (r.unit_cost != null && !r.is_free && Number(v) < r.unit_cost) {
          const reason = belowCostReason(r.name, Number(v), r.unit_cost);
          if (!reason) return;
          extra = { allow_below_cost: true, reason };
        }
        const res: Dict = await books.post(`/inventory/items/${r.formulary_id}/selling-price`, { price: Number(v), ...extra });
        toast({ title: `${res.name}: sells at ${naira(res.selling_price)}`, description: res.before ? `Was ${naira(res.before)}. New bills charge the new price.` : "New bills charge this price." });
      }
      setPrice((c) => { const n = { ...c }; delete n[k]; return n; });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not set the selling price", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  /** A promo / near-expiry batch sold at its own price; the bill charges it because that batch is given first. */
  const setBatchPrice = async (r: Row) => {
    const ans = window.prompt(
      `${r.name}, batch ${r.batch ?? ""}: sell this batch at its own price (a promo or near-expiry batch bought cheaper)?\n\n`
      + `Normal price: ${r.drug_price != null ? naira(r.drug_price) : "none"}. Enter the batch price, or leave it empty to use the normal price.`,
      r.batch_price != null ? String(r.batch_price) : "");
    if (ans === null) return;
    const p = ans.trim() === "" ? null : Number(ans);
    if (p != null && !(p > 0)) { toast({ title: "Enter a price above zero, or leave it empty", variant: "destructive" }); return; }
    let reason: string | null = null;
    if (p != null && r.unit_cost != null && !r.is_free && p < r.unit_cost) {
      reason = belowCostReason(`${r.name} batch ${r.batch ?? ""}`, p, r.unit_cost);
      if (!reason) return;
    }
    setBusy(`b${r.key}`);
    try {
      await books.post(`/inventory/batches/${r.id}/selling-price`, { price: p, reason });
      toast({ title: p == null ? `${r.name} batch ${r.batch ?? ""}: back to the normal price` : `${r.name} batch ${r.batch ?? ""}: sells at ${naira(p)}`,
              description: p == null ? undefined : "Bills charge it while this batch is the one given first (earliest expiry)." });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not set the batch price", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const edit = (value: string, onChange: (v: string) => void, onSave: () => void, disabled: boolean, placeholder: string) => (
    <div className="mt-1 flex items-center justify-end gap-1.5">
      <Input type="number" min="0" step="0.01" inputMode="decimal" className="h-10 w-full min-w-0 text-right text-base" placeholder={placeholder} value={value}
             onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") onSave(); }} />
      {value !== "" && <Button size="sm" className="h-10 shrink-0 px-3" disabled={disabled} onClick={onSave}>Save</Button>}
    </div>
  );

  const booksCell = (r: Row) => {
    if (r.in_books) return <><span className="font-medium text-emerald-700 dark:text-emerald-400">Yes</span>{!r.store && <div className="text-xs text-muted-foreground">{num(r.book_qty)} held</div>}</>;
    const why = r.is_free ? "free stock, held at ₦0"
      : r.unit_cost == null ? "enter its unit cost to bring it in"
      : r.store ? `put ${where} in the books (All departments)` : "press Save on its cost to bring it in";
    return <><span className="font-medium text-amber-700 dark:text-amber-400">Not yet</span><div className="text-xs text-muted-foreground">{why}</div></>;
  };

  return (
    <Section title={`Unit cost and selling price · ${where}`} actions={<CsvButton filename={`unit-costs-${dept.toLowerCase()}.csv`} rows={rows} />}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {pharmacy && <PriceReview />}
      <DrugDetailsDialog drug={editDrug != null ? { id: editDrug } : null} open={editDrug != null} onOpenChange={(o) => { if (!o) setEditDrug(null); }} onSaved={refresh} />
      {loaded && (
        <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Stock at cost" value={naira(atCost)} sub={`what the shelf cost · ${num(all.length)} batches`} />
          <Stat label="Stock at selling price" value={naira(atPrice)} sub={`what it sells for${priced.length < all.length ? ` (${num(priced.length)} priced batches)` : ""}`} />
          <Stat label="Profit if all sold" value={naira(profit)} tone={profit < 0 ? "bad" : undefined} sub="at price less at cost, where both are known" />
          <Stat label="Without a unit cost" value={String(noCost)} tone={noCost ? "warn" : "good"} sub={noCost ? "not valued: enter their cost" : "every batch is costed"} />
          <Stat label="Without a selling price" value={String(noPrice)} tone={noPrice ? "warn" : "good"} sub={noPrice ? (pharmacy ? "not billed until priced" : "batches with no price") : "everything is priced"} />
        </div>
      )}
      <details className="mb-3 rounded-lg border bg-muted/30 px-4 py-3 text-sm" open>
        <summary className="cursor-pointer font-semibold">How to read this table</summary>
        <div className="mt-2 grid gap-x-6 gap-y-1.5 md:grid-cols-2">
          <p><strong>Unit cost</strong> — what the supplier charged for <em>one</em>. It values the stock, and becomes cost of sales when it is used or dispensed.</p>
          <p><strong>Selling price</strong> — what <em>one</em> is sold for.{pharmacy ? " Bills charge it, so it becomes revenue. It applies to every batch of the drug, unless a batch has its own price (a promo or near-expiry batch)." : ""}</p>
          <p><strong>Value at cost</strong> = quantity × unit cost: what the stock on the shelf cost the hospital.{sample ? <> E.g. {sample.name}: {num(sample.qty)} × {naira(sample.unit_cost)} = <strong>{naira(sample.qty * (sample.unit_cost ?? 0))}</strong>.</> : " E.g. 2 × ₦4,000 = ₦8,000."} It is <em>not</em> profit.</p>
          <p><strong>Value at price</strong> = quantity × selling price. <strong>Profit each</strong> = selling price − unit cost.{sample ? <> {sample.name}: {naira(sample.price)} − {naira(sample.unit_cost)} = <strong>{naira((sample.price ?? 0) - (sample.unit_cost ?? 0))}</strong> profit on each one sold.</> : ""}</p>
          <p className="md:col-span-2"><strong>In the books</strong> — whether Roy Books holds the batch. "Yes": its value is in the balance sheet and every movement posts. "Not yet": {pharmacy
            ? "the batch had no unit cost at go-live, so it was left out. Type its cost and press Save: it comes in straight away (Dr Inventory, Cr Beginning Balance Equity)."
            : `${where} has not been put in the books. After the store is counted, press "Put in the books" on All departments; the costs here are what it goes in at.`}</p>
        </div>
      </details>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Input className="h-11 w-72 text-base" placeholder={pharmacy ? "Find a drug, batch or code" : "Find an item or batch"} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <select className="h-11 rounded-md border-2 bg-background px-3 text-base font-medium" value={show} onChange={(e) => setShow(e.target.value)}>
          <option value="">In date ({all.length})</option>{gone.length > 0 && <option value="expired">Expired ({gone.length})</option>}<option value="nocost">Without a unit cost ({noCost})</option>
          <option value="noprice">Without a selling price</option><option value="loss">Selling at or below cost</option>
          <option value="notinbooks">Not in the books yet ({notInBooks})</option>
        </select>
        <p className="text-sm text-foreground/75">Type a new figure under the current one and press Save (or Enter).</p>
      </div>
      {loaded && (rows.length === 0 ? <Empty>{all.length === 0 ? `Nothing on ${where}'s shelves.` : "No batches match."}</Empty> : (
        <div className="overflow-x-auto rounded-md border">
          <Table className="min-w-[1340px] table-fixed">
            <colgroup>
              {/* the widths add up to less than the table: what is left over is the drug name's */}
              <col /><col className="w-[120px]" /><col className="w-[104px]" /><col className="w-[78px]" />
              <col className="w-[170px]" /><col className="w-[180px]" /><col className="w-[112px]" />
              <col className="w-[122px]" /><col className="w-[122px]" /><col className="w-[120px]" />
            </colgroup>
            <TableHeader><TableRow className="align-bottom">
              <TableHead>{pharmacy ? "Drug" : "Item"}</TableHead><TableHead>Batch</TableHead><TableHead>Expiry</TableHead>
              <TableHead className="text-right">Qty on shelf</TableHead>
              <TableHead className="text-right">Unit cost<div className="text-[11px] font-normal">for one</div></TableHead>
              <TableHead className="text-right">Selling price<div className="text-[11px] font-normal">for one</div></TableHead>
              <TableHead className="text-right">Profit each<div className="text-[11px] font-normal">price − cost</div></TableHead>
              <TableHead className="text-right">Value at cost<div className="text-[11px] font-normal">qty × cost</div></TableHead>
              <TableHead className="text-right">Value at price<div className="text-[11px] font-normal">qty × price</div></TableHead>
              <TableHead>In the books</TableHead>
            </TableRow></TableHeader>
            <TableBody>{rows.slice(0, 1000).map((r) => {
              const m = r.unit_cost != null && r.price != null ? r.price - r.unit_cost : null;
              const pk = r.store ? r.key : String(r.formulary_id);
              return (
                <TableRow key={r.key} className="align-top">
                  <TableCell className="break-words">{r.name}{r.code && <div className="font-mono text-xs text-foreground/70">{r.code}</div>}{!r.store && r.formulary_id && <button type="button" className="text-xs text-primary hover:underline" onClick={() => setEditDrug(r.formulary_id!)}>edit drug</button>}</TableCell>
                  <TableCell className="break-all font-mono text-xs">{r.batch ?? "—"}{r.is_free && <span className="ml-1 rounded bg-emerald-100 px-1 font-sans text-[10px] font-medium text-emerald-800">FREE</span>}</TableCell>
                  <TableCell className={`whitespace-nowrap ${r.expired ? "text-red-600" : ""}`}>{r.expiry ? fmtDate(r.expiry) : "—"}</TableCell>
                  <TableCell className="text-right text-base font-medium">{num(r.qty)}</TableCell>
                  <TableCell className="text-right">
                    <div className={r.unit_cost == null ? "font-medium text-amber-700" : "font-medium"}>{r.unit_cost == null ? (r.is_free ? "free" : "none") : <Amount value={r.unit_cost} />}</div>
                    {edit(cost[r.key] ?? "", (v) => setCost((c) => ({ ...c, [r.key]: v })), () => void saveCost(r), busy === `c${r.key}`, "new cost")}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className={r.price == null ? "font-medium text-amber-700" : "font-medium"}>{r.price == null ? "none" : <Amount value={r.price} />}</div>
                    {r.batch_price != null && (
                      <div className="text-xs font-medium text-violet-700 dark:text-violet-400">this batch's own price{r.drug_price != null ? ` · normal ${naira(r.drug_price)}` : ""}</div>
                    )}
                    {!r.store && r.batch_price != null
                      ? null
                      : edit(price[pk] ?? "", (v) => setPrice((c) => ({ ...c, [pk]: v })), () => void savePrice(r), busy === `p${r.key}`, "new price")}
                    {!r.store && (
                      <button type="button" className="mt-1 text-xs text-primary underline-offset-2 hover:underline" disabled={busy === `b${r.key}`}
                              onClick={() => void setBatchPrice(r)}>{r.batch_price != null ? "Change batch price" : "Own price for this batch"}</button>
                    )}
                  </TableCell>
                  <TableCell className={`text-right ${m == null ? "text-muted-foreground" : m <= 0 ? "font-medium text-red-600" : "text-emerald-700 dark:text-emerald-400"}`}>
                    {m == null ? "—" : <>{naira(m)}{r.price ? <div className="text-xs">{Math.round((m / r.price) * 1000) / 10}%</div> : null}</>}
                  </TableCell>
                  <TableCell className="text-right">{r.unit_cost == null ? "—" : <Amount value={r.qty * r.unit_cost} blankZero />}</TableCell>
                  <TableCell className="text-right">{r.price == null ? "—" : <Amount value={r.qty * r.price} blankZero />}</TableCell>
                  <TableCell>{booksCell(r)}</TableCell>
                </TableRow>
              );
            })}</TableBody>
          </Table>
        </div>
      ))}
      {rows.length > 1000 && <p className="mt-2 text-xs text-muted-foreground">Showing the first 1,000 of {num(rows.length)}. Search to narrow it.</p>}
    </Section>
  );
}

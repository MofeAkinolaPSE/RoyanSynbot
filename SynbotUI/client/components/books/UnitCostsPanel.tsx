import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, CsvButton, Empty, ErrorNote, Loading, Section, Stat, useBooks } from "@/components/books/kit";
import { books, Dict, fmtDate, naira, num } from "@/lib/books-api";
import { useToast } from "@/hooks/use-toast";

/**
 * Unit cost and selling price of every pharmacy batch (finance meeting, 9 Dec 2026).
 *  - Unit cost: what the supplier charged for one. It drives the stock value and cost of sales. A batch with no cost
 *    was left out of the go-live opening stock: entering one brings it into the books (Dr Inventory / Cr Beginning
 *    Balance Equity). Changing the cost of a batch the books already hold revalues what is left of it (Dr / Cr
 *    Inventory against stock adjustments), with an audit record.
 *  - Selling price: what one is sold at, per drug (every batch of the drug sells at it). Bills charge it, so it
 *    drives revenue. Saved as the drug's pharmacy rate; earlier rates stay as history.
 *  - Margin: selling price less unit cost, for each one and as a percentage.
 * Shown in Roy Books > Stock and in Pharmacy > Inventory.
 */
export function UnitCostsPanel() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filter, setFilter] = useState("");
  const [show, setShow] = useState("");
  const [cost, setCost] = useState<Record<string, string>>({});
  const [price, setPrice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const { data, isLoading, error } = useBooks<Dict>(["count-overview"], "/inventory/counts/overview");
  const all: Dict[] = data?.lines ?? [];
  const match = (r: Dict) => {
    if (show === "nocost") return r.no_cost;
    if (show === "noprice") return !r.selling_price;
    if (show === "loss") return r.margin != null && Number(r.margin) <= 0;
    return true;
  };
  const rows = all.filter((r) => (!filter || `${r.product_name} ${r.batch_number} ${r.sku}`.toLowerCase().includes(filter.toLowerCase())) && match(r));
  const sm = data?.summary;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["books"] });

  const saveCost = async (r: Dict) => {
    const v = cost[r.ops_batch_id];
    if (!v || Number(v) <= 0) { toast({ title: "Enter a unit cost above zero", variant: "destructive" }); return; }
    if (!r.no_cost && r.batch_status !== "NOT IN BOOKS"
        && !window.confirm(`Change ${r.product_name} batch ${r.batch_number} from ${naira(r.unit_cost)} to ${naira(v)} each? What is left of the batch is revalued in the books.`)) return;
    setBusy(`c${r.ops_batch_id}`);
    try {
      const res: Dict = await books.post(`/inventory/batches/${r.ops_batch_id}/unit-cost`, { unit_cost: Number(v) });
      toast({
        title: `${r.product_name}: ${naira(res.unit_cost)} each`,
        description: res.revalued
          ? (Number(res.value) ? `${num(res.quantity)} left revalued: stock ${Number(res.value) > 0 ? "up" : "down"} ${naira(Math.abs(Number(res.value)))} (${res.journal}).` : "Saved; the books already held this cost.")
          : `${num(res.quantity)} on the shelf, ${naira(res.value)} added to the books (${res.journal}).`,
      });
      setCost((c) => { const n = { ...c }; delete n[r.ops_batch_id]; return n; });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not set the cost", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const savePrice = async (r: Dict) => {
    const v = price[r.formulary_id];
    if (!v || Number(v) <= 0) { toast({ title: "Enter a selling price above zero", variant: "destructive" }); return; }
    setBusy(`p${r.ops_batch_id}`);
    try {
      const res: Dict = await books.post(`/inventory/items/${r.formulary_id}/selling-price`, { price: Number(v) });
      toast({ title: `${res.name}: sells at ${naira(res.selling_price)}`, description: res.before ? `Was ${naira(res.before)}. New bills charge the new price.` : "New bills charge this price." });
      setPrice((c) => { const n = { ...c }; delete n[r.formulary_id]; return n; });
      refresh();
    } catch (e: any) {
      toast({ title: "Could not set the selling price", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const edit = (value: string, onChange: (v: string) => void, onSave: () => void, disabled: boolean, placeholder: string) => (
    <div className="flex items-center justify-end gap-1">
      <Input type="number" min="0" step="0.01" className="h-8 w-24" placeholder={placeholder} value={value}
             onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") onSave(); }} />
      {value !== "" && <Button size="sm" className="h-8" disabled={disabled} onClick={onSave}>Save</Button>}
    </div>
  );

  return (
    <Section title="Unit cost and selling price" actions={<CsvButton filename="unit-costs-and-prices.csv" rows={rows} />}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {sm && (
        <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Shelf value at unit cost" value={naira(sm.shelf_value)} sub={`${sm.lines} batches, ${sm.items} items. In the books ${naira(sm.book_value)}`} />
          <Stat label="Shelf value at selling price" value={naira(sm.sales_value)}
                sub={`${naira(sm.margin_value)} margin if all sold (items with a cost and a price)`} />
          <Stat label="Without a unit cost" value={String(sm.no_cost_lines)} tone={sm.no_cost_lines ? "warn" : "good"}
                sub={sm.no_cost_lines ? "left out of the stock value: enter their cost" : "every batch is costed"} />
          <Stat label="Without a selling price" value={String(sm.no_price_items)} tone={sm.no_price_items ? "warn" : "good"}
                sub={sm.no_price_items ? "items billed at cost until priced" : "every item is priced"} />
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Input className="h-9 w-64 border" placeholder="Drug, batch or code" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={show} onChange={(e) => setShow(e.target.value)}>
          <option value="">All batches</option><option value="nocost">Without a unit cost</option>
          <option value="noprice">Without a selling price</option><option value="loss">Selling at or below cost</option>
        </select>
        <p className="max-w-3xl text-sm text-foreground/75">
          Type a new figure and press Save. Unit cost is what the supplier charged for one: it values the stock and becomes cost of sales when dispensed.
          Selling price is what one is sold at: bills charge it, so it becomes revenue. It applies to every batch of the drug.
        </p>
      </div>
      {data && (rows.length === 0 ? <Empty>No batches match.</Empty> : (
        <Table>
          <TableHeader><TableRow>
            <TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead>Expiry</TableHead><TableHead className="text-right">On the shelf</TableHead>
            <TableHead className="text-right">Unit cost</TableHead><TableHead className="text-right">Selling price</TableHead>
            <TableHead className="text-right">Margin each</TableHead><TableHead className="text-right">Value at cost</TableHead>
            <TableHead className="text-right">Value at price</TableHead><TableHead>In the books</TableHead>
          </TableRow></TableHeader>
          <TableBody>{rows.slice(0, 1000).map((r) => {
            const m = r.margin == null ? null : Number(r.margin);
            return (
              <TableRow key={r.ops_batch_id}>
                <TableCell>{r.product_name}{r.strength ? ` ${r.strength}` : ""}<div className="font-mono text-xs text-foreground/70">{r.sku}</div></TableCell>
                <TableCell className="font-mono text-xs">{r.batch_number}{r.is_free && <span className="ml-1 rounded bg-emerald-100 px-1 font-sans text-[10px] font-medium text-emerald-800">FREE</span>}</TableCell>
                <TableCell className={`whitespace-nowrap ${r.expired ? "text-red-600" : ""}`}>{fmtDate(r.expiry_date)}</TableCell>
                <TableCell className="text-right">{num(r.shelf_qty)}</TableCell>
                <TableCell className="text-right">
                  <div className={r.no_cost ? "font-medium text-amber-700" : ""}>{r.no_cost ? "none" : <Amount value={r.unit_cost} />}</div>
                  {edit(cost[r.ops_batch_id] ?? "", (v) => setCost((c) => ({ ...c, [r.ops_batch_id]: v })), () => void saveCost(r),
                        busy === `c${r.ops_batch_id}`, "new cost")}
                </TableCell>
                <TableCell className="text-right">
                  <div className={r.selling_price ? "" : "font-medium text-amber-700"}>{r.selling_price ? <Amount value={r.selling_price} /> : "none"}</div>
                  {edit(price[r.formulary_id] ?? "", (v) => setPrice((c) => ({ ...c, [r.formulary_id]: v })), () => void savePrice(r),
                        busy === `p${r.ops_batch_id}`, "new price")}
                </TableCell>
                <TableCell className={`text-right ${m == null ? "" : m <= 0 ? "font-medium text-red-600" : "text-emerald-700"}`}>
                  {m == null ? "-" : <>{naira(m)}<div className="text-xs">{r.margin_pct}%</div></>}
                </TableCell>
                <TableCell className="text-right"><Amount value={r.shelf_value} blankZero /></TableCell>
                <TableCell className="text-right">{r.sales_value == null ? "-" : <Amount value={r.sales_value} blankZero />}</TableCell>
                <TableCell>{r.batch_status === "NOT IN BOOKS" ? <span className="text-amber-700">not yet</span> : `yes (${num(r.book_qty)})`}</TableCell>
              </TableRow>
            );
          })}</TableBody>
        </Table>
      ))}
    </Section>
  );
}

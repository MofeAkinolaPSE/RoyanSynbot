import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, CsvButton, Empty, ErrorNote, Loading, Section, Stat, useBooks } from "@/components/books/kit";
import { books, Dict, fmtDate, naira, num } from "@/lib/books-api";
import { useToast } from "@/hooks/use-toast";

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
};

const fromPharmacy = (r: Dict): Row => ({
  key: `p${r.ops_batch_id}`, id: r.ops_batch_id, formulary_id: r.formulary_id, name: `${r.product_name}${r.strength ? ` ${r.strength}` : ""}`,
  code: r.sku, batch: r.batch_number, expiry: r.expiry_date, expired: !!r.expired, qty: Number(r.shelf_qty ?? 0),
  unit_cost: r.no_cost ? null : Number(r.unit_cost), price: r.selling_price ? Number(r.selling_price) : null,
  in_books: r.batch_status !== "NOT IN BOOKS", book_qty: Number(r.book_qty ?? 0), is_free: !!r.is_free, store: false,
});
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
  const ph = useBooks<Dict>(["count-overview"], "/inventory/counts/overview", undefined, pharmacy);
  const st = useQuery<Dict[]>({ queryKey: ["books", "unit-costs-store", dept], queryFn: () => books.get(`/inventory/departments/${dept}`), enabled: !pharmacy, staleTime: 0 });
  const isLoading = pharmacy ? ph.isLoading : st.isLoading;
  const error = pharmacy ? ph.error : st.error;
  const all: Row[] = pharmacy ? (ph.data?.lines ?? []).map(fromPharmacy) : (st.data ?? []).map(fromStore);
  const loaded = pharmacy ? !!ph.data : !!st.data;

  const match = (r: Row) => {
    if (show === "nocost") return r.unit_cost == null && !r.is_free;
    if (show === "noprice") return r.price == null;
    if (show === "loss") return r.unit_cost != null && r.price != null && r.price <= r.unit_cost;
    if (show === "notinbooks") return !r.in_books;
    return true;
  };
  const rows = all.filter((r) => (!filter || `${r.name} ${r.batch ?? ""} ${r.code ?? ""}`.toLowerCase().includes(filter.toLowerCase())) && match(r));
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
        const res: Dict = await books.post(`/inventory/items/${r.formulary_id}/selling-price`, { price: Number(v) });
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
      {loaded && (
        <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Stock at cost" value={naira(atCost)} sub={`what the shelf cost · ${num(all.length)} batches`} />
          <Stat label="Stock at selling price" value={naira(atPrice)} sub={`what it sells for${priced.length < all.length ? ` (${num(priced.length)} priced batches)` : ""}`} />
          <Stat label="Profit if all sold" value={naira(profit)} tone={profit < 0 ? "bad" : undefined} sub="at price less at cost, where both are known" />
          <Stat label="Without a unit cost" value={String(noCost)} tone={noCost ? "warn" : "good"} sub={noCost ? "not valued: enter their cost" : "every batch is costed"} />
          <Stat label="Without a selling price" value={String(noPrice)} tone={noPrice ? "warn" : "good"} sub={noPrice ? (pharmacy ? "items billed at cost until priced" : "batches with no price") : "everything is priced"} />
        </div>
      )}
      <details className="mb-3 rounded-lg border bg-muted/30 px-4 py-3 text-sm" open>
        <summary className="cursor-pointer font-semibold">How to read this table</summary>
        <div className="mt-2 grid gap-x-6 gap-y-1.5 md:grid-cols-2">
          <p><strong>Unit cost</strong> — what the supplier charged for <em>one</em>. It values the stock, and becomes cost of sales when it is used or dispensed.</p>
          <p><strong>Selling price</strong> — what <em>one</em> is sold for.{pharmacy ? " Bills charge it, so it becomes revenue. It applies to every batch of the drug." : ""}</p>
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
          <option value="">All batches ({all.length})</option><option value="nocost">Without a unit cost ({noCost})</option>
          <option value="noprice">Without a selling price</option><option value="loss">Selling at or below cost</option>
          <option value="notinbooks">Not in the books yet ({notInBooks})</option>
        </select>
        <p className="text-sm text-foreground/75">Type a new figure under the current one and press Save (or Enter).</p>
      </div>
      {loaded && (rows.length === 0 ? <Empty>{all.length === 0 ? `Nothing on ${where}'s shelves.` : "No batches match."}</Empty> : (
        <div className="overflow-x-auto rounded-md border">
          <Table className="min-w-[1180px] table-fixed">
            <colgroup>
              <col /><col className="w-[120px]" /><col className="w-[104px]" /><col className="w-[84px]" />
              <col className="w-[190px]" /><col className="w-[190px]" /><col className="w-[118px]" />
              <col className="w-[122px]" /><col className="w-[122px]" /><col className="w-[150px]" />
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
                  <TableCell className="break-words">{r.name}{r.code && <div className="font-mono text-xs text-foreground/70">{r.code}</div>}</TableCell>
                  <TableCell className="break-all font-mono text-xs">{r.batch ?? "—"}{r.is_free && <span className="ml-1 rounded bg-emerald-100 px-1 font-sans text-[10px] font-medium text-emerald-800">FREE</span>}</TableCell>
                  <TableCell className={`whitespace-nowrap ${r.expired ? "text-red-600" : ""}`}>{r.expiry ? fmtDate(r.expiry) : "—"}</TableCell>
                  <TableCell className="text-right text-base font-medium">{num(r.qty)}</TableCell>
                  <TableCell className="text-right">
                    <div className={r.unit_cost == null ? "font-medium text-amber-700" : "font-medium"}>{r.unit_cost == null ? (r.is_free ? "free" : "none") : <Amount value={r.unit_cost} />}</div>
                    {edit(cost[r.key] ?? "", (v) => setCost((c) => ({ ...c, [r.key]: v })), () => void saveCost(r), busy === `c${r.key}`, "new cost")}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className={r.price == null ? "font-medium text-amber-700" : "font-medium"}>{r.price == null ? "none" : <Amount value={r.price} />}</div>
                    {edit(price[pk] ?? "", (v) => setPrice((c) => ({ ...c, [pk]: v })), () => void savePrice(r), busy === `p${r.key}`, "new price")}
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

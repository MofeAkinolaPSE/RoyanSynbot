import { createContext, Fragment, useContext, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { CatalogCombobox } from "@/components/shared/CatalogCombobox";
import { act, Amount, CsvButton, Empty, ErrorNote, Loading, Section, Stat, useBooks } from "@/components/books/kit";
import { books, Dict, fmtDate, naira, num, today } from "@/lib/books-api";
import { askConfirm } from "@/lib/ask";
import { StockKindChoice } from "@/components/stores/SupplierInvoiceFields";
import { RecordItemUsed, StockNeeded } from "@/components/stores/StockNeeded";
import { ItemUses, UsedForPicker, type UsePick } from "@/components/stores/StoreUses";


/** Where the store screens read and write: Roy Books (finance's view, can put a store in the books) or the departments'
 *  own Department stores page (/stock/stores - the people who keep the stock). */
export type StoreApi = { prefix: string; get: (path: string, params?: Dict) => Promise<any>; post: (path: string, body: Dict) => Promise<any>; finance: boolean };
export const BOOKS_STORE_API: StoreApi = { prefix: "books", get: (p, params) => books.get(p, params), post: (p, b) => books.post(p, b), finance: true };
export const StoreApiContext = createContext<StoreApi>(BOOKS_STORE_API);
function useStore<T = any>(key: unknown[], path: string, params?: Dict, enabled = true) {
  const api = useContext(StoreApiContext);
  return useQuery<T>({ queryKey: [api.prefix, path, ...key, params], queryFn: () => api.get(path, params), enabled, staleTime: 0 });
}

export const DEPT_LABEL: Record<string, string> = {
  PHARMACY: "Pharmacy", LAB: "Laboratory", UROLOGY: "Urology", WARD: "Ward", THEATRE: "Theatre",
  PHYSIOTHERAPY: "Physiotherapy", CENTRAL_STORES: "Central stores", IMMUNISATION: "Immunisation", SCANCARE: "Scancare",
};
const MOVES: { value: string; label: string; hint: string }[] = [
  { value: "ISSUE", label: "Used / issued", hint: "Stock used in the department - reduces the shelf" },
  { value: "COUNT", label: "Counted", hint: "Enter the quantity counted on the shelf; the difference is adjusted" },
  { value: "RECEIVE", label: "Received", hint: "A delivery into the store - adds to the shelf" },
  { value: "EXPIRED", label: "Expired", hint: "Write off expired stock" },
  { value: "DAMAGED", label: "Damaged", hint: "Write off damaged stock" },
  { value: "RETURN_TO_SUPPLIER", label: "Returned to supplier", hint: "Goes back to the supplier (record the supplier's credit in Purchases)" },
  { value: "CORRECTION", label: "Correction (+/-)", hint: "A signed correction, e.g. -2 or 5" },
  { value: "DETAILS", label: "Batch number or expiry corrected", hint: "Change the batch number, expiry or date made - nothing is added to or taken off the shelf" },
];

/** The department every Stock tab reads: Pharmacy and each department store (listed even while empty). */
export function DeptBar({ value, onChange }: { value: string; onChange: (d: string) => void }) {
  const { data } = useStore<Dict>(["departments"], "/inventory/departments");
  // each company's books show its own stores; the pharmacy is Royan Hospital's (client, 23 Dec 2026)
  const depts: Dict[] = [...(data && data.has_pharmacy === false ? [] : [{ department: "PHARMACY", name: "Pharmacy" }]), ...(data?.departments ?? [])];
  useEffect(() => {
    if (data && depts.length && !depts.some((d) => d.department === value)) onChange(depts[0].department);
  }, [data, value]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Big, high-contrast choices (finance, 9 Dec 2026: "make it bolder - the users are older"): every Stock tab follows it.
  const cur = depts.find((d) => d.department === value);
  return (
    <div className="mb-4 rounded-xl border-2 border-primary/30 bg-primary/5 p-3" data-tour-id="stock-dept-bar">
      <p className="mb-2 text-base font-semibold">
        Showing: <span className="text-primary">{cur?.name ?? DEPT_LABEL[value] ?? value}</span>
        <span className="ml-2 text-sm font-normal text-muted-foreground">choose a department — every tab below follows it</span>
      </p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Department">
        {depts.map((d) => {
          const on = value === d.department;
          return (
            <button key={d.department} role="radio" aria-checked={on} onClick={() => onChange(d.department)}
                    className={`min-h-11 rounded-lg border-2 px-4 py-2 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/40 ${
                      on ? "border-primary bg-primary text-primary-foreground shadow" : "border-border bg-background text-foreground hover:border-primary hover:bg-primary/10"}`}>
              {on && <span aria-hidden className="mr-1.5">✓</span>}
              {d.name ?? DEPT_LABEL[d.department] ?? d.department}
              {d.batches ? <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-medium ${on ? "bg-primary-foreground/20" : "bg-muted"}`}>{d.batches}</span> : null}
              {d.department !== "PHARMACY" && d.in_books === false && Number(d.batches) > 0 && <span className={`ml-1.5 text-xs font-normal ${on ? "" : "text-amber-700"}`}>· not in books</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Stock by department: every item on the chosen department's shelves; click a row (or Adjust) to work with it. */
export function DepartmentStock({ dept, onAdjustPharmacy, onItem }: { dept: string; onAdjustPharmacy: (p: Dict) => void; onItem: (sku: string) => void }) {
  const [recording, setRecording] = useState(false);
  const qc = useQueryClient();
  const api = useContext(StoreApiContext);
  const { data, isLoading, error } = useStore<Dict>(["departments"], "/inventory/departments");
  const [adjusting, setAdjusting] = useState<Dict | null>(null);
  const [adding, setAdding] = useState(false);
  const depts: Dict[] = data?.departments ?? [];
  const cur = depts.find((d) => d.department === dept);
  const confirm = async () => {
    if (!(await askConfirm(`Put ${DEPT_LABEL[dept] ?? dept} stock in the books?\nOnly after the store has been counted. The unexpired stock on the shelves (${naira(cur?.value ?? 0)}) is posted to inventory; from then on every movement posts a journal.`))) return;
    if (await act(() => books.post(`/inventory/departments/${dept}/confirm`, {}), "Stock put in the books")) qc.invalidateQueries({ queryKey: [api.prefix] });
  };
  // Every store speaks to the books, like the pharmacy (finance, 9 Dec 2026): the ones still outside, in one press.
  const outside = depts.filter((d) => !d.in_books && Number(d.batches ?? 0) > 0);
  const outsideValue = outside.reduce((s, d) => s + Number(d.value ?? 0), 0);
  const confirmAll = async () => {
    if (!(await askConfirm(`Put every store in the books?\n${outside.map((d) => `${DEPT_LABEL[d.department] ?? d.department}: ${naira(d.value ?? 0)}`).join("\n")}\n\nEach store's unexpired stock goes in at cost (Dr the store's stock, Cr Beginning Balance Equity). From then on every delivery, use, count and write-off in a store posts a journal, the same as the pharmacy. Best done after each store has been counted.`))) return;
    const r = await act(() => books.post<Dict>("/inventory/departments/confirm-all", {}), "Every store is in the books");
    if (r) qc.invalidateQueries({ queryKey: [api.prefix] });
  };
  return (
    <div className="space-y-4">
      {isLoading && <Loading />}<ErrorNote error={error} />
      {api.finance && outside.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-amber-400 bg-amber-50 px-4 py-3 dark:border-amber-500/50 dark:bg-amber-500/10">
          <div className="text-sm">
            <p className="text-base font-semibold">{outside.length === 1 ? "1 store is" : `${outside.length} stores are`} not in the books yet: {outside.map((d) => DEPT_LABEL[d.department] ?? d.department).join(", ")} · {naira(outsideValue)} at cost</p>
            <p>Until a store is in the books, what it receives and uses does not reach the ledger, the stock value or cost of sales. Put them in to make every department speak to the books like the pharmacy.</p>
          </div>
          <Button className="h-11 px-5 text-base" onClick={confirmAll}>Put every store in the books</Button>
        </div>
      )}
      {dept !== "PHARMACY" && <StockNeeded department={dept} />}
      {recording && <RecordItemUsed department={dept} onClose={() => setRecording(false)} />}
      <div className="flex justify-end gap-2">
        {dept !== "PHARMACY" && <Button size="sm" variant="outline" data-tour-id="stock-record-used" onClick={() => setRecording(true)}>Record an item used</Button>}
        <Button size="sm" variant="outline" data-tour-id="stock-add-item" onClick={() => setAdding(true)}><Plus className="mr-1 h-4 w-4" />Add item to {dept === "PHARMACY" ? "a store" : DEPT_LABEL[dept] ?? dept}</Button>
      </div>
      {dept === "PHARMACY" ? (api.finance ? <PharmacyStock position={data?.pharmacy} onAdjust={onAdjustPharmacy} onItem={onItem} /> : (
        <div className="rounded-lg border px-4 py-3 text-sm">Pharmacy stock is kept in <a className="font-medium text-primary underline" href="#/hospital/pharmacy/inventory">Pharmacy › Inventory</a>. Choose a department above for its store.</div>
      )) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="On the shelves (cost)" value={<Amount value={cur?.value} bold />} sub={`${num(cur?.items)} items · ${num(cur?.batches)} batches`} />
            <Stat label="Expires within 90 days" value={<Amount value={cur?.expiring_90_value} bold />} sub={`${num(cur?.expiring_90_batches)} batches`} tone={Number(cur?.expiring_90_batches) > 0 ? "warn" : undefined} />
            <Stat label="In the books" value={cur?.in_books ? "Yes" : "Not yet"} tone={cur?.in_books ? "good" : "warn"}
                  sub={cur?.in_books ? "every movement posts a journal" : "count the store, then put it in the books"} />
            <Stat label="Last movement" value={cur?.last_movement ? fmtDate(cur.last_movement) : "—"} />
          </div>
          {Number(cur?.batches ?? 0) === 0 && (
            <div className="rounded-lg border px-4 py-3 text-sm">
              Nothing is recorded on the {DEPT_LABEL[dept] ?? dept} shelves yet. Add each item with <span className="font-medium">Add item</span> (or count the store),
              then put the store in the books.
            </div>
          )}
          {!cur?.in_books && cur && Number(cur.batches) > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
              <span>These figures came from Hope's {DEPT_LABEL[dept] ?? dept} store and have not been counted. Count each item (Adjust › Counted), then put the store in the books.</span>
              {api.finance ? <Button size="sm" onClick={confirm}>Put in the books</Button>
                : <span className="text-xs text-muted-foreground">Finance puts the store in the books after the count.</span>}
            </div>
          )}
          <DeptItems dept={dept} onAdjust={setAdjusting} />
          <DeptUsage dept={dept} />
        </>
      )}
      <DeptAdjust item={adjusting} onClose={() => setAdjusting(null)} />
      <DeptAdd open={adding} dept={dept === "PHARMACY" ? "LAB" : dept} onClose={() => setAdding(false)} />
    </div>
  );
}

function PharmacyStock({ position, onAdjust, onItem }: { position?: Dict; onAdjust: (p: Dict) => void; onItem: (sku: string) => void }) {
  const [search, setSearch] = useState("");
  const { data, isLoading, error } = useBooks<Dict[]>(["stock-status"], "/reports/stock-status");
  const rows = useMemo(() => (data ?? []).filter((r) => (Number(r.on_hand) !== 0 || Number(r.shelf_on_hand) !== 0) &&
    (!search || `${r.sku} ${r.name}`.toLowerCase().includes(search.toLowerCase()))), [data, search]);
  return (
    <>
      {position && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="In the books (FIFO cost)" value={<Amount value={position.books_value} bold />} sub={`${num(position.books_products)} products`} />
          <Stat label="On the shelves (cost)" value={<Amount value={position.shelf_value} bold />} sub={`${num(position.shelf_batches)} batches`} />
          <Stat label="Books less shelves" value={<Amount value={position.difference} bold />} tone={Math.abs(Number(position.difference)) >= 1 ? "bad" : "good"}
                sub={Math.abs(Number(position.difference)) >= 1 ? "explain with a count or adjustment" : "books and shelves agree"} />
          <Stat label="Expires within 90 days" value={<Amount value={position.expiring_90_value} bold />} tone={Number(position.expiring_90_value) > 0 ? "warn" : undefined} sub="at cost" />
        </div>
      )}
      <Section title={`Pharmacy stock (${rows.length})`} actions={<CsvButton filename="pharmacy-stock.csv" rows={rows} />}>
        <Input className="mb-3 h-9 max-w-xs" placeholder="Search SKU or product" value={search} onChange={(e) => setSearch(e.target.value)} />
        {isLoading && <Loading />}<ErrorNote error={error} />
        {data && (rows.length === 0 ? <Empty>No pharmacy stock.</Empty> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>SKU</TableHead><TableHead>Product</TableHead><TableHead className="text-right">In books</TableHead><TableHead className="text-right">Value</TableHead>
              <TableHead className="text-right">On shelves</TableHead><TableHead>Nearest expiry</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>{rows.map((r) => (
              <TableRow key={r.sku}>
                <TableCell className="cursor-pointer font-mono text-xs underline-offset-2 hover:underline" onClick={() => onItem(r.sku)}>{r.sku}</TableCell>
                <TableCell className="max-w-[260px] truncate">{r.name}</TableCell>
                <TableCell className={`text-right ${Number(r.on_hand) < 0 ? "text-red-600" : ""}`}>{num(r.on_hand)}</TableCell>
                <TableCell className="text-right"><Amount value={r.value} blankZero /></TableCell>
                <TableCell className="text-right text-muted-foreground">{num(r.shelf_on_hand)}</TableCell>
                <TableCell>
                  {(r.nearest_expiry ?? r.shelf_nearest_expiry) ? fmtDate(r.nearest_expiry ?? r.shelf_nearest_expiry) : "—"}
                </TableCell>
                <TableCell><Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onAdjust({ sku: r.sku, name: r.name, on_hand: r.on_hand })}>Adjust</Button></TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        ))}
      </Section>
    </>
  );
}

function DeptItems({ dept, onAdjust }: { dept: string; onAdjust: (r: Dict) => void }) {
  const [search, setSearch] = useState("");
  // what is in date is the stock; expired batches are history, shown only when asked for (client, 18 Dec 2026)
  const [history, setHistory] = useState(false);
  const { data, isLoading, error } = useStore<Dict[]>(["dept-items", dept, history], `/inventory/departments/${dept}`, history ? { history: true } : undefined);
  const rows = (data ?? []).filter((r) => (!search || `${r.item_name} ${r.item_code ?? ""} ${r.batch_number ?? ""}`.toLowerCase().includes(search.toLowerCase())));
  // One line for an item, its deliveries inside: a line per delivery read as the stock doubled (client, 17 Dec 2026).
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; rows: Dict[]; qty: number; value: number; expired: number; next?: string }>();
    for (const r of rows) {
      const g: { name: string; rows: Dict[]; qty: number; value: number; expired: number; next?: string } = m.get(r.item_name) ?? { name: r.item_name, rows: [], qty: 0, value: 0, expired: 0 };
      g.rows.push(r); g.qty += Number(r.quantity ?? 0); g.value += Number(r.value ?? 0);
      if (r.expired) g.expired += Number(r.quantity ?? 0);
      else if (r.expiry_date && (!g.next || r.expiry_date < g.next)) g.next = r.expiry_date;
      m.set(r.item_name, g);
    }
    return [...m.values()];
  }, [data, search]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Section title={`${DEPT_LABEL[dept] ?? dept} ${history ? "expired, history" : "stock"} (${groups.length} items, ${rows.length} batches)`} actions={<CsvButton filename={`${dept.toLowerCase()}-${history ? "expired" : "stock"}.csv`} rows={rows} />}>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="h-9 max-w-xs" placeholder="Search item or batch" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Show" value={history ? "history" : "live"} onChange={(e) => setHistory(e.target.value === "history")}>
          <option value="live">In stock, in date</option><option value="history">Expired (history)</option>
        </select>
      </div>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (rows.length === 0 ? <Empty>{history ? "Nothing expired here." : "Nothing in date on this store's shelves."}</Empty> : (
        <Table>
          <TableHeader><TableRow>
            <TableHead>Item</TableHead><TableHead>Batch</TableHead><TableHead>Expiry</TableHead><TableHead className="text-right">Qty</TableHead>
            <TableHead className="text-right">Unit cost</TableHead><TableHead className="text-right">Selling price</TableHead>
            <TableHead className="text-right">Margin each</TableHead><TableHead className="text-right">Value</TableHead><TableHead />
          </TableRow></TableHeader>
          <TableBody>{groups.map((g) => {
            const one = g.rows.length === 1;
            const show = one || !!open[g.name] || !!search;
            const r0 = g.rows[0];
            return (
              <Fragment key={g.name}>
                <TableRow className={`cursor-pointer hover:bg-muted/50 ${one && r0.expired ? "text-red-600" : ""}`} aria-expanded={one ? undefined : show}
                          onClick={() => (one ? onAdjust(r0) : setOpen((o) => ({ ...o, [g.name]: !o[g.name] })))}>
                  <TableCell className="max-w-[280px] font-medium">{g.name}{r0.item_code && <span className="block font-mono text-xs font-normal text-muted-foreground">{r0.item_code}</span>}</TableCell>
                  <TableCell className="text-xs">{one ? <span className="font-mono">{r0.batch_number ?? "—"}</span>
                    : <span className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-primary"><ChevronRight className={`h-3.5 w-3.5 transition-transform ${show ? "rotate-90" : ""}`} />{g.rows.length} batches</span>}</TableCell>
                  <TableCell>{one ? (r0.expiry_date ? fmtDate(r0.expiry_date) : "—") : <>{g.next ? <>first {fmtDate(g.next)}</> : "—"}{g.expired > 0 && <span className="block text-xs text-red-600">{num(g.expired)} expired</span>}</>}</TableCell>
                  <TableCell className="text-right font-semibold">{num(g.qty)}</TableCell>
                  <TableCell className="text-right">{one ? (r0.unit_cost ? <Amount value={r0.unit_cost} /> : <span className="text-xs text-amber-600">no cost</span>) : ""}</TableCell>
                  <TableCell className="text-right">{one ? (Number(r0.sale_price) ? <Amount value={r0.sale_price} /> : <span className="text-xs text-muted-foreground">-</span>) : ""}</TableCell>
                  <TableCell className="text-right">{one ? <Margin cost={r0.unit_cost} price={r0.sale_price} /> : ""}</TableCell>
                  <TableCell className="text-right"><Amount value={g.value} blankZero /></TableCell>
                  <TableCell>{one && <Button size="sm" variant="outline" className="h-7 text-xs" data-tour-id="stock-adjust" onClick={() => onAdjust(r0)}>Adjust</Button>}</TableCell>
                </TableRow>
                {!one && show && g.rows.map((r) => (
                  <TableRow key={r.id} className={`cursor-pointer bg-muted/20 hover:bg-muted/50 ${r.expired ? "text-red-600" : ""}`} onClick={() => onAdjust(r)}>
                    <TableCell className="pl-8 text-xs text-muted-foreground">Batch</TableCell>
                    <TableCell className="font-mono text-xs">{r.batch_number ?? "—"}</TableCell>
                    <TableCell>{r.expiry_date ? fmtDate(r.expiry_date) : "—"}</TableCell>
                    <TableCell className="text-right">{num(r.quantity)}</TableCell>
                    <TableCell className="text-right">{r.unit_cost ? <Amount value={r.unit_cost} /> : <span className="text-xs text-amber-600">no cost</span>}</TableCell>
                    <TableCell className="text-right">{Number(r.sale_price) ? <Amount value={r.sale_price} /> : <span className="text-xs text-muted-foreground">-</span>}</TableCell>
                    <TableCell className="text-right"><Margin cost={r.unit_cost} price={r.sale_price} /></TableCell>
                    <TableCell className="text-right"><Amount value={r.value} blankZero /></TableCell>
                    <TableCell><Button size="sm" variant="outline" className="h-7 text-xs" data-tour-id="stock-adjust">Adjust</Button></TableCell>
                  </TableRow>
                ))}
              </Fragment>
            );
          })}</TableBody>
        </Table>
      ))}
    </Section>
  );
}

/** Selling price less unit cost, each and as a percentage of the price (red when selling at or below cost). */
function Margin({ cost, price }: { cost: unknown; price: unknown }) {
  const c = Number(cost ?? 0), p = Number(price ?? 0);
  if (!p || !c) return <span className="text-xs text-muted-foreground">-</span>;
  const m = p - c;
  return <span className={m <= 0 ? "font-medium text-red-600" : "text-emerald-700"}>{naira(m)} <span className="text-xs">({Math.round((m / p) * 1000) / 10}%)</span></span>;
}

/** Pricing tab of a store item (finance meeting, 9 Dec 2026): each batch's unit cost (what the supplier charged for
 *  one; values the shelf and is the cost when used) and selling price (what one is sold for, where it is sold), both
 *  editable, with the margin. Changing the cost of a batch the books hold revalues what is left of it in the books
 *  (Dr / Cr the store's stock against stock adjustments), with an audit record. */
function StorePricing({ batches }: { batches: Dict[] }) {
  const qc = useQueryClient();
  const api = useContext(StoreApiContext);
  const [edit, setEdit] = useState<Record<number, { unit_cost: string; sale_price: string }>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const field = (b: Dict, k: "unit_cost" | "sale_price") => edit[b.id]?.[k] ?? "";
  const set = (b: Dict, k: "unit_cost" | "sale_price", v: string) =>
    setEdit((e) => ({ ...e, [b.id]: { unit_cost: e[b.id]?.unit_cost ?? "", sale_price: e[b.id]?.sale_price ?? "", [k]: v } }));
  const save = async (b: Dict) => {
    const e = edit[b.id];
    if (!e || (!e.unit_cost && !e.sale_price)) return;
    if (e.unit_cost && b.in_books && Number(b.unit_cost) && Number(e.unit_cost) !== Number(b.unit_cost)
        && !(await askConfirm(`Change the unit cost from ${naira(b.unit_cost)} to ${naira(e.unit_cost)} each?\nThe ${num(b.quantity)} left of batch ${b.batch_number ?? ""} is revalued in the books.`))) return;
    setBusy(b.id);
    const r = await act(() => api.post(`/inventory/department-stock/${b.id}/prices`, {
      unit_cost: e.unit_cost || undefined, sale_price: e.sale_price || undefined }), "Prices saved");
    setBusy(null);
    if (r) {
      setEdit((x) => { const n = { ...x }; delete n[b.id]; return n; });
      qc.invalidateQueries({ queryKey: [api.prefix] });
    }
  };
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Unit cost is what the supplier charged for one: it values the shelf and is the cost when used. Selling price is what one is sold for.
        Type a new figure and press Save. A new unit cost on a batch the books hold revalues what is left of it.
      </p>
      <Table>
        <TableHeader><TableRow><TableHead>Batch</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Unit cost</TableHead>
          <TableHead className="text-right">Selling price</TableHead><TableHead className="text-right">Margin each</TableHead><TableHead className="text-right">Value</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>{batches.map((b) => (
          <TableRow key={b.id}>
            <TableCell className="font-mono text-xs">{b.batch_number ?? "—"}</TableCell>
            <TableCell className="text-right">{num(b.quantity)}</TableCell>
            <TableCell className="text-right">
              <div>{b.unit_cost ? naira(b.unit_cost) : <span className="text-xs text-amber-600">none</span>}</div>
              <Input type="number" min="0" step="0.01" className="ml-auto h-8 w-24" placeholder="new cost" value={field(b, "unit_cost")} onChange={(e) => set(b, "unit_cost", e.target.value)} />
            </TableCell>
            <TableCell className="text-right">
              <div>{Number(b.sale_price) ? naira(b.sale_price) : <span className="text-xs text-muted-foreground">none</span>}</div>
              <Input type="number" min="0" step="0.01" className="ml-auto h-8 w-24" placeholder="new price" value={field(b, "sale_price")} onChange={(e) => set(b, "sale_price", e.target.value)} />
            </TableCell>
            <TableCell className="text-right"><Margin cost={field(b, "unit_cost") || b.unit_cost} price={field(b, "sale_price") || b.sale_price} /></TableCell>
            <TableCell className="text-right"><Amount value={b.value ?? Number(b.quantity ?? 0) * Number(b.unit_cost ?? 0)} blankZero /></TableCell>
            <TableCell>{(field(b, "unit_cost") || field(b, "sale_price")) && <Button size="sm" className="h-8" disabled={busy === b.id} onClick={() => void save(b)}>Save</Button>}</TableCell>
          </TableRow>
        ))}</TableBody>
      </Table>
    </>
  );
}

/** The department-store item panel: the same shape as Pharmacy › Inventory — Detail, Stock (batches), Pricing,
 *  Trend, Bin card, and Adjust / Receive — so a reagent or vaccine reads like a drug does. */
export function DeptAdjust({ item: given, onClose, initialTab }: { item: Dict | null; onClose: () => void;
  /** "adjust" opens straight on Receive new stock (the card's Refill button). */
  initialTab?: "detail" | "adjust" }) {
  const qc = useQueryClient();
  const api = useContext(StoreApiContext);
  const [tab, setTab] = useState("detail");
  // the batch being worked on (an item can have several batches on the shelf); its full record is loaded
  const [batchId, setBatchId] = useState<number | null>(null);
  // Adjust / Receive is two things: receive a new delivery (a new batch, like Add item) or record a movement on a
  // batch already on the shelf. Receiving is the default — it is what staff reach for most.
  const [mode, setMode] = useState<"receive" | "move">("receive");
  const [rf, setRf] = useState({ item_code: "", batch_number: "", manufacture_date: "", expiry_date: "", quantity: "", unit_cost: "", reorder_level: "" });
  const [rfFree, setRfFree] = useState(false);
  useEffect(() => {
    setBatchId(given?.id ?? null); setTab(initialTab ?? "detail"); setMode("receive"); setRfFree(false);
    setRf({ item_code: given?.item_code ?? "", batch_number: "", manufacture_date: "", expiry_date: "", quantity: "", unit_cost: "",
      reorder_level: given?.reorder_level != null ? String(given.reorder_level) : "" });
  }, [given?.id, initialTab]);
  const { data: full } = useStore<Dict>(["dept-item", batchId], `/inventory/department-stock/${batchId}`, undefined, !!given && batchId != null);
  const item: Dict | null = given ? { ...given, ...(full ?? {}) } : null;
  const [f, setF] = useState({ move_type: "ISSUE", quantity: "", unit_cost: "", reason: "", batch_number: "", expiry_date: "", manufacture_date: "" });
  const [picked, setPicked] = useState<UsePick[]>([]);       // the patients a use was for
  const [allBatches, setAllBatches] = useState(false);
  useEffect(() => { setPicked([]); setAllBatches(false); }, [given?.id]);
  const [busy, setBusy] = useState(false);
  const { data: history } = useStore<Dict[]>(["dept-moves", item?.id], `/inventory/department-stock/${item?.id}/moves`, undefined, !!item);
  const move = MOVES.find((m) => m.value === f.move_type)!;
  const q = Number(f.quantity || 0);
  const cur = Number(item?.quantity ?? 0);
  const after = f.move_type === "COUNT" ? q : f.move_type === "RECEIVE" ? cur + Math.abs(q)
    : f.move_type === "CORRECTION" ? cur + q : cur - Math.abs(q);
  const cost = Number(f.unit_cost || item?.unit_cost || 0);

  // Every batch of this item on the shelf (the panel groups them, like a drug's batches).
  const batches: Dict[] = (full?.batches ?? (item ? [item] : [])) as Dict[];

  // The server sends them newest delivery first: in date with stock, then expired, then used up (the lab, 12 Dec 2026:
  // "they have to scroll through expired older batches").
  const isOld = (b: Dict) => !!b.expired || (!!b.expiry_date && b.expiry_date < today());
  const good = batches.filter((b) => Number(b.quantity) > 0 && !isOld(b));
  // the shelf is what is in date: expired and used up batches are the item's history
  const totalQty = good.reduce((n, b) => n + Number(b.quantity ?? 0), 0);
  const totalValue = good.reduce((n, b) => n + Number(b.value ?? Number(b.quantity ?? 0) * Number(b.unit_cost ?? 0)), 0);
  const oldStock = batches.filter((b) => Number(b.quantity) > 0 && isOld(b));
  const usedUp = batches.filter((b) => Number(b.quantity) <= 0);
  const firstToExpire = good.length > 1 ? [...good].filter((b) => b.expiry_date).sort((a, b) => (a.expiry_date < b.expiry_date ? -1 : 1))[0]?.id : undefined;
  const past = oldStock.length + usedUp.length;
  const shownBatches = allBatches || good.length === 0 ? batches : good;
  const nextExpiry = good.map((b) => b.expiry_date).filter(Boolean).sort()[0];
  const pick = (p: UsePick[]) => { setPicked(p); setF((x) => ({ ...x, quantity: p.length ? String(p.length) : "" })); };
  const forPatients = f.move_type === "ISSUE" && picked.length > 0;

  // In / out by month from the movement history — the department's trend without a chart library.
  const trend = useMemo(() => {
    const m = new Map<string, { in: number; out: number }>();
    for (const h of history ?? []) {
      const d = h.created_at ? String(h.created_at).slice(0, 7) : "—";
      const row = m.get(d) ?? { in: 0, out: 0 };
      const qty = Math.abs(Number(h.quantity ?? 0));
      if (["RECEIVE", "CORRECTION"].includes(h.move_type) && Number(h.quantity) >= 0) row.in += qty;
      else row.out += qty;
      m.set(d, row);
    }
    return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 12);
  }, [history]);
  const maxMove = Math.max(1, ...trend.map((t) => Math.max(t[1].in, t[1].out)));

  const submit = async () => {
    setBusy(true);
    const r = await act(() => api.post(`/inventory/department-stock/${item!.id}/adjust`, {
      move_type: f.move_type, quantity: f.quantity, reason: f.reason,
      uses: forPatients ? picked.map((p) => ({ patient_id: p.patient_id, lab_order_id: p.lab_order_id ?? undefined, service: p.service ?? undefined })) : undefined,
      unit_cost: f.unit_cost || undefined,
      batch_number: f.batch_number || undefined, expiry_date: f.expiry_date || undefined, manufacture_date: f.manufacture_date || undefined }),
      f.move_type === "DETAILS" ? "Batch details corrected" : "Stock updated");
    setBusy(false);
    if (r) { qc.invalidateQueries({ queryKey: [api.prefix] }); qc.invalidateQueries({ queryKey: ["stores"] }); setPicked([]); setF({ move_type: "ISSUE", quantity: "", unit_cost: "", reason: "", batch_number: "", expiry_date: "", manufacture_date: "" }); onClose(); }
  };
  // Receive a new delivery = a new batch on this item's shelf (same as Add item, item already chosen).
  const receiveSubmit = async () => {
    setBusy(true);
    const r = await act(() => api.post(`/inventory/departments/${item!.department}/items`, {
      item_name: item!.item_name, item_code: rf.item_code || undefined, batch_number: rf.batch_number || undefined,
      manufacture_date: rf.manufacture_date || undefined, expiry_date: rf.expiry_date || undefined, quantity: rf.quantity || undefined,
      unit_cost: rfFree ? undefined : rf.unit_cost || undefined, free: rfFree || undefined,
      reorder_level: rf.reorder_level || undefined }), rfFree ? "Free stock received" : "Stock received");
    setBusy(false);
    if (r) { qc.invalidateQueries({ queryKey: [api.prefix] }); onClose(); }
  };

  // The movement choices, less RECEIVE — receiving now has its own form above.
  const moveOpts = MOVES.filter((m) => m.value !== "RECEIVE");
  const footer = tab !== "adjust" ? undefined
    : mode === "receive"
      ? <Button disabled={busy || !rf.quantity} onClick={receiveSubmit}>{busy ? "Saving…" : rfFree ? "Add free stock" : "Add stock"}</Button>
      : f.move_type === "DETAILS"
        ? <Button disabled={busy || !(f.batch_number.trim() || f.expiry_date || f.manufacture_date)} onClick={submit}>{busy ? "Saving…" : "Save details"}</Button>
      : <Button disabled={busy || !f.quantity || (!f.reason.trim() && !forPatients) || after < 0 || after === cur} onClick={submit}>{busy ? "Saving…" : "Save movement"}</Button>;

  const cell = "px-2 py-1.5";
  return (
    <DetailSheet open={!!item} onOpenChange={(o) => !o && onClose()} title={item ? item.item_name : ""}
                 description={item ? `${DEPT_LABEL[item.department] ?? item.department}${item.item_code ? ` · ${item.item_code}` : ""} · ${num(totalQty)} on the shelf` : undefined}
                 footer={footer}>
      {item && (
        <Tabs value={tab} onValueChange={setTab} className="space-y-3">
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="detail">Detail</TabsTrigger>
            <TabsTrigger value="stock">Stock ({good.length})</TabsTrigger>
            <TabsTrigger value="pricing">Pricing</TabsTrigger>
            <TabsTrigger value="uses">Used for</TabsTrigger>
            <TabsTrigger value="trend">Trend</TabsTrigger>
            <TabsTrigger value="bincard">Bin card</TabsTrigger>
            <TabsTrigger value="adjust" data-tour-id="stock-adjust-tab">Adjust / Receive</TabsTrigger>
          </TabsList>

          {/* ── Detail ── */}
          <TabsContent value="detail" className="mt-0 space-y-3">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">On the shelf</p><p className="font-semibold">{num(totalQty)}</p></div>
              <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Value at cost</p><p className="font-semibold">{naira(totalValue)}</p></div>
              <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Unit cost</p><p className="font-semibold">{item.unit_cost ? naira(item.unit_cost) : "none set"}</p></div>
              <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">In the books</p><p className="font-semibold">{item.in_books ? "Yes" : "Not yet"}</p></div>
              <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Reorder level</p><p className="font-semibold">{item.reorder_level != null ? num(item.reorder_level) : "—"}</p></div>
              <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Manufactured</p><p className="font-semibold">{item.manufacture_date ? fmtDate(item.manufacture_date) : "—"}</p></div>
              <div className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">Nearest expiry</p><p className="font-semibold">{nextExpiry ? fmtDate(nextExpiry) : "—"}</p></div>
            </div>
            {item.reorder_level != null && totalQty <= Number(item.reorder_level) && (
              <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs dark:border-amber-500/40 dark:bg-amber-500/10">
                At or below the reorder level — time to reorder. Record the delivery with Adjust / Receive when it arrives.
              </div>
            )}
          </TabsContent>

          {/* ── Stock (batches) ── */}
          <TabsContent value="stock" className="mt-0">
            <Table>
              <TableHeader><TableRow><TableHead>Batch</TableHead><TableHead>Made</TableHead><TableHead>Expiry</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Unit cost</TableHead><TableHead className="text-right">Value</TableHead></TableRow></TableHeader>
              <TableBody>{shownBatches.map((b) => (
                <TableRow key={b.id} className={b.expired || (b.expiry_date && b.expiry_date < today()) ? "text-red-600" : ""}>
                  <TableCell className="font-mono text-xs">{b.batch_number ?? "—"}{b.is_free && <span className="ml-1 rounded bg-emerald-100 px-1 font-sans text-[10px] font-medium text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200">FREE</span>}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{b.manufacture_date ? fmtDate(b.manufacture_date) : "—"}</TableCell>
                  <TableCell>{b.expiry_date ? fmtDate(b.expiry_date) : "—"}</TableCell>
                  <TableCell className="text-right">{num(b.quantity)}</TableCell>
                  <TableCell className="text-right">{b.is_free ? <span className="text-xs text-emerald-700 dark:text-emerald-300">free</span> : b.unit_cost ? naira(b.unit_cost) : <span className="text-xs text-amber-600">no cost</span>}</TableCell>
                  <TableCell className="text-right"><Amount value={b.value ?? Number(b.quantity ?? 0) * Number(b.unit_cost ?? 0)} blankZero /></TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
            {past > 0 && good.length > 0 && (
              <button type="button" onClick={() => setAllBatches((v) => !v)} className="mt-2 text-xs text-primary hover:underline">
                {allBatches ? "Hide" : "Show"} the history: {past} expired or used up batch{past === 1 ? "" : "es"}
              </button>
            )}
          </TabsContent>

          {/* ── Used for (patients) ── */}
          <TabsContent value="uses" className="mt-0">
            {tab === "uses" && <ItemUses dept={item.department} item={item.item_name} />}
          </TabsContent>

          {/* ── Pricing ── */}
          <TabsContent value="pricing" className="mt-0 space-y-2">
            <StorePricing batches={batches} />
          </TabsContent>

          {/* ── Trend ── */}
          <TabsContent value="trend" className="mt-0 space-y-2">
            <p className="text-xs text-muted-foreground">Received and used by month, from the movement history.</p>
            {trend.length === 0 ? <Empty>No movements yet.</Empty> : (
              <div className="space-y-1.5">
                {trend.map(([m, v]) => (
                  <div key={m} className="flex items-center gap-2 text-xs">
                    <span className="w-16 shrink-0 text-muted-foreground">{m}</span>
                    <div className="flex-1 space-y-0.5">
                      <div className="flex items-center gap-1"><span className="h-2 rounded-sm bg-green-500/70" style={{ width: `${(v.in / maxMove) * 100}%` }} /><span className="text-green-700 dark:text-green-400">{v.in ? `+${num(v.in)}` : ""}</span></div>
                      <div className="flex items-center gap-1"><span className="h-2 rounded-sm bg-rose-500/70" style={{ width: `${(v.out / maxMove) * 100}%` }} /><span className="text-rose-700 dark:text-rose-400">{v.out ? `-${num(v.out)}` : ""}</span></div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          {/* ── Bin card ── */}
          <TabsContent value="bincard" className="mt-0">
            {(history ?? []).length === 0 ? <Empty>No movements yet.</Empty> : (
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-xs tabular-nums">
                  <thead className="bg-muted/40"><tr className="text-left uppercase tracking-wide text-muted-foreground">
                    <th className={cell}>Date</th><th className={cell}>Movement</th><th className={`${cell} text-right`}>In</th><th className={`${cell} text-right`}>Out</th><th className={`${cell} text-right`}>Balance</th><th className={cell}>Reason</th>
                  </tr></thead>
                  <tbody>{(history ?? []).map((m) => {
                    const isIn = ["RECEIVE", "CORRECTION"].includes(m.move_type) && Number(m.quantity) >= 0;
                    const qv = Math.abs(Number(m.quantity ?? 0));
                    return (
                      <tr key={m.id} className="border-t">
                        <td className={`${cell} whitespace-nowrap`}>{fmtDate(m.created_at)}</td>
                        <td className={cell}>{m.move_type.replace(/_/g, " ").toLowerCase()}{m.journal_number ? ` · ${m.journal_number}` : ""}</td>
                        <td className={`${cell} text-right text-green-600 dark:text-green-400`}>{isIn ? num(qv) : ""}</td>
                        <td className={`${cell} text-right`}>{isIn ? "" : num(qv)}</td>
                        <td className={`${cell} text-right font-medium`}>{num(m.quantity_after)}</td>
                        <td className={`${cell} max-w-[200px]`}>{m.used_for || m.reason}{m.used_for && m.reason && <span className="block text-muted-foreground">{m.reason}</span>}</td>
                      </tr>
                    );
                  })}</tbody>
                </table>
              </div>
            )}
            <p className="mt-1 text-[11px] text-muted-foreground">Every receipt (in) and issue/write-off (out) in date order, with the shelf balance after each.</p>
          </TabsContent>

          {/* ── Adjust / Receive ── */}
          <TabsContent value="adjust" className="mt-0 space-y-3" data-tour-id="stock-move-type">
            <div className="inline-flex rounded-md border p-0.5 text-xs">
              <button type="button" onClick={() => setMode("receive")}
                      className={`rounded px-3 py-1 ${mode === "receive" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>Receive new stock</button>
              <button type="button" onClick={() => setMode("move")}
                      className={`rounded px-3 py-1 ${mode === "move" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>Record a movement</button>
            </div>

            {mode === "receive" ? (
              /* A new delivery — adds a new batch of this item to the shelf, the same as Add item. */
              <div className="space-y-3">
                <StockKindChoice free={rfFree} onChange={setRfFree} />
                <p className="text-xs text-muted-foreground">A new delivery of <span className="font-medium text-foreground">{item.item_name}</span> — enter the batch and quantity received. It is added as a new batch on the {DEPT_LABEL[item.department] ?? item.department} shelf.</p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1"><Label className="text-xs">Code</Label><Input value={rf.item_code} onChange={(e) => setRf({ ...rf, item_code: e.target.value })} /></div>
                  <div className="space-y-1"><Label className="text-xs">Batch</Label><Input placeholder="batch no." value={rf.batch_number} onChange={(e) => setRf({ ...rf, batch_number: e.target.value })} /></div>
                  <div className="space-y-1"><Label className="text-xs">Manufactured</Label><Input type="date" value={rf.manufacture_date} onChange={(e) => setRf({ ...rf, manufacture_date: e.target.value })} /></div>
                  <div className="space-y-1"><Label className="text-xs">Expiry</Label><Input type="date" value={rf.expiry_date} onChange={(e) => setRf({ ...rf, expiry_date: e.target.value })} /></div>
                  <div className="space-y-1"><Label className="text-xs">Quantity received</Label><Input type="number" value={rf.quantity} onChange={(e) => setRf({ ...rf, quantity: e.target.value })} /></div>
                  <div className="space-y-1"><Label className="text-xs">Unit cost</Label>{rfFree
                    ? <Input disabled value="Free (nil cost)" />
                    : <Input type="number" placeholder={item.unit_cost ? String(item.unit_cost) : "0"} value={rf.unit_cost} onChange={(e) => setRf({ ...rf, unit_cost: e.target.value })} />}</div>
                  <div className="space-y-1"><Label className="text-xs">Reorder level</Label><Input type="number" value={rf.reorder_level} onChange={(e) => setRf({ ...rf, reorder_level: e.target.value })} /></div>
                </div>
                {rf.quantity && Number(rf.quantity) > 0 && (
                  <div className="rounded-md border px-3 py-2 text-sm">Adds <span className="font-semibold">{num(rf.quantity)}</span> to the shelf · {rfFree ? "free, at nil cost" : `${naira(Number(rf.quantity) * Number(rf.unit_cost || item.unit_cost || 0))} at cost`}{item.in_books ? " · posts a journal" : " · not in the books yet"}</div>
                )}
              </div>
            ) : (
              /* A movement on a batch already on the shelf. */
              <div className="space-y-3">
                {batches.length > 1 && (
                  <div className="space-y-1"><Label className="text-xs">Batch</Label>
                    <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={String(batchId ?? "")} onChange={(e) => setBatchId(Number(e.target.value))}>
                      {([["On the shelf, newest first", good], ["Expired (history)", oldStock], ["Used up", usedUp]] as [string, Dict[]][]).filter(([, l]) => l.length).map(([g, l]) => (
                        <optgroup key={g} label={g}>
                          {l.map((b) => <option key={b.id} value={b.id}>{b.batch_number ?? "no batch no."}, {num(b.quantity)} on the shelf{b.expiry_date ? `, expires ${fmtDate(b.expiry_date)}` : ""}{b.id === firstToExpire ? " (expires first)" : ""}</option>)}
                        </optgroup>
                      ))}
                    </select></div>
                )}
                <div className="grid grid-cols-3 gap-2 rounded-md border px-3 py-2 text-xs">
                  <div>On the shelf<div className="text-sm font-semibold">{num(item.quantity)}</div></div>
                  <div>Unit cost<div className="text-sm font-semibold">{item.unit_cost ? naira(item.unit_cost) : "none"}</div></div>
                  <div>In the books<div className="text-sm font-semibold">{item.in_books ? "Yes" : "Not yet"}</div></div>
                </div>
                <div className="space-y-1"><Label className="text-xs">What happened</Label>
                  <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.move_type} onChange={(e) => setF({ ...f, move_type: e.target.value })}>
                    {moveOpts.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                  <p className="text-xs text-muted-foreground">{move.hint}</p>
                </div>
                {f.move_type === "ISSUE" && (
                  <div className="space-y-1"><Label className="text-xs">Used for which patients</Label>
                    <UsedForPicker dept={item.department} item={item.item_name} picked={picked} onChange={pick} /></div>
                )}
                {f.move_type === "DETAILS" ? (
                  <div className="grid grid-cols-3 gap-3" data-tour-id="stock-batch-details">
                    <div className="space-y-1"><Label className="text-xs">Batch</Label><Input placeholder={item.batch_number ?? "batch no."} value={f.batch_number} onChange={(e) => setF({ ...f, batch_number: e.target.value })} /></div>
                    <div className="space-y-1"><Label className="text-xs">Expiry{item.expiry_date ? ` (now ${fmtDate(item.expiry_date)})` : ""}</Label><Input type="date" value={f.expiry_date} onChange={(e) => setF({ ...f, expiry_date: e.target.value })} /></div>
                    <div className="space-y-1"><Label className="text-xs">Manufactured</Label><Input type="date" value={f.manufacture_date} onChange={(e) => setF({ ...f, manufacture_date: e.target.value })} /></div>
                    <p className="col-span-3 text-xs text-muted-foreground">Leave a box empty to keep what is there. Roy Books' copy of the batch changes with it.</p>
                  </div>
                ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1"><Label className="text-xs">{f.move_type === "COUNT" ? "Quantity counted" : "Quantity"}</Label>
                    <Input type="number" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></div>
                  <div className="space-y-1"><Label className="text-xs">Unit cost (blank = current)</Label>
                    <Input type="number" placeholder={item.unit_cost ? String(item.unit_cost) : "0"} value={f.unit_cost} onChange={(e) => setF({ ...f, unit_cost: e.target.value })} /></div>
                </div>
                )}
                <div className="space-y-1"><Label className="text-xs">{forPatients ? "Note (optional)" : "Reason"}</Label><Input placeholder={forPatients ? "The patients and their tests are recorded for you" : "e.g. Quality control, monthly count"} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
                {f.quantity && f.move_type !== "DETAILS" && (
                  <div className={`rounded-md border px-3 py-2 text-sm ${after < 0 ? "border-red-400 text-red-600" : ""}`}>
                    {num(cur)} → <span className="font-semibold">{num(after)}</span> on the shelf · {naira(Math.abs(after - cur) * cost)} at cost
                    {item.in_books ? " · posts a journal" : " · not in the books yet"}
                  </div>
                )}
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}
    </DetailSheet>
  );
}

export function DeptAdd({ open, dept, onClose, initialName, initialItem }: { open: boolean; dept: string; onClose: () => void; initialName?: string;
  /** From a quick-add chip: the name, code and last known cost are filled in. */
  initialItem?: { item_name: string; item_code?: string | null; unit_cost?: number | string | null } }) {
  const qc = useQueryClient();
  const api = useContext(StoreApiContext);
  const blank = { department: dept, item_name: "", item_code: "", batch_number: "", manufacture_date: "", expiry_date: "", quantity: "", unit_cost: "", reorder_level: "" };
  const [f, setF] = useState(blank);
  const [free, setFree] = useState(false);
  const [busy, setBusy] = useState(false);
  // Opened from a "known item" chip (e.g. a vaccine from the records) — start with its name filled in
  // so staff pick a quantity and receive it instead of retyping the name.
  useEffect(() => { if (open && initialName) setF((p) => ({ ...p, item_name: initialName })); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, initialName]);
  useEffect(() => {
    if (open && initialItem) setF((p) => ({ ...p, item_name: initialItem.item_name, item_code: initialItem.item_code ?? p.item_code,
      unit_cost: initialItem.unit_cost != null ? String(Math.round(Number(initialItem.unit_cost) * 100) / 100) : p.unit_cost }));
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [open, initialItem]);
  // Known items, so staff pick from what is already in the system instead of retyping (ACE-style, the same
  // CatalogCombobox the clinical order panels use): choosing one prefills the code, unit cost and reorder level.
  const pick = (c: Dict) => setF((prev) => ({ ...prev, item_name: c.item_name ?? prev.item_name, item_code: c.item_code ?? prev.item_code,
    unit_cost: c.unit_cost != null ? String(c.unit_cost) : prev.unit_cost,
    reorder_level: c.reorder_level != null ? String(c.reorder_level) : prev.reorder_level }));
  const submit = async () => {
    setBusy(true);
    const r = await act(() => api.post(`/inventory/departments/${f.department || dept}/items`, { ...f, department: undefined,
      manufacture_date: f.manufacture_date || undefined, expiry_date: f.expiry_date || undefined, quantity: f.quantity || undefined, unit_cost: free ? undefined : f.unit_cost || undefined, free: free || undefined, reorder_level: f.reorder_level || undefined }), free ? "Free stock added" : "Item added");
    setBusy(false);
    if (r) { qc.invalidateQueries({ queryKey: [api.prefix] }); setF(blank); setFree(false); onClose(); }
  };
  return (
    <DetailSheet open={open} onOpenChange={(o) => !o && onClose()} title="Add an item to a department store"
                 footer={<Button disabled={busy || !f.item_name.trim()} onClick={submit}>{busy ? "Saving…" : "Add item"}</Button>}>
      <div className="space-y-3">
        <div className="space-y-1"><Label className="text-xs">Department</Label>
          <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.department || dept} onChange={(e) => setF({ ...f, department: e.target.value })}>
            {Object.entries(DEPT_LABEL).filter(([k]) => k !== "PHARMACY").map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <p className="text-xs text-muted-foreground">Pharmacy stock is received in Pharmacy › Inventory.</p>
        </div>
        <StockKindChoice free={free} onChange={setFree} />
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label className="text-xs">Item</Label>
            <CatalogCombobox
              value={f.item_name}
              onChange={(v) => setF({ ...f, item_name: v })}
              onSelect={(o) => pick(o.raw)}
              queryKey={`dept-catalog-${f.department || dept}`}
              fetcher={(qq) => api.get("/inventory/catalog", { department: f.department || dept, q: qq })}
              mapResults={(d) => (d?.items ?? []).map((x: Dict, i: number) => ({
                id: `${x.item_name}-${i}`, label: x.item_name,
                sublabel: [x.item_code, x.unit_cost != null ? naira(x.unit_cost) : null].filter(Boolean).join(" · "),
                raw: x,
              }))}
              placeholder="Search items, or type a new one…"
              emptyLabel="No matching item on file"
            />
          </div>
          <div className="space-y-1"><Label className="text-xs">Code</Label><Input value={f.item_code} onChange={(e) => setF({ ...f, item_code: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Batch</Label><Input value={f.batch_number} onChange={(e) => setF({ ...f, batch_number: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Manufactured</Label><Input type="date" value={f.manufacture_date} onChange={(e) => setF({ ...f, manufacture_date: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Expiry</Label><Input type="date" value={f.expiry_date} onChange={(e) => setF({ ...f, expiry_date: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Quantity on the shelf</Label><Input type="number" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Unit cost</Label>{free
            ? <Input disabled value="Free (nil cost)" />
            : <Input type="number" value={f.unit_cost} onChange={(e) => setF({ ...f, unit_cost: e.target.value })} />}</div>
          <div className="space-y-1"><Label className="text-xs">Reorder level</Label><Input type="number" value={f.reorder_level} onChange={(e) => setF({ ...f, reorder_level: e.target.value })} /></div>
        </div>
      </div>
    </DetailSheet>
  );
}


/** What the department used - for Immunisation, the vaccines given (from the vaccination records), to set against stock. */
function DeptUsage({ dept }: { dept: string }) {
  const { data } = useStore<Dict>(["dept-usage", dept], `/inventory/departments/${dept}/usage`);
  const rows: Dict[] = data?.rows ?? [];
  if (!rows.length) return null;
  return (
    <Section title={data?.title ?? "Usage"} actions={<CsvButton filename={`${dept.toLowerCase()}-usage.csv`} rows={rows} />}>
      <p className="mb-2 text-xs text-muted-foreground">From the vaccination records. Each vaccine given should come off the store: record it with Adjust › Used / issued, or count the store.</p>
      <Table>
        <TableHeader><TableRow><TableHead>Vaccine</TableHead><TableHead className="text-right">Given (all time)</TableHead><TableHead className="text-right">This year</TableHead>
          <TableHead className="text-right">Last 90 days</TableHead><TableHead>Last given</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map((r) => (
          <TableRow key={r.item}><TableCell className="max-w-[300px] truncate">{r.item}</TableCell><TableCell className="text-right">{num(r.given)}</TableCell>
            <TableCell className="text-right">{num(r.this_year)}</TableCell><TableCell className="text-right">{num(r.last_90_days)}</TableCell>
            <TableCell>{r.last_given ? fmtDate(r.last_given) : "—"}</TableCell></TableRow>
        ))}</TableBody>
      </Table>
    </Section>
  );
}

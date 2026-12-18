import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useDrill } from "@/components/books/drill-context";
import { DrillLink } from "@/components/books/kit";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { BooksShell } from "@/components/books/BooksShell";
import { StockMatch } from "@/components/books/StockMatch";
import { UnitCostsPanel } from "@/components/books/UnitCostsPanel";
import { DepartmentStock, DeptAdjust, DeptBar } from "@/components/books/DepartmentStock";
import { BinCard } from "@/components/pharmacy/BinCard";
import {
  act, Amount, BatchPick, CsvButton, CustomerPick, DateRange, Empty, ErrorNote, JournalSheet, Loading, ProductPick, Section,
  Stat, StatusBadge, useBooks, useLines,
} from "@/components/books/kit";
import { books, Dict, fmtDate, monthStart, naira, num, today } from "@/lib/books-api";
import { askText } from "@/lib/ask";
import { RecallsPanel } from "@/components/recalls/RecallWorkspace";

const REASONS = ["DAMAGE", "EXPIRY", "SHORTAGE", "EXCESS", "COUNT_CORRECTION", "DATA_CORRECTION", "OTHER"];

export default function BooksStock() {
  const [params, setParams] = useSearchParams();
  // Land on Stock status — the position view, scoped to the department in the bar — the way ACE's books do, instead of
  // the "By department" rollup that read as a confusing wall of numbers first.
  const [tab, setTab] = useState(params.get("tab") ?? "status");
  // a link to ?tab=... (e.g. from Pharmacy says / Roy Books says) switches the tab while the page is open
  const tabParam = params.get("tab");
  useEffect(() => { if (tabParam) setTab(tabParam); }, [tabParam]);
  // "Adjust" on a stock row opens the adjustment form already on that product (and batch)
  const [prefill, setPrefill] = useState<{ product: Dict; batch?: Dict | null } | null>(null);
  const adjustFor = (product: Dict, batch?: Dict | null) => { setPrefill({ product, batch }); open("new", "adjustment"); };
  // one department for every tab: Pharmacy, Laboratory, Immunisation, Urology, Ward, Theatre...
  const dept = params.get("dept") ?? "PHARMACY";
  const setDept = (d: string) => open("dept", d === "PHARMACY" ? null : d);
  const [storeItem, setStoreItem] = useState<Dict | null>(null);
  const open = (k: string, v: string | null) => { const p = new URLSearchParams(params); v ? p.set(k, v) : p.delete(k); setParams(p, { replace: true }); };
  return (
    <BooksShell title="Stock"
                actions={<>
                  <Button size="sm" onClick={() => open("new", "adjustment")}><Plus className="mr-1 h-4 w-4" />Adjustment</Button>
                  <Button size="sm" variant="outline" onClick={() => open("new", "loan")}>Lend stock</Button>
                  <Button size="sm" variant="outline" onClick={() => open("new", "count")}>Start stock count</Button>
                </>}>
      <DeptBar value={dept} onChange={setDept} />
      <Tabs value={tab} onValueChange={setTab}>
        {/* Position first (status, valuation, batches), then movement/costs, then workflow (counts, loans, recalls)
            and the cross-department rollups last — the ACE ordering, so the common views are where the eye lands. */}
        <TabsList className="h-auto flex-wrap gap-1 p-1.5 [&>button]:min-h-10 [&>button]:px-4 [&>button]:text-[15px] [&>button]:font-semibold">
          <TabsTrigger value="status" data-tour-id="books-stock-status">Stock status</TabsTrigger>
          <TabsTrigger value="valuation" data-tour-id="books-stock-valuation">Valuation</TabsTrigger>
          <TabsTrigger value="batches" data-tour-id="books-stock-batches">Batches & expiry</TabsTrigger>
          <TabsTrigger value="activity" data-tour-id="books-stock-activity">Unit activity</TabsTrigger>
          <TabsTrigger value="costs" data-tour-id="books-stock-costs">Unit costs</TabsTrigger>
          <TabsTrigger value="adjustments" data-tour-id="books-stock-adjustments">Adjustments</TabsTrigger>
          <TabsTrigger value="counts" data-tour-id="books-stock-counts">Stock counts</TabsTrigger>
          <TabsTrigger value="loans" data-tour-id="books-stock-loans">Stock on loan</TabsTrigger>
          <TabsTrigger value="recalls" data-tour-id="books-stock-recalls">Recalls</TabsTrigger>
          <TabsTrigger value="departments" data-tour-id="books-stock-departments">All departments</TabsTrigger>
          <TabsTrigger value="reconciliation" data-tour-id="books-stock-reconciliation">Pharmacy &amp; books</TabsTrigger>
        </TabsList>
        <TabsContent value="departments"><DepartmentStock dept={dept} onAdjustPharmacy={(p) => adjustFor(p)} onItem={(sku) => open("item", sku)} /></TabsContent>
        <TabsContent value="reconciliation"><div className="space-y-4"><PharmacyOnly dept={dept} what="Pharmacy & books" /><StockReconciliation /><StockMatch /></div></TabsContent>
        <TabsContent value="status"><StockStatus dept={dept} onItem={(sku) => open("item", sku)} onStoreItem={setStoreItem} onAdjust={(p) => adjustFor(p)} /></TabsContent>
        <TabsContent value="valuation"><Valuation dept={dept} /></TabsContent>
        <TabsContent value="activity"><UnitActivity dept={dept} onItem={(sku) => open("item", sku)} /></TabsContent>
        <TabsContent value="batches"><Batches dept={dept} startExpired={params.get("show") === "expired"} onDraft={(id) => open("adjustment", id)} onTrace={(id) => open("batch", id)} onAdjust={(b) => adjustFor({ sku: b.sku, name: b.product_name }, b)} /></TabsContent>
        <TabsContent value="adjustments">{dept === "PHARMACY"
          ? <AdjustmentList dept={dept} onOpen={(id) => open("adjustment", id)} onNew={() => { setPrefill(null); open("new", "adjustment"); }} />
          : <div className="space-y-4"><StoreMovements dept={dept} /><AdjustmentList dept={dept} onOpen={(id) => open("adjustment", id)} onNew={() => { setPrefill(null); open("new", "adjustment"); }} /></div>}</TabsContent>
        <TabsContent value="costs"><UnitCostsPanel dept={dept} /></TabsContent>
        <TabsContent value="counts"><div className="space-y-4"><PharmacyOnly dept={dept} what="Stock counts" /><CountOverview onStart={() => open("new", "count")} /><CountList onOpen={(id) => open("count", id)} /></div></TabsContent>
        <TabsContent value="loans"><PharmacyOnly dept={dept} what="Stock lent and borrowed" /><LoanList onOpen={(id) => open("loan", id)} /></TabsContent>
        <TabsContent value="recalls"><PharmacyOnly dept={dept} what="Recalls" /><RecallsPanel /></TabsContent>
      </Tabs>
      <DeptAdjust item={storeItem} onClose={() => setStoreItem(null)} />
      <AdjustmentForm open={params.get("new") === "adjustment"} prefill={prefill} onClose={(id) => { setPrefill(null); open("new", null); if (id) open("adjustment", id); }} />
      <LoanForm open={params.get("new") === "loan"} onClose={() => open("new", null)} />
      <CountStart open={params.get("new") === "count"} onClose={(id) => { open("new", null); if (id) open("count", id); }} />
      <AdjustmentDetail id={params.get("adjustment")} onClose={() => open("adjustment", null)} />
      <CountSheet id={params.get("count")} onClose={() => open("count", null)} />
      <LoanDetail id={params.get("loan")} onClose={() => open("loan", null)} />
      <BatchTrace id={params.get("batch")} onClose={() => open("batch", null)} onRecall={() => { const p = new URLSearchParams(params); p.delete("batch"); p.set("tab", "recalls"); p.set("new", "recall"); setTab("recalls"); setParams(p, { replace: true }); }} />
      <ItemMovements sku={params.get("item")} onClose={() => open("item", null)} />
    </BooksShell>
  );
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

function StockPosition() {
  const { data: p } = useBooks<Dict>(["stock-position"], "/reports/stock-position");
  if (!p) return null;
  const diff = Number(p.difference ?? 0);
  return (
    <div className="mb-4 space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="On the pharmacy's shelves (cost)" value={<Amount value={p.shelf_value} bold />}
              sub={<>{num(p.shelf_products)} products · {num(p.shelf_batches)} batches{p.shelf_uncosted_batches ? <> · <span className="text-amber-600">{num(p.shelf_uncosted_batches)} without a cost</span></> : null}</>} />
        <Stat label="In Roy Books (FIFO cost)" value={<Amount value={p.books_value} bold />}
              sub={p.in_books ? `opening stock loaded ${fmtDate(p.opening_loaded_on)}` : "not yet in the books"} tone={p.in_books ? undefined : "warn"} />
        <Stat label="Books less shelves" value={<Amount value={p.difference} bold />}
              sub={!p.in_books ? "the books open with the shelves at go-live" : Math.abs(diff) < 1 ? "books and shelves agree" : "explain with a stock count or adjustment"}
              tone={p.in_books && Math.abs(diff) >= 1 ? "bad" : undefined} />
        <Stat label="Expires within 90 days" value={<Amount value={p.expiring_90_value} bold />} sub="at cost" tone={Number(p.expiring_90_value) > 0 ? "warn" : undefined} />
      </div>
      {!p.in_books && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          <span className="font-medium">The books do not hold stock yet.</span>{" "}
          The figures below are the pharmacy's live batches (Pharmacy › Inventory), which is where stock is received and dispensed.
          At go-live they are loaded as the books' opening stock {p.cutover ? `(cut-over ${fmtDate(p.cutover)})` : "once the cut-over date is set"} from
          Setup › Migration, and from then on every delivery, dispensing, adjustment and write-off posts here by itself.
        </div>
      )}
    </div>
  );
}

function StockStatus({ dept, onItem, onStoreItem, onAdjust }: { dept: string; onItem: (sku: string) => void; onStoreItem: (r: Dict) => void; onAdjust: (p: Dict) => void }) {
  const pharmacy = dept === "PHARMACY";
  const drill = useDrill();
  const [search, setSearch] = useState("");
  const [show, setShow] = useState("stocked");
  const { data, isLoading, error } = useBooks<Dict[]>(["stock-status", dept], "/reports/stock-status", { department: dept });
  const anyInBooks = useMemo(() => (data ?? []).some((r) => Number(r.on_hand) !== 0), [data]);
  const rows = useMemo(() => (data ?? []).filter((r) => {
    const held = Number(r.on_hand) !== 0 || Number(r.shelf_on_hand) !== 0;
    const qtyNow = anyInBooks ? Number(r.on_hand) : Number(r.shelf_on_hand);
    return (!search || `${r.sku} ${r.name}`.toLowerCase().includes(search.toLowerCase())) &&
      (show === "all" || (show === "stocked" ? held : show === "low" ? r.reorder_level != null && qtyNow <= Number(r.reorder_level)
        : show === "diff" ? Math.abs(Number(r.difference)) >= 1 : Number(r.on_hand) < 0));
  }), [data, search, show, anyInBooks]);
  const soon = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
  const expiry = (r: Dict) => r.nearest_expiry ?? r.shelf_nearest_expiry;
  return (
    <>
      {pharmacy && <StockPosition />}
      <Section title={`Stock status (${rows.length})`} actions={<CsvButton filename="stock-status.csv" rows={rows} />}>
        <div className="mb-3 flex flex-wrap gap-2">
          <Input className="h-9 max-w-xs" placeholder="Search SKU or product" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select className="h-9 rounded-md border bg-background px-2 text-sm" value={show} onChange={(e) => setShow(e.target.value)}>
            <option value="stocked">In stock (books or shelves)</option><option value="low">At / below reorder level</option>
            <option value="diff">Books and shelves differ</option><option value="negative">Negative in the books</option><option value="all">All products</option>
          </select>
        </div>
        {isLoading && <Loading />}<ErrorNote error={error} />
        {data && (
          <Table>
            <TableHeader><TableRow>
              <TableHead>SKU</TableHead><TableHead>Product</TableHead>
              <TableHead className="text-right">On shelves</TableHead><TableHead className="text-right">Shelf value</TableHead>
              <TableHead className="text-right">In books</TableHead><TableHead className="text-right">Books value</TableHead>
              <TableHead className="text-right">Difference</TableHead>
              <TableHead className="text-right">Reorder at</TableHead><TableHead>Nearest expiry</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>{rows.map((r) => {
              const shelfLow = r.reorder_level != null && Number(r.shelf_on_hand) <= Number(r.reorder_level);
              return (
                <TableRow key={r.sku} className="cursor-pointer hover:bg-muted/50"
                          onClick={() => (!pharmacy && r.store_item_id ? onStoreItem({ id: r.store_item_id, department: dept, item_name: r.name, quantity: r.shelf_on_hand })
                            : drill ? drill.open({ type: "product", id: r.sku, label: r.sku }) : onItem(r.sku))}>
                  <TableCell className="font-mono text-xs">{r.sku}</TableCell><TableCell className="max-w-[260px] truncate">{r.name}</TableCell>
                  <TableCell className={`text-right ${shelfLow ? "text-amber-600" : ""}`}>
                    {num(r.shelf_on_hand)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Amount value={r.shelf_value} blankZero />{Number(r.shelf_uncosted_batches) > 0 && <span className="ml-1 text-xs text-amber-600" title="Batches with no unit cost are not valued">no cost on {r.shelf_uncosted_batches}</span>}
                  </TableCell>
                  <TableCell className={`text-right ${Number(r.on_hand) < 0 ? "text-red-600" : "text-muted-foreground"}`}>{num(r.on_hand)}</TableCell>
                  <TableCell className="text-right"><Amount value={r.value} blankZero /></TableCell>
                  <TableCell className={`text-right ${anyInBooks && Math.abs(Number(r.difference)) >= 1 ? "text-red-600" : "text-muted-foreground"}`}>
                    {anyInBooks ? <Amount value={r.difference} blankZero /> : "—"}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground">{r.reorder_level != null ? num(r.reorder_level) : "—"}</TableCell>
                  <TableCell className={expiry(r) && expiry(r) <= soon ? "text-amber-600" : ""}>{expiry(r) ? fmtDate(expiry(r)) : <span className="text-muted-foreground">none recorded</span>}</TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => pharmacy ? onAdjust({ sku: r.sku, name: r.name })
                      : onStoreItem({ id: r.store_item_id, department: dept, item_name: r.name, quantity: r.shelf_on_hand })}>Adjust</Button>
                  </TableCell>
                </TableRow>
              );
            })}</TableBody>
          </Table>
        )}
      </Section>
    </>
  );
}

function Valuation({ dept }: { dept: string }) {
  const drill = useDrill();
  const [asOf, setAsOf] = useState(today());
  const { data, isLoading, error } = useBooks<any>(["valuation", asOf, dept], "/reports/inventory-valuation", { as_of: asOf, department: dept });
  return (
    <Section title="Inventory valuation (FIFO)" actions={<CsvButton filename={`inventory-valuation-${asOf}.csv`} rows={data?.rows} />}>
      <DateRange single to={asOf} onChange={(_, t) => setAsOf(t)} />
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (
        <div className="mt-3 space-y-4">
          <div className="flex flex-wrap gap-6 text-sm">
            <div>In the warehouse <div className="text-lg font-bold"><Amount value={data.total_value} /></div></div>
            <div>Out on loan <div className="text-lg font-bold"><Amount value={data.on_loan_value} /></div></div>
          </div>
          {Number(data.expired_value) > 0 && <p className="text-sm text-muted-foreground">Only stock in date is listed. The ledger also holds <Amount value={data.expired_value} /> of
            expired stock until it is written off (Batches &amp; expiry, Expired).</p>}
          <Table>
            <TableHeader><TableRow><TableHead>SKU</TableHead><TableHead>Product</TableHead><TableHead>GL</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Avg cost</TableHead><TableHead className="text-right">Value</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.rows.map((r: Dict) => (
                <TableRow key={r.sku} className="cursor-pointer hover:bg-muted/50" onClick={() => drill?.open({ type: "product", id: r.sku, label: r.sku })}>
                  <TableCell className="font-mono text-xs">{r.sku}</TableCell><TableCell className="max-w-[260px] truncate">{r.name}</TableCell>
                  <TableCell className="text-xs">{r.inventory_account}</TableCell><TableCell className="text-right">{num(r.quantity)}</TableCell>
                  <TableCell className="text-right"><Amount value={r.avg_cost} /></TableCell><TableCell className="text-right"><Amount value={r.value} /></TableCell></TableRow>
              ))}
              <TableRow className="font-semibold"><TableCell colSpan={5}>Total</TableCell><TableCell className="text-right"><Amount value={data.total_value} /></TableCell></TableRow>
            </TableBody>
          </Table>
        </div>
      )}
    </Section>
  );
}

function UnitActivity({ dept, onItem }: { dept: string; onItem: (sku: string) => void }) {
  const drill = useDrill();
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [search, setSearch] = useState("");
  // Most items sit still in a period; the ones that moved are what finance reads (finance, 9 Dec 2026: "it looks empty").
  const [movedOnly, setMovedOnly] = useState(true);
  const { data, isLoading, error } = useBooks<any>(["unit-activity", range, dept], "/reports/unit-activity", { ...range, department: dept });
  const MOVES = ["purchased", "sold", "returns", "loans", "adjusted"];
  const all: Dict[] = data?.rows ?? [];
  const moved = all.filter((r) => MOVES.some((k) => Number(r[k])));
  const rows = (movedOnly ? moved : all).filter((r) => !search || `${r.sku} ${r.name}`.toLowerCase().includes(search.toLowerCase()));
  const sum = (k: string, rs: Dict[] = rows) => rs.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const store = data?.source === "store";
  return (
    <Section title="Inventory unit activity — what came in, went out and what it cost" actions={<CsvButton filename="unit-activity.csv" rows={rows} />}>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t })} />
        <Input className="h-11 w-72 text-base" placeholder="Find an item or code" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex overflow-hidden rounded-lg border-2" role="radiogroup" aria-label="Which items">
          {[{ v: true, l: `Only items that moved (${moved.length})` }, { v: false, l: `All items in stock (${all.length})` }].map((o) => (
            <button key={String(o.v)} role="radio" aria-checked={movedOnly === o.v} onClick={() => setMovedOnly(o.v)}
                    className={`min-h-11 px-4 text-sm font-semibold ${movedOnly === o.v ? "bg-primary text-primary-foreground" : "bg-background hover:bg-muted"}`}>{o.l}</button>
          ))}
        </div>
      </div>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (
        <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Items that moved" value={num(moved.length)} sub={`of ${num(all.length)} with stock in the period`} />
          <Stat label="Units received" value={num(sum("purchased", moved))} sub="deliveries into stock" />
          <Stat label={store ? "Units used" : "Units dispensed / used"} value={num(sum("sold", moved))} sub="out to patients or used in a department" />
          <Stat label="Cost of sales" value={<Amount value={sum("cost_of_sales", moved)} bold />} sub="what the units that went out cost (FIFO)" />
        </div>
      )}
      {data && moved.length === 0 && (
        <p className="mb-3 rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-sm dark:border-sky-500/40 dark:bg-sky-500/10">
          Nothing was received, dispensed, used or adjusted {store ? "on this store's shelves" : "in the books"} between {fmtDate(range.from)} and {fmtDate(range.to)}.
          Each delivery, dispensing, store issue and adjustment appears here as it happens{store ? "; once the store is put in the books they also post journals" : ""}.
          {movedOnly && all.length > 0 && <> Choose <strong>All items in stock</strong> to see the opening and closing quantities.</>}
        </p>
      )}
      {data && rows.length > 0 && (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Item</TableHead><TableHead className="text-right">Opening</TableHead><TableHead className="text-right">Received</TableHead>
              <TableHead className="text-right">{store ? "Used" : "Dispensed / used"}</TableHead><TableHead className="text-right">Returns</TableHead>
              <TableHead className="text-right">Loans</TableHead><TableHead className="text-right">Adjusted</TableHead><TableHead className="text-right">Closing</TableHead>
              <TableHead className="text-right">Cost of sales</TableHead><TableHead className="text-right">Cost each</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.map((r: Dict) => (
                <TableRow key={r.sku} className={store ? "" : "cursor-pointer hover:bg-muted/50"} onClick={() => !store && (drill ? drill.open({ type: "product", id: r.sku, label: r.name ?? r.sku }) : onItem(r.sku))}>
                  <TableCell className="max-w-[300px]"><div className="truncate font-medium">{r.name}</div><div className="font-mono text-xs text-muted-foreground">{r.sku}</div></TableCell>
                  {["opening", "purchased", "sold", "returns", "loans", "adjusted", "closing"].map((k) => (
                    <TableCell key={k} className={`text-right ${k === "sold" && Number(r[k]) ? "font-semibold" : ""}`}>{Number(r[k]) ? num(r[k]) : <span className="text-muted-foreground">·</span>}</TableCell>))}
                  <TableCell className="text-right font-semibold"><Amount value={r.cost_of_sales} blankZero /></TableCell>
                  <TableCell className="text-right text-xs text-muted-foreground">{Number(r.sold) ? naira(Number(r.cost_of_sales) / Number(r.sold)) : ""}</TableCell>
                </TableRow>
              ))}
              <TableRow className="font-semibold">
                <TableCell>Total ({num(rows.length)} items)</TableCell>
                {["opening", "purchased", "sold", "returns", "loans", "adjusted", "closing"].map((k) => <TableCell key={k} className="text-right">{num(sum(k))}</TableCell>)}
                <TableCell className="text-right"><Amount value={sum("cost_of_sales")} /></TableCell><TableCell />
              </TableRow>
            </TableBody>
          </Table>
        </div>
      )}
      {data && rows.length === 0 && search && <Empty>No items match "{search}".</Empty>}
    </Section>
  );
}

function Batches({ dept, startExpired, onDraft, onTrace, onAdjust }: { dept: string; startExpired?: boolean; onDraft: (id: string) => void; onTrace: (id: string) => void; onAdjust: (b: Dict) => void }) {
  const drill = useDrill();
  // Stock is what is in date. Expired batches (some back to 2019) are history: shown only when chosen, where what they
  // still carry in the ledger is written off in one adjustment that a second person approves.
  const qc = useQueryClient();
  const [days, setDays] = useState(startExpired ? "expired" : "live");
  const history = days === "expired";
  const { data, isLoading, error } = useBooks<Dict[]>(["batches", days, dept], "/reports/batches",
    { expiring_within_days: history || days === "live" ? undefined : days, kind: history ? "expired" : undefined, department: dept });
  const rows = (data ?? []).filter((b) => history || Number(b.on_hand) !== 0 || b.status !== "AVAILABLE");
  const left = history ? rows.reduce((s, b) => s + Number(b.value ?? 0), 0) : 0;
  const prepare = async () => {
    const a = await act(() => books.post<Dict>("/inventory/adjustments/expired", {}), "Write-off prepared: a second person approves it");
    if (a) { void qc.invalidateQueries({ queryKey: ["books"] }); onDraft(String(a.id)); }
  };
  return (
    <Section title="Batches & expiry" actions={<CsvButton filename="batches.csv" rows={rows} />}>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        Show
        <select className="h-9 rounded-md border bg-background px-2" value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="live">in stock, in date</option><option value="30">expiring within 30 days</option><option value="90">expiring within 90 days</option><option value="180">expiring within 180 days</option><option value="expired">Expired (history)</option>
        </select>
      </div>
      {history && left > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
          <span>Not counted as stock on any page. The ledger still holds <strong>{naira(left)}</strong> for these until they are written off.
            {dept !== "PHARMACY" && " Write each one off in the store: Expired or finished, open the batch, Adjust."}</span>
          {dept === "PHARMACY" && <Button size="sm" onClick={() => void prepare()}>Prepare the write-off</Button>}
        </div>
      )}
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (rows.length === 0 ? <Empty>No batches.</Empty> : (
        <Table>
          <TableHeader><TableRow><TableHead>SKU</TableHead><TableHead>Batch</TableHead><TableHead>Expiry</TableHead><TableHead>Status</TableHead><TableHead className="text-right">On hand</TableHead><TableHead className="text-right">Unit cost</TableHead><TableHead className="text-right">Value</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>{rows.map((b) => (
            <TableRow key={b.id} className="cursor-pointer hover:bg-muted/50" onClick={() => (drill ? drill.open({ type: "batch", id: b.id, label: b.batch_number }) : onTrace(b.id))}>
              <TableCell><div className="font-mono text-xs">{b.sku}</div><div className="max-w-[220px] truncate text-xs text-muted-foreground">{b.product_name}</div></TableCell>
              <TableCell className="font-mono text-xs">{b.batch_number}</TableCell>
              <TableCell className={b.expiry_date && b.expiry_date < today() ? "text-red-600" : ""}>{fmtDate(b.expiry_date)}</TableCell>
              <TableCell><StatusBadge status={b.status} /></TableCell><TableCell className="text-right">{num(b.on_hand)}</TableCell>
              <TableCell className="text-right">{Number(b.on_hand) ? <Amount value={Number(b.value) / Number(b.on_hand)} /> : "—"}</TableCell>
              <TableCell className="text-right"><Amount value={b.value} /></TableCell>
              <TableCell onClick={(e) => e.stopPropagation()}>
                {Number(b.on_hand) > 0 && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onAdjust(b)}>
                  {b.expiry_date && b.expiry_date < today() ? "Write off" : "Adjust"}</Button>}
              </TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      ))}
    </Section>
  );
}

function ItemMovements({ sku, onClose }: { sku: string | null; onClose: () => void }) {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [journal, setJournal] = useState<string | null>(null);
  const { data: res, isLoading, error } = useBooks<Dict>(["movements", sku, range], `/products/${encodeURIComponent(sku ?? "")}/movements`, range, !!sku);
  const data = res?.movements as Dict[] | undefined;
  return (
    <>
      <DetailSheet size="wide" open={!!sku} onOpenChange={(o) => !o && onClose()} title={`Movements · ${sku ?? ""}`} description={res ? `${res.product?.name ?? ""} · on hand ${num(res.on_hand?.quantity)} (${naira(res.on_hand?.value)})` : "Every stock movement with its batch, party and journal."}>
        <div className="space-y-4 text-sm">
          {res?.product?.formulary_id != null && (
            <section>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Stock card — full movement history</p>
              <BinCard formularyId={res.product.formulary_id} />
            </section>
          )}
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Roy Books postings (accounting)</p>
          <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t })} />
          {isLoading && <Loading />}<ErrorNote error={error} />
          {data && (data.length === 0 ? <Empty>No movements in this range.</Empty> : (
            <Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Type</TableHead><TableHead>Batch</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Cost</TableHead></TableRow></TableHeader>
              <TableBody>{data.map((t) => (
                <TableRow key={t.id} className={t.journal_id ? "cursor-pointer hover:bg-muted/50" : ""} onClick={() => t.journal_id && setJournal(t.journal_id)}>
                  <TableCell className="whitespace-nowrap">{fmtDate(t.txn_date)}</TableCell>
                  <TableCell><div className="text-xs">{t.txn_type.replace(/_/g, " ").toLowerCase()} {t.reference}</div><div className="text-xs text-muted-foreground">{t.customer_name ?? t.supplier_name ?? t.reason ?? ""}</div></TableCell>
                  <TableCell className="font-mono text-xs">{t.batch_number}</TableCell>
                  <TableCell className={`text-right ${Number(t.quantity) < 0 ? "text-red-600" : ""}`}>{num(t.quantity)}</TableCell>
                  <TableCell className="text-right"><Amount value={t.total_cost} /></TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
          ))}
        </div>
      </DetailSheet>
      <JournalSheet id={journal} onClose={() => setJournal(null)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Adjustments (maker-checker)
// ---------------------------------------------------------------------------

/** Tabs that are kept for the pharmacy's stock: when a store is chosen in the bar, say so and where its own lives. */
function PharmacyOnly({ dept, what }: { dept: string; what: string }) {
  if (dept === "PHARMACY") return null;
  return (
    <p className="mb-3 rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-sm dark:border-sky-500/40 dark:bg-sky-500/10">
      <strong>{what}</strong> covers the pharmacy and every store already in the books. For this store's own shelf, use{" "}
      <strong>All departments</strong> › Adjust on an item (<em>Counted</em>, <em>Expired</em>, <em>Used / issued</em>...); each movement shows under <strong>Adjustments</strong>.
    </p>
  );
}

/** Every movement on one store's shelves (received, used, counted, expired, damaged, corrected), newest first. */
function StoreMovements({ dept }: { dept: string }) {
  const { data, isLoading, error } = useBooks<Dict[]>(["store-moves", dept], `/inventory/departments/${dept}/moves`);
  const LABEL: Record<string, string> = { RECEIVE: "Received", ISSUE: "Used / issued", COUNT: "Counted", EXPIRED: "Expired", DAMAGED: "Damaged",
    RETURN_TO_SUPPLIER: "Returned to supplier", CORRECTION: "Correction", CONFIRM: "Put in the books" };
  return (
    <Section title="Movements on this store's shelves" actions={<CsvButton filename={`${dept.toLowerCase()}-movements.csv`} rows={data} />}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (data.length === 0 ? <Empty>No movements recorded on this store yet. Use All departments › Adjust on an item to record one.</Empty> : (
        <Table>
          <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Item</TableHead><TableHead>What happened</TableHead><TableHead className="text-right">Change</TableHead>
            <TableHead className="text-right">Left</TableHead><TableHead className="text-right">Value</TableHead><TableHead>Reason</TableHead><TableHead>Journal</TableHead><TableHead>By</TableHead></TableRow></TableHeader>
          <TableBody>{data.map((m) => (
            <TableRow key={m.id}>
              <TableCell className="whitespace-nowrap">{fmtDate(m.created_at)}</TableCell>
              <TableCell className="max-w-[220px] truncate">{m.item_name}<div className="font-mono text-xs text-muted-foreground">{m.batch_number ?? ""}</div></TableCell>
              <TableCell>{LABEL[m.move_type] ?? m.move_type}</TableCell>
              <TableCell className={`text-right font-medium ${Number(m.quantity) < 0 ? "text-red-600" : "text-emerald-700"}`}>{Number(m.quantity) > 0 ? "+" : ""}{num(m.quantity)}</TableCell>
              <TableCell className="text-right">{num(m.quantity_after)}</TableCell>
              <TableCell className="text-right"><Amount value={m.value} blankZero /></TableCell>
              <TableCell className="max-w-[220px] truncate text-xs">{m.reason}</TableCell>
              <TableCell className="font-mono text-xs">{m.journal_number ?? <span className="font-sans text-muted-foreground">not in books</span>}</TableCell>
              <TableCell className="text-xs">{m.created_by}</TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      ))}
    </Section>
  );
}

function AdjustmentList({ dept, onOpen, onNew }: { dept: string; onOpen: (id: string) => void; onNew: () => void }) {
  const { data, isLoading, error } = useBooks<Dict[]>(["adjustments", dept], "/inventory/adjustments", { limit: 200, department: dept });
  const waiting = (data ?? []).filter((a) => a.status === "DRAFT" || a.status === "SUBMITTED").length;
  return (
    <Section title={<>Stock adjustments {waiting > 0 && <span className="text-sm font-normal text-amber-600">· {waiting} waiting for approval (open one to approve)</span>}</>}
             actions={<Button size="sm" onClick={onNew}><Plus className="mr-1 h-4 w-4" />New adjustment</Button>}>
      <p className="mb-3 text-xs text-muted-foreground">To adjust a particular item, use Adjust on its row in By department or Batches & expiry. A second person approves each adjustment, which moves the stock and posts the journal.</p>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (data.length === 0 ? <Empty>No adjustments yet. Use New adjustment, or Adjust on a stock row.</Empty> : (
        <Table>
          <TableHeader><TableRow><TableHead>Number</TableHead><TableHead>Date</TableHead><TableHead>Reason</TableHead><TableHead className="text-right">Lines</TableHead><TableHead className="text-right">Value</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
          <TableBody>{data.map((a) => (
            <TableRow key={a.id} className="cursor-pointer hover:bg-muted/50" onClick={() => onOpen(a.id)}>
              <TableCell className="font-mono text-xs">{a.adjustment_number}</TableCell><TableCell className="whitespace-nowrap">{fmtDate(a.adjustment_date)}</TableCell>
              <TableCell className="text-xs">{a.reason_code.replace(/_/g, " ").toLowerCase()}</TableCell><TableCell className="text-right">{a.lines}</TableCell>
              <TableCell className="text-right"><Amount value={a.total_value} blankZero /></TableCell><TableCell><StatusBadge status={a.status} /></TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      ))}
    </Section>
  );
}

type ALine = { product: Dict | null; batch: Dict | null; batch_number: string; quantity: string; unit_cost: string; reason: string };
const blankALine = (): ALine => ({ product: null, batch: null, batch_number: "", quantity: "", unit_cost: "", reason: "" });

function AdjustmentForm({ open, onClose, prefill }: { open: boolean; onClose: (id?: string) => void; prefill?: { product: Dict; batch?: Dict | null } | null }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ adjustment_date: today(), reason_code: "DAMAGE", notes: "" });
  const [busy, setBusy] = useState(false);
  const L = useLines<ALine>(blankALine);
  useEffect(() => { if (!open) { L.reset(); setF({ adjustment_date: today(), reason_code: "DAMAGE", notes: "" }); } }, [open]);
  useEffect(() => {
    if (open && prefill?.product) {
      L.setLines([{ ...blankALine(), product: prefill.product, batch: prefill.batch ?? null }]);
      if (prefill.batch?.expiry_date && prefill.batch.expiry_date < today()) setF((x) => ({ ...x, reason_code: "EXPIRY" }));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, prefill?.product?.sku, prefill?.batch?.id]);
  const reduces = ["DAMAGE", "EXPIRY", "SHORTAGE"].includes(f.reason_code);
  const submit = async () => {
    setBusy(true);
    const a = await act(() => books.post("/inventory/adjustments", { ...f,
      lines: L.lines.filter((l) => l.product).map((l) => ({ sku: l.product?.sku, batch_id: l.batch?.id, batch_number: l.batch ? undefined : l.batch_number || undefined,
        quantity: reduces ? -Math.abs(Number(l.quantity)) : Number(l.quantity), unit_cost: l.unit_cost || undefined, reason: l.reason || undefined })) }),
      "Adjustment saved — another person must approve it");
    setBusy(false);
    if (a) { qc.invalidateQueries({ queryKey: ["books"] }); onClose(a.id); }
  };
  return (
    <DetailSheet size="wide" open={open} onOpenChange={(o) => !o && onClose()} title="Stock adjustment"
                 description="Saved as a draft. A second person approves it, which moves stock and posts the journal."
                 footer={<Button disabled={busy || !L.lines.some((l) => l.product && Number(l.quantity))} onClick={submit}>{busy ? "Saving…" : "Save for approval"}</Button>}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1"><Label className="text-xs">Date</Label><Input type="date" value={f.adjustment_date} onChange={(e) => setF({ ...f, adjustment_date: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Reason</Label><select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.reason_code} onChange={(e) => setF({ ...f, reason_code: e.target.value })}>
            {REASONS.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ").toLowerCase()}</option>)}</select></div>
        </div>
        <p className="text-xs text-muted-foreground">{reduces ? "Quantities reduce stock." : "Positive quantities add stock, negative reduce it. Unit cost blank = last cost."}</p>
        {L.lines.map((l, i) => (
          <div key={i} className="space-y-2 rounded-lg border p-2">
            <div className="flex gap-2"><div className="flex-1"><ProductPick value={l.product} onChange={(p) => L.update(i, { product: p })} /></div>
              <Button size="icon" variant="ghost" onClick={() => L.remove(i)}><Trash2 className="h-4 w-4" /></Button></div>
            <div className="grid grid-cols-3 gap-2">
              {reduces ? <BatchPick value={l.batch} onChange={(b) => L.update(i, { batch: b })} label="" />
                : <Input className="h-9" placeholder="Batch no." value={l.batch_number} onChange={(e) => L.update(i, { batch_number: e.target.value })} />}
              <Input className="h-9" type="number" placeholder="Quantity" value={l.quantity} onChange={(e) => L.update(i, { quantity: e.target.value })} />
              {!reduces && <Input className="h-9" type="number" placeholder="Unit cost" value={l.unit_cost} onChange={(e) => L.update(i, { unit_cost: e.target.value })} />}
            </div>
            <Input className="h-8" placeholder="Line note (optional)" value={l.reason} onChange={(e) => L.update(i, { reason: e.target.value })} />
          </div>
        ))}
        <Button size="sm" variant="outline" onClick={L.add}><Plus className="mr-1 h-4 w-4" />Add line</Button>
        <div className="space-y-1"><Label className="text-xs">Notes</Label><Textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      </div>
    </DetailSheet>
  );
}

function AdjustmentDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: a, isLoading, error, refetch } = useBooks<Dict>(["adjustment", id], `/inventory/adjustments/${id}`, undefined, !!id);
  const [journal, setJournal] = useState<string | null>(null);
  const post = async () => { if (await act(() => books.post(`/inventory/adjustments/${id}/post`, {}), "Adjustment approved and posted")) { refetch(); qc.invalidateQueries({ queryKey: ["books"] }); } };
  return (
    <>
      <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && onClose()} title={a ? `Adjustment ${a.adjustment_number}` : ""} description={a?.notes}>
        {isLoading && <Loading />}<ErrorNote error={error} />
        {a && (
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-2"><StatusBadge status={a.status} /><span className="text-muted-foreground">{fmtDate(a.adjustment_date)} · {a.reason_code.replace(/_/g, " ").toLowerCase()} · raised by {a.created_by}</span></div>
            <Table>
              <TableHeader><TableRow><TableHead>Item</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Value</TableHead></TableRow></TableHeader>
              <TableBody>{a.lines.map((l: Dict) => (
                <TableRow key={l.id}><TableCell><div className="font-mono text-xs">{l.sku} {l.batch_number && `· ${l.batch_number}`}</div><div className="text-xs text-muted-foreground">{l.product_name}{l.reason ? ` — ${l.reason}` : ""}</div></TableCell>
                  <TableCell className={`text-right ${Number(l.quantity) < 0 ? "text-red-600" : ""}`}>{num(l.quantity)}</TableCell><TableCell className="text-right"><Amount value={l.value} blankZero /></TableCell></TableRow>
              ))}</TableBody>
            </Table>
            <div className="flex gap-2">
              {a.status === "DRAFT" && <Button size="sm" onClick={post}>Approve & post</Button>}
              {a.journal_id && <Button size="sm" variant="outline" onClick={() => setJournal(a.journal_id)}>View journal</Button>}
            </div>
          </div>
        )}
      </DetailSheet>
      <JournalSheet id={journal} onClose={() => setJournal(null)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Stock counts
// ---------------------------------------------------------------------------

function CountList({ onOpen }: { onOpen: (id: string) => void }) {
  const { data, isLoading, error } = useBooks<Dict[]>(["counts"], "/inventory/counts");
  return (
    <Section title="Stock counts">
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (data.length === 0 ? <Empty>No stock counts yet. A count corrects negative or drifting stock and posts the difference.</Empty> : (
        <Table>
          <TableHeader><TableRow><TableHead>Number</TableHead><TableHead>Date</TableHead><TableHead className="text-right">Lines</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
          <TableBody>{data.map((c) => (
            <TableRow key={c.id} className="cursor-pointer hover:bg-muted/50" onClick={() => onOpen(c.id)}>
              <TableCell className="font-mono text-xs">{c.count_number}</TableCell><TableCell className="whitespace-nowrap">{fmtDate(c.count_date)}</TableCell>
              <TableCell className="text-right">{c.lines}</TableCell><TableCell><StatusBadge status={c.status} /></TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      ))}
    </Section>
  );
}

function CountStart({ open, onClose }: { open: boolean; onClose: (id?: string) => void }) {
  const [date, setDate] = useState(today());
  const [skus, setSkus] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const c = await act(() => books.post("/inventory/counts", { count_date: date, skus: skus.trim() ? skus.split(/[\s,]+/).filter(Boolean) : undefined }), "Count sheet created");
    setBusy(false);
    if (c) onClose(c.id);
  };
  return (
    <DetailSheet size="wide" open={open} onOpenChange={(o) => !o && onClose()} title="Start a stock count"
                 description="Takes a snapshot of system quantity per item & batch. Enter what is physically counted, then a second person posts the variances."
                 footer={<Button disabled={busy} onClick={submit}>{busy ? "Creating…" : "Create count sheet"}</Button>}>
      <div className="space-y-3">
        <div className="space-y-1"><Label className="text-xs">Count date</Label><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="space-y-1"><Label className="text-xs">Only these SKUs (optional, comma or space separated)</Label><Textarea rows={3} value={skus} onChange={(e) => setSkus(e.target.value)} placeholder="Leave blank to count everything with a balance" /></div>
      </div>
    </DetailSheet>
  );
}

function CountSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: c, isLoading, error, refetch } = useBooks<Dict>(["count", id], `/inventory/counts/${id}`, undefined, !!id);
  const [edits, setEdits] = useState<Record<string, { counted_qty: string; reason: string }>>({});
  const [filter, setFilter] = useState("");
  useEffect(() => setEdits({}), [id]);
  const draft = c?.status === "DRAFT";
  const save = async () => {
    const lines = Object.entries(edits).map(([lid, v]) => ({ id: lid, ...v }));
    if (lines.length && (await act(() => books.put(`/inventory/counts/${id}/lines`, { lines }), "Counts saved"))) { setEdits({}); refetch(); }
  };
  const post = async () => {
    if (Object.keys(edits).length) await save();
    if (await act(() => books.post(`/inventory/counts/${id}/post`, {}), "Count posted")) { refetch(); qc.invalidateQueries({ queryKey: ["books"] }); }
  };
  const lines = (c?.lines ?? []).filter((l: Dict) => !filter || `${l.sku} ${l.product_name} ${l.batch_number}`.toLowerCase().includes(filter.toLowerCase()));
  const val = (l: Dict, k: "counted_qty" | "reason") => edits[l.id]?.[k] ?? (l[k] ?? "");
  const set = (l: Dict, k: "counted_qty" | "reason", v: string) =>
    setEdits({ ...edits, [l.id]: { counted_qty: String(val(l, "counted_qty")), reason: String(val(l, "reason")), [k]: v } });
  return (
    <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && onClose()} title={c ? `Stock count ${c.count_number}` : ""} description={c ? `${fmtDate(c.count_date)} · ${c.lines?.length ?? 0} lines` : ""}
                 footer={draft ? <div className="flex gap-2"><Button variant="outline" disabled={!Object.keys(edits).length} onClick={save}>Save counts</Button><Button onClick={post}>Post variances</Button></div> : undefined}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {c && (
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2"><StatusBadge status={c.status} />{draft && <Button size="sm" variant="ghost" onClick={() => {
            const e = { ...edits }; (c.lines as Dict[]).forEach((l) => { if (l.counted_qty == null && !e[l.id]) e[l.id] = { counted_qty: String(l.system_qty), reason: "" }; }); setEdits(e);
          }}>Fill blanks with system qty</Button>}</div>
          <Input className="h-9" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <Table>
            <TableHeader><TableRow><TableHead>Item / batch</TableHead><TableHead className="text-right">System</TableHead><TableHead className="w-24">Counted</TableHead><TableHead className="text-right">Variance</TableHead></TableRow></TableHeader>
            <TableBody>{lines.map((l: Dict) => {
              const counted = val(l, "counted_qty");
              const variance = counted === "" ? null : Number(counted) - Number(l.system_qty);
              return (
                <TableRow key={l.id}>
                  <TableCell><div className="font-mono text-xs">{l.sku} {l.batch_number && `· ${l.batch_number}`}</div><div className="max-w-[200px] truncate text-xs text-muted-foreground">{l.product_name}</div></TableCell>
                  <TableCell className="text-right">{num(l.system_qty)}</TableCell>
                  <TableCell>{draft ? <Input className="h-8" type="number" value={counted} onChange={(e) => set(l, "counted_qty", e.target.value)} /> : num(l.counted_qty)}</TableCell>
                  <TableCell className={`text-right ${variance ? (variance < 0 ? "text-red-600" : "text-emerald-600") : ""}`}>{variance == null ? "—" : num(variance)}</TableCell>
                </TableRow>
              );
            })}</TableBody>
          </Table>
          {c.adjustment_id && <p className="text-xs text-muted-foreground">Variances posted as a count-correction adjustment.</p>}
        </div>
      )}
    </DetailSheet>
  );
}

// ---------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------

function LoanList({ onOpen }: { onOpen: (id: string) => void }) {
  const [status, setStatus] = useState("OPEN,PARTIALLY_RETURNED");
  const { data, isLoading, error } = useBooks<Dict[]>(["loans", status], "/inventory/loans", { status: status || undefined });
  return (
    <Section title="Stock on loan" actions={<select className="h-8 rounded-md border bg-background px-2 text-xs" value={status} onChange={(e) => setStatus(e.target.value)}>
      <option value="OPEN,PARTIALLY_RETURNED">Outstanding</option><option value="">All</option></select>}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (data.length === 0 ? <Empty>No stock out on loan.</Empty> : (
        <Table>
          <TableHeader><TableRow><TableHead>Loan</TableHead><TableHead>Date</TableHead><TableHead>Lent to</TableHead><TableHead>Item / batch</TableHead><TableHead className="text-right">Out</TableHead><TableHead>Due back</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
          <TableBody>{data.map((l) => (
            <TableRow key={l.id} className="cursor-pointer hover:bg-muted/50" onClick={() => onOpen(l.id)}>
              <TableCell className="font-mono text-xs">{l.loan_number}</TableCell><TableCell className="whitespace-nowrap">{fmtDate(l.loan_date)}</TableCell><TableCell><DrillLink to={{ type: "customer", id: String(l.customer_id ?? ""), label: l.customer_name }}>{l.customer_name}</DrillLink></TableCell>
              <TableCell className="font-mono text-xs">{l.sku} {l.batch_number && `· ${l.batch_number}`}</TableCell>
              <TableCell className="text-right">{num(l.outstanding)} / {num(l.quantity)}</TableCell>
              <TableCell className={l.expected_return_date && l.expected_return_date < today() && Number(l.outstanding) > 0 ? "text-red-600" : ""}>{fmtDate(l.expected_return_date)}</TableCell>
              <TableCell><StatusBadge status={l.status} /></TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      ))}
    </Section>
  );
}

function LoanForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [customer, setCustomer] = useState<Dict | null>(null);
  const [product, setProduct] = useState<Dict | null>(null);
  const [batch, setBatch] = useState<Dict | null>(null);
  const [f, setF] = useState({ quantity: "", loan_date: today(), expected_return_date: "", notes: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!open) { setCustomer(null); setProduct(null); setBatch(null); setF({ quantity: "", loan_date: today(), expected_return_date: "", notes: "" }); } }, [open]);
  const submit = async () => {
    setBusy(true);
    const ok = await act(() => books.post("/inventory/loans", { ...f, customer_id: customer?.id, sku: product?.sku ?? batch?.sku, batch_id: batch?.id,
      expected_return_date: f.expected_return_date || undefined }), "Stock loaned");
    setBusy(false);
    if (ok) { qc.invalidateQueries({ queryKey: ["books"] }); onClose(); }
  };
  return (
    <DetailSheet size="wide" open={open} onOpenChange={(o) => !o && onClose()} title="Lend stock to another facility"
                 description="Not a sale: stock moves to 'stock on loan' at cost until it is returned (any batch) or written off."
                 footer={<Button disabled={busy || !customer || !(product || batch) || Number(f.quantity) <= 0} onClick={submit}>{busy ? "Posting…" : "Post loan"}</Button>}>
      <div className="space-y-3">
        <CustomerPick label="Facility (a corporate account)" value={customer} onChange={setCustomer} />
        <ProductPick label="Product" value={product} onChange={setProduct} />
        <BatchPick label="Batch (optional — FIFO if blank)" value={batch} onChange={setBatch} />
        <div className="grid grid-cols-3 gap-3">
          <div className="space-y-1"><Label className="text-xs">Quantity</Label><Input type="number" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Date</Label><Input type="date" value={f.loan_date} onChange={(e) => setF({ ...f, loan_date: e.target.value })} /></div>
          <div className="space-y-1"><Label className="text-xs">Expected back</Label><Input type="date" value={f.expected_return_date} onChange={(e) => setF({ ...f, expected_return_date: e.target.value })} /></div>
        </div>
        <div className="space-y-1"><Label className="text-xs">Notes</Label><Textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      </div>
    </DetailSheet>
  );
}

function LoanDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: l, isLoading, error, refetch } = useBooks<Dict>(["loan", id], `/inventory/loans/${id}`, undefined, !!id);
  const [r, setR] = useState({ quantity: "", return_date: today(), batch_number: "", expiry_date: "", notes: "" });
  const [journal, setJournal] = useState<string | null>(null);
  const done = () => { refetch(); qc.invalidateQueries({ queryKey: ["books"] }); };
  const ret = async () => {
    if (await act(() => books.post(`/inventory/loans/${id}/return`, { ...r, batch_number: r.batch_number || undefined, expiry_date: r.expiry_date || undefined }), "Return recorded")) {
      setR({ quantity: "", return_date: today(), batch_number: "", expiry_date: "", notes: "" }); done();
    }
  };
  const writeOff = async () => {
    const reason = await askText("Why is the outstanding stock being written off?");
    if (reason && (await act(() => books.post(`/inventory/loans/${id}/write-off`, { reason, on: today() }), "Written off"))) done();
  };
  const outstanding = l && ["OPEN", "PARTIALLY_RETURNED"].includes(l.status);
  return (
    <>
      <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && onClose()} title={l ? `Loan ${l.loan_number}` : ""} description={l ? `${l.customer_name} · ${l.sku} ${l.product_name ?? ""}` : ""}>
        {isLoading && <Loading />}<ErrorNote error={error} />
        {l && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2"><StatusBadge status={l.status} /><span className="text-muted-foreground">{fmtDate(l.loan_date)} · batch {l.batch_number ?? "FIFO"} · at {naira(l.unit_cost)} each</span></div>
            <div className="grid grid-cols-3 gap-2"><div>Lent<div className="font-semibold">{num(l.quantity)}</div></div><div>Returned<div className="font-semibold">{num(l.quantity_returned)}</div></div><div>Still out<div className="font-semibold">{num(l.outstanding)}</div></div></div>
            {l.returns.length > 0 && (
              <Table><TableBody>{l.returns.map((x: Dict) => <TableRow key={x.id}><TableCell className="whitespace-nowrap">{fmtDate(x.return_date)}</TableCell><TableCell className="font-mono text-xs">{x.batch_number}</TableCell><TableCell className="text-right">{num(x.quantity)}</TableCell></TableRow>)}</TableBody></Table>
            )}
            {outstanding && (
              <div className="space-y-2 rounded-lg border p-3">
                <div className="text-xs font-semibold uppercase text-muted-foreground">Record a return</div>
                <div className="grid grid-cols-2 gap-2">
                  <Input type="number" placeholder="Quantity" value={r.quantity} onChange={(e) => setR({ ...r, quantity: e.target.value })} />
                  <Input type="date" value={r.return_date} onChange={(e) => setR({ ...r, return_date: e.target.value })} />
                  <Input placeholder="Batch returned (blank = same)" value={r.batch_number} onChange={(e) => setR({ ...r, batch_number: e.target.value })} />
                  <Input type="date" title="Expiry of returned batch" value={r.expiry_date} onChange={(e) => setR({ ...r, expiry_date: e.target.value })} />
                </div>
                <div className="flex gap-2"><Button size="sm" disabled={Number(r.quantity) <= 0} onClick={ret}>Record return</Button><Button size="sm" variant="destructive" onClick={writeOff}>Write off remainder</Button></div>
              </div>
            )}
            {l.notes && <p className="whitespace-pre-line text-xs text-muted-foreground">{l.notes}</p>}
          </div>
        )}
      </DetailSheet>
      <JournalSheet id={journal} onClose={() => setJournal(null)} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Batch trace & recalls
// ---------------------------------------------------------------------------

function BatchTrace({ id, onClose, onRecall }: { id: string | null; onClose: () => void; onRecall: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useBooks<Dict>(["trace", id], `/inventory/batches/${id}/trace`, undefined, !!id);
  const b = data?.batch;
  const setStatus = async (status: string) => {
    const reason = await askText(`Reason for marking this batch ${status.toLowerCase()}?`);
    if (reason && (await act(() => books.post(`/inventory/batches/${id}/status`, { status, reason }), "Batch updated"))) { refetch(); qc.invalidateQueries({ queryKey: ["books"] }); }
  };
  return (
    <DetailSheet size="wide" open={!!id} onOpenChange={(o) => !o && onClose()} title={b ? `Batch ${b.batch_number}` : "Batch"} description={b ? `${b.sku} · ${b.product_name ?? ""}` : ""}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && b && (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-2"><StatusBadge status={b.status} /><span className="text-muted-foreground">expires {fmtDate(b.expiry_date)} · on hand {num(data.on_hand?.quantity)}</span></div>
          <div className="flex flex-wrap gap-2">
            {b.status !== "RECALLED" && <Button size="sm" variant="destructive" onClick={onRecall}>Open recall</Button>}
            {b.status === "AVAILABLE" ? <Button size="sm" variant="outline" onClick={() => setStatus("QUARANTINED")}>Quarantine</Button>
              : <Button size="sm" variant="outline" onClick={() => setStatus("AVAILABLE")}>Release (available)</Button>}
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Who has this batch</div>
            {data.customers.length === 0 ? <Empty>Nobody has been dispensed or sold this batch in Roy Books.</Empty> : (
              <Table><TableHeader><TableRow><TableHead>Patient / payer</TableHead><TableHead className="text-right">Dispensed / sold</TableHead><TableHead className="text-right">On loan</TableHead><TableHead>Documents</TableHead></TableRow></TableHeader>
                <TableBody>{data.customers.map((c: Dict) => (
                  <TableRow key={c.customer_id}><TableCell><DrillLink to={{ type: "customer", id: String(c.customer_id), label: c.customer_name }}>{c.customer_name}</DrillLink></TableCell><TableCell className="text-right">{num(c.quantity_sold)}</TableCell><TableCell className="text-right">{num(c.quantity_on_loan)}</TableCell>
                    <TableCell className="max-w-[160px] truncate font-mono text-xs">{(c.documents ?? []).join(", ")}</TableCell></TableRow>
                ))}</TableBody></Table>
            )}
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Movements</div>
            <Table><TableBody>{data.movements.map((m: Dict) => (
              <TableRow key={m.id}><TableCell className="whitespace-nowrap">{fmtDate(m.txn_date)}</TableCell><TableCell className="text-xs">{m.txn_type.replace(/_/g, " ").toLowerCase()} {m.reference}<div className="text-muted-foreground">{m.customer_name ?? m.supplier_name}</div></TableCell>
                <TableCell className={`text-right ${Number(m.quantity) < 0 ? "text-red-600" : ""}`}>{num(m.quantity)}</TableCell></TableRow>
            ))}</TableBody></Table>
          </div>
        </div>
      )}
    </DetailSheet>
  );
}

/** The three figures that must agree once the books are live: the inventory accounts in the ledger, the stock Roy Books
 *  values, and what is on the pharmacy's shelves. */
function StockReconciliation() {
  const { data: r, isLoading, error } = useBooks<Dict>(["stock-reconciliation"], "/inventory/reconciliation");
  return (
    <Section title="Stock: ledger, books and pharmacy shelf">
      {isLoading && <Loading />}<ErrorNote error={error} />
      {r && (
        <div className="space-y-4 text-sm">
          <div className="grid gap-3 md:grid-cols-3">
            <Stat label="Ledger - inventory accounts" value={naira(r.ledger_total)} sub={r.ledger.map((a: Dict) => a.code).join(", ")} />
            <Stat label="Roy Books - valued stock" value={naira(r.books_value)} sub={`${r.books_items} items in date`} />
            <Stat label="Pharmacy shelf - in date" value={naira(r.shelf.value)} sub={`${r.shelf.lines} batches · ${r.shelf.no_cost} without cost`} />
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className={`rounded-lg border p-3 ${Number(r.ledger_vs_books) ? "border-amber-400" : ""}`}>Ledger vs books: <strong><Amount value={r.ledger_vs_books} /></strong></div>
            <div className={`rounded-lg border p-3 ${Number(r.books_vs_shelf) ? "border-amber-400" : ""}`}>Books vs shelf: <strong><Amount value={r.books_vs_shelf} /></strong></div>
          </div>
          {r.explanation && <p className="rounded-lg bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200">{r.explanation}</p>}
          <Table>
            <TableHeader><TableRow><TableHead>Inventory account</TableHead><TableHead className="text-right">Balance at {fmtDate(r.as_of)}</TableHead></TableRow></TableHeader>
            <TableBody>{r.ledger.map((a: Dict) => (
              <TableRow key={a.code}><TableCell><DrillLink to={{ type: "account", id: a.account_id, label: a.code }}>{a.code} · {a.name}</DrillLink></TableCell>
                <TableCell className="text-right"><Amount value={a.balance} /></TableCell></TableRow>))}</TableBody>
          </Table>
          <p className="text-xs text-muted-foreground">Cost of sales this year: <Amount value={r.cost_of_sales_ytd} />.
            {Number(r.books_expired?.value) > 0 && <> Expired stock still in the ledger, waiting to be written off: <Amount value={r.books_expired.value} />.</>}
            {" "}<Link className="text-primary hover:underline" to="/finance/books/close?tab=data-issues">Data issues</Link> lists each difference with what to do.</p>
        </div>
      )}
    </Section>
  );
}

/** What a stock count covers: every batch on the pharmacy's shelves - expiry, unit cost, value - what Roy Books holds
 *  for it, and when it was last counted, so Finance and Pharmacy count against one list. */
function CountOverview({ onStart }: { onStart: () => void }) {
  const [filter, setFilter] = useState("");
  const [show, setShow] = useState("");
  const { data, isLoading, error } = useBooks<Dict>(["count-overview"], "/inventory/counts/overview");
  const rows: Dict[] = (data?.lines ?? []).filter((r: Dict) => (!filter || `${r.product_name} ${r.batch_number} ${r.sku}`.toLowerCase().includes(filter.toLowerCase()))
    && (!show || (show === "nocost" ? r.no_cost : show === "notinbooks" ? r.batch_status === "NOT IN BOOKS" : !r.last_counted)));
  const sm = data?.summary;
  return (
    <Section title="What a count covers" actions={<><Button size="sm" onClick={onStart}><Plus className="mr-1 h-4 w-4" />Start stock count</Button><CsvButton filename="stock-count-sheet.csv" rows={rows} /></>}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {sm && (
        <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Items" value={String(sm.items)} /><Stat label="Batches" value={String(sm.lines)} />
          <Stat label="Shelf value" value={naira(sm.shelf_value)} /><Stat label="In the books" value={naira(sm.book_value)} sub={`${sm.not_in_books} batches not in the books`} />
          <Stat label="Never counted" value={String(sm.never_counted)} sub={`${sm.no_cost_lines} without a cost`} />
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Input className="h-9 w-64 border" placeholder="Drug, batch or code" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={show} onChange={(e) => setShow(e.target.value)}>
          <option value="">All batches in date</option><option value="nocost">No unit cost</option>
          <option value="notinbooks">Not in the books</option><option value="never">Never counted</option></select>
      </div>
      {data && (rows.length === 0 ? <Empty>No batches match.</Empty> : (
        <Table>
          <TableHeader><TableRow><TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead>Expiry</TableHead><TableHead className="text-right">On the shelf</TableHead>
            <TableHead className="text-right">Unit cost</TableHead><TableHead className="text-right">Value</TableHead><TableHead className="text-right">In the books</TableHead><TableHead>Status</TableHead><TableHead>Last counted</TableHead></TableRow></TableHeader>
          <TableBody>{rows.slice(0, 1000).map((r: Dict) => (
            <TableRow key={r.ops_batch_id}>
              <TableCell className="text-sm">{r.product_name}{r.strength ? ` ${r.strength}` : ""}<div className="font-mono text-xs text-muted-foreground">{r.sku}</div></TableCell>
              <TableCell className="font-mono text-xs">{r.batch_number}</TableCell>
              <TableCell className="whitespace-nowrap text-xs">{fmtDate(r.expiry_date)}</TableCell>
              <TableCell className="text-right">{num(r.shelf_qty)}</TableCell>
              <TableCell className={`text-right ${r.no_cost ? "text-amber-700" : ""}`}>{r.no_cost ? "none" : <Amount value={r.unit_cost} />}</TableCell>
              <TableCell className="text-right"><Amount value={r.shelf_value} blankZero /></TableCell>
              <TableCell className="text-right">{r.book_qty == null ? "—" : num(r.book_qty)}</TableCell>
              <TableCell className="text-xs">{String(r.batch_status).toLowerCase()}</TableCell>
              <TableCell className="whitespace-nowrap text-xs">{fmtDate(r.last_counted) || "never"}</TableCell>
            </TableRow>))}</TableBody>
        </Table>
      ))}
    </Section>
  );
}

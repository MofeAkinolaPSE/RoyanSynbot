import { useState } from "react";
import { Link } from "react-router-dom";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, CsvButton, Empty, ErrorNote, Loading, Section, Stat, useBooks } from "@/components/books/kit";
import { Dict, naira, num } from "@/lib/books-api";

/** What each status means, in the words Pharmacy and Finance use. */
const STATUS: Record<string, { label: string; tone: string }> = {
  MATCH: { label: "Agrees", tone: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200" },
  NOT_IN_BOOKS: { label: "Not in the books yet", tone: "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200" },
  NO_COST: { label: "No unit cost", tone: "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200" },
  QTY_DIFFERS: { label: "Quantities differ", tone: "bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-200" },
  COST_DIFFERS: { label: "Costs differ", tone: "bg-orange-100 text-orange-800 dark:bg-orange-500/20 dark:text-orange-200" },
  BOOKS_ONLY: { label: "Only in the books", tone: "bg-purple-100 text-purple-800 dark:bg-purple-500/20 dark:text-purple-200" },
};

/**
 * Pharmacy and department stores beside Roy Books, item by item (9 Dec 2026: "link what the pharmacy is saying and
 * what the finance is saying"). Left: what the pharmacy's shelf holds (its batches x their unit cost). Right: what
 * the books hold (the cost layers). Each row says whether they agree and, if not, the one thing to do. Department
 * stores are compared store by store underneath.
 */
export function StockMatch() {
  const { data, isLoading, error } = useBooks<Dict>(["stock-match"], "/inventory/reconciliation/items");
  const [show, setShow] = useState("problems");
  const [filter, setFilter] = useState("");
  const items: Dict[] = data?.items ?? [];
  const rows = items.filter((r) => (show === "" || (show === "problems" ? r.status !== "MATCH" : r.status === show))
    && (!filter || `${r.product_name} ${r.sku ?? ""}`.toLowerCase().includes(filter.toLowerCase())));
  const c: Dict = data?.counts ?? {};
  return (
    <Section title="Pharmacy says / Roy Books says - item by item" actions={<CsvButton filename="pharmacy-vs-books.csv" rows={rows} />}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (
        <div className="space-y-4 text-sm">
          <p className="max-w-4xl text-foreground/80">
            Each drug's quantity and value on the pharmacy's shelf (its batches at their unit cost) beside the same drug in Roy Books.
            When they agree the row says <strong>Agrees</strong>. When they do not, the last column says what to do. Every fix is made where the work happens:
            a count in Stock counts, a cost in Unit cost and selling price.
            {!data.live && <> The books are <strong>not live yet</strong>, so every item shows "Not in the books yet": pressing <strong>Go live now</strong> loads the shelf as the opening stock.</>}
          </p>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Pharmacy says (value)" value={naira(data.totals.shelf_value)} sub={`${items.length} items`} />
            <Stat label="Roy Books says (value)" value={naira(data.totals.book_value)} />
            <Stat label="Agree" value={String(c.MATCH ?? 0)} tone="good" />
            <Stat label="To look at" value={String(items.length - (c.MATCH ?? 0))} tone={items.length - (c.MATCH ?? 0) ? "warn" : "good"}
                  sub={Object.entries(c).filter(([k]) => k !== "MATCH").map(([k, v]) => `${v} ${STATUS[k]?.label.toLowerCase() ?? k}`).join(" · ") || "nothing"} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Input className="h-9 w-64" placeholder="Drug or code" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <select className="h-9 rounded-md border bg-background px-2 text-sm" value={show} onChange={(e) => setShow(e.target.value)}>
              <option value="problems">Only those that differ</option><option value="">All items</option>
              {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label} ({c[k] ?? 0})</option>)}
            </select>
          </div>
          {rows.length === 0 ? <Empty>{show === "problems" ? "Pharmacy and Roy Books agree on every item." : "No items match."}</Empty> : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead rowSpan={2}>Drug</TableHead>
                  <TableHead colSpan={2} className="border-l text-center">Pharmacy says</TableHead>
                  <TableHead colSpan={2} className="border-l text-center">Roy Books says</TableHead>
                  <TableHead colSpan={2} className="border-l text-center">Difference</TableHead>
                  <TableHead rowSpan={2} className="border-l">Status</TableHead><TableHead rowSpan={2}>What to do</TableHead>
                </TableRow>
                <TableRow>
                  <TableHead className="border-l text-right">Qty</TableHead><TableHead className="text-right">Value</TableHead>
                  <TableHead className="border-l text-right">Qty</TableHead><TableHead className="text-right">Value</TableHead>
                  <TableHead className="border-l text-right">Qty</TableHead><TableHead className="text-right">Value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>{rows.slice(0, 800).map((r) => (
                <TableRow key={`${r.formulary_id}-${r.sku}`}>
                  <TableCell>{r.product_name}{r.strength ? ` ${r.strength}` : ""}<div className="font-mono text-xs text-foreground/60">{r.sku ?? ""}{r.batches ? ` · ${r.batches} batch${r.batches === 1 ? "" : "es"}` : ""}</div></TableCell>
                  <TableCell className="border-l text-right">{num(r.shelf_qty)}</TableCell><TableCell className="text-right"><Amount value={r.shelf_value} blankZero /></TableCell>
                  <TableCell className="border-l text-right">{num(r.book_qty)}</TableCell><TableCell className="text-right"><Amount value={r.book_value} blankZero /></TableCell>
                  <TableCell className={`border-l text-right ${Number(r.qty_difference) ? "font-medium text-red-600" : ""}`}>{Number(r.qty_difference) ? num(r.qty_difference) : "-"}</TableCell>
                  <TableCell className="text-right">{Number(r.value_difference) ? <Amount value={r.value_difference} /> : "-"}</TableCell>
                  <TableCell className="border-l"><span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${STATUS[r.status]?.tone ?? ""}`}>{STATUS[r.status]?.label ?? r.status}</span></TableCell>
                  <TableCell className="max-w-xs text-xs text-foreground/80">{r.next_step}</TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
          )}

          <div className="pt-2">
            <h4 className="mb-1 font-semibold">Department stores</h4>
            <p className="mb-2 text-xs text-foreground/70">Each store's shelf (its batches at their unit cost) beside what Roy Books holds for that store. A store reaches the books when Finance puts it there after a count (Stock › All departments).</p>
            <Table>
              <TableHeader><TableRow><TableHead>Store</TableHead><TableHead className="text-right">Batches</TableHead><TableHead className="text-right">Store says</TableHead>
                <TableHead className="text-right">Roy Books says</TableHead><TableHead className="text-right">Difference</TableHead><TableHead>Without a cost</TableHead><TableHead>What to do</TableHead></TableRow></TableHeader>
              <TableBody>{(data.stores ?? []).map((s: Dict) => (
                <TableRow key={s.department}>
                  <TableCell>{s.department.charAt(0) + s.department.slice(1).toLowerCase().replace("_", " ")}{!s.in_books && <span className="ml-1 text-xs text-sky-700">(not in the books)</span>}</TableCell>
                  <TableCell className="text-right">{num(s.batches)}</TableCell>
                  <TableCell className="text-right"><Amount value={s.shelf_value} blankZero /></TableCell>
                  <TableCell className="text-right"><Amount value={s.book_value} blankZero /></TableCell>
                  <TableCell className="text-right">{Math.abs(Number(s.difference)) >= 1 ? <Amount value={s.difference} /> : "-"}</TableCell>
                  <TableCell className={s.no_cost ? "text-amber-700" : ""}>{s.no_cost ? `${s.no_cost} batches` : "none"}</TableCell>
                  <TableCell className="text-xs text-foreground/80">{s.next_step || "Agrees"}</TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
            <p className="mt-2 text-xs text-foreground/70">Unit costs and selling prices: <Link className="text-primary hover:underline" to="/finance/books/stock?tab=costs">Unit cost and selling price</Link>. Counts: <Link className="text-primary hover:underline" to="/finance/books/stock?tab=counts">Stock counts</Link>.</p>
          </div>
        </div>
      )}
    </Section>
  );
}

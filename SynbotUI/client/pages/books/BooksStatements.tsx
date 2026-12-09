import { Fragment, ReactNode, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BooksShell } from "@/components/books/BooksShell";
import { sourceTarget } from "@/components/books/drill-context";
import { AccountSheet, Amount, CsvButton, DateRange, DrillLink, Empty, ErrorNote, JournalSheet, Loading, Section, useBooks } from "@/components/books/kit";
import { books, Dict, fmtDate, monthStart, naira, openDocFile, today, yearStart } from "@/lib/books-api";
import { Paperclip } from "lucide-react";

/** Financial statements and Sage-style journals. Every figure drills to its ledger lines. */
export default function BooksStatements() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "pl";
  const [account, setAccount] = useState<Dict | null>(null);
  const [drillRange, setDrillRange] = useState({ from: yearStart(), to: today() });
  const drill = (a: Dict, from: string, to: string) => { if (a.account_id) { setDrillRange({ from, to }); setAccount({ id: a.account_id, code: a.code, name: a.name }); } };
  return (
    <BooksShell title="Reports" actions={<Button size="sm" variant="outline" onClick={() => window.print()}><Printer className="mr-1 h-4 w-4" />Print</Button>}>
      <Tabs value={tab} onValueChange={(v) => { const p = new URLSearchParams(params); p.set("tab", v); setParams(p, { replace: true }); }}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="pl" data-tour-id="books-statements-pl">Income statement</TabsTrigger>
          <TabsTrigger value="bs" data-tour-id="books-statements-bs">Balance sheet</TabsTrigger>
          <TabsTrigger value="cf" data-tour-id="books-statements-cf">Cash flow</TabsTrigger>
          <TabsTrigger value="opex" data-tour-id="books-statements-opex">Operating expenses</TabsTrigger>
          <TabsTrigger value="re" data-tour-id="books-statements-re">Retained earnings</TabsTrigger>
          <TabsTrigger value="budget" data-tour-id="books-statements-budget">Budget vs actual</TabsTrigger>
          <TabsTrigger value="journals" data-tour-id="books-statements-journals">Journals</TabsTrigger>
        </TabsList>
        <TabsContent value="pl"><IncomeStatement onDrill={drill} /></TabsContent>
        <TabsContent value="bs"><BalanceSheet onDrill={drill} /></TabsContent>
        <TabsContent value="cf"><CashFlow onDrill={drill} /></TabsContent>
        <TabsContent value="opex"><OperatingExpenses onDrill={drill} /></TabsContent>
        <TabsContent value="re"><RetainedEarnings /></TabsContent>
        <TabsContent value="budget"><BudgetVsActual onDrill={drill} /></TabsContent>
        <TabsContent value="journals">
          <Section title="Journals">
            <p className="text-sm text-muted-foreground">The eight books of original entry - Sales, Cash Receipts, Cash Disbursements, Purchases, Cost of Goods Sold,
              General, Inventory Adjustments and Fixed Assets - for any period, Sage's years and Roy Books together, are in{" "}
              <Link className="text-primary hover:underline" to={`/finance/books/ledger?tab=by-type&kind=${params.get("kind") ?? "sales"}`}>Journals &amp; Ledger › Journals by type</Link>.</p>
          </Section>
        </TabsContent>
      </Tabs>
      <AccountSheet account={account} from={drillRange.from} to={drillRange.to} onClose={() => setAccount(null)} />
    </BooksShell>
  );
}

type Drill = (a: Dict, from: string, to: string) => void;

function Line({ label, value, compare, bold, indent, onClick, border }: { label: ReactNode; value: any; compare?: any; bold?: boolean; indent?: boolean; onClick?: () => void; border?: boolean }) {
  return (
    <TableRow className={`${onClick ? "cursor-pointer hover:bg-muted/50" : ""} ${border ? "border-t-2" : ""}`} onClick={onClick}>
      <TableCell className={`${indent ? "pl-8" : ""} ${bold ? "font-semibold" : ""}`}>{label}</TableCell>
      <TableCell className="text-right"><Amount value={value} bold={bold} /></TableCell>
      {compare !== undefined && <TableCell className="text-right text-muted-foreground"><Amount value={compare} bold={bold} /></TableCell>}
    </TableRow>
  );
}

function IncomeStatement({ onDrill }: { onDrill: Drill }) {
  const [sp] = useSearchParams();
  // ?from=&to= (e.g. a month clicked on the Control Tower's chart) opens that period
  const [range, setRange] = useState({ from: sp.get("from") ?? yearStart(), to: sp.get("to") ?? today() });
  const [compare, setCompare] = useState(sp.get("compare") === "1");
  const prior = { from: shiftYear(range.from), to: shiftYear(range.to) };
  const { data, isLoading, error } = useBooks<any>(["pl", range, compare], "/reports/income-statement",
    { ...range, ...(compare ? { compare_from: prior.from, compare_to: prior.to } : {}) });
  const cmp = data?.comparison;
  const cmpLine = (section: number, id: string) => cmp?.sections[section].lines.find((l: Dict) => l.account_id === id)?.amount ?? 0;
  const csv = data?.sections.flatMap((s: Dict) => s.lines.map((l: Dict) => ({ section: s.title, code: l.code, account: l.name, amount: l.amount })));
  return (
    <Section title="Income statement (profit & loss)" actions={<CsvButton filename={`income-statement-${range.from}-${range.to}.csv`} rows={csv} />}>
      <div className="mb-3 flex flex-wrap items-end gap-4">
        <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t })} />
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setRange({ from: monthStart(), to: today() })}>This month</Button>
          <Button size="sm" variant="ghost" onClick={() => setRange({ from: yearStart(), to: today() })}>Year to date</Button>
        </div>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />compare with same period last year</label>
      </div>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (
        <Table className="max-w-3xl">
          {cmp && <TableHeader><TableRow><TableHead /><TableHead className="text-right">{fmtDate(range.from)} – {fmtDate(range.to)}</TableHead><TableHead className="text-right">{fmtDate(prior.from)} – {fmtDate(prior.to)}</TableHead></TableRow></TableHeader>}
          <TableBody>
            {data.sections.map((s: Dict, si: number) => (s.lines.length > 0 || si < 2) && (
              <PLSection key={s.title} s={s} cmpTotal={cmp ? cmp.sections[si].total : undefined}
                         cmpOf={cmp ? (id: string) => cmpLine(si, id) : undefined} onDrill={(l) => onDrill(l, range.from, range.to)}
                         after={si === 1 ? <Line label="Gross profit" value={data.gross_profit} compare={cmp?.gross_profit} bold border /> :
                                si === 2 ? <Line label="Operating profit" value={data.operating_profit} compare={cmp?.operating_profit} bold border /> : null} />
            ))}
            <Line label="Net profit" value={data.net_profit} compare={cmp?.net_profit} bold border />
          </TableBody>
        </Table>
      )}
      {data && (
        <div className="mt-3 flex flex-wrap gap-6 text-sm text-muted-foreground">
          <Link className="text-primary hover:underline" to={`/finance/books/reports?r=sales-analysis&from=${range.from}&to=${range.to}`}>Trace revenue → month → customer → invoice</Link>
          {data.gross_margin_pct != null && <span>Gross margin {data.gross_margin_pct}%</span>}
          {data.year_to_date && <span>Year to date (from {fmtDate(data.year_to_date.date_from)}): revenue <Amount value={data.year_to_date.revenue} /> · net profit <Amount value={data.year_to_date.net_profit} /></span>}
        </div>
      )}
    </Section>
  );
}

function PLSection({ s, cmpTotal, cmpOf, onDrill, after }: { s: Dict; cmpTotal?: any; cmpOf?: (id: string) => any; onDrill: (l: Dict) => void; after?: ReactNode }) {
  return (
    <>
      <TableRow><TableCell colSpan={cmpOf ? 3 : 2} className="pt-4 text-xs font-semibold uppercase text-muted-foreground">{s.title}</TableCell></TableRow>
      {s.lines.map((l: Dict) => <Line key={l.account_id} indent label={<span><span className="font-mono text-xs text-muted-foreground">{l.code}</span> {l.name}</span>} value={l.amount} compare={cmpOf?.(l.account_id)} onClick={() => onDrill(l)} />)}
      <Line label={`Total ${s.title.toLowerCase()}`} value={s.total} compare={cmpTotal} bold />
      {after}
    </>
  );
}

function BalanceSheet({ onDrill }: { onDrill: Drill }) {
  const [asOf, setAsOf] = useState(today());
  const { data, isLoading, error } = useBooks<any>(["bs", asOf], "/reports/balance-sheet", { as_of: asOf });
  const sec = (s: Dict) => (
    <>
      <TableRow><TableCell colSpan={2} className="pt-3 text-xs font-semibold uppercase text-muted-foreground">{s.title}</TableCell></TableRow>
      {s.lines.map((l: Dict, i: number) => <Line key={l.account_id ?? i} indent label={<span><span className="font-mono text-xs text-muted-foreground">{l.code}</span> {l.name}
        {SUBLEDGER[l.subtype] && <Link onClick={(e) => e.stopPropagation()} className="ml-2 text-xs text-primary hover:underline" to={SUBLEDGER[l.subtype][1]}>{SUBLEDGER[l.subtype][0]} →</Link>}</span>} value={l.amount}
        onClick={l.account_id ? () => onDrill(l, "1900-01-01", asOf) : undefined} />)}
      <Line label={`Total ${s.title.toLowerCase()}`} value={s.total} bold />
    </>
  );
  const csv = data ? [...data.assets, ...data.liabilities, data.equity].flatMap((s: Dict) => s.lines.map((l: Dict) => ({ section: s.title, code: l.code, account: l.name, amount: l.amount }))) : undefined;
  return (
    <Section title="Balance sheet" actions={<CsvButton filename={`balance-sheet-${asOf}.csv`} rows={csv} />}>
      <DateRange single to={asOf} onChange={(_, t) => setAsOf(t)} />
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (
        <>
          <div className={`mt-2 text-sm font-medium ${data.balanced ? "text-emerald-600" : "text-red-600"}`}>{data.balanced ? "✓ Assets equal liabilities plus equity" : <>✗ Out of balance by <Amount value={data.difference} /></>}</div>
          <div className="mt-3 grid gap-6 lg:grid-cols-2">
            <Table><TableBody>{data.assets.map((s: Dict) => <SectionFrag key={s.title}>{sec(s)}</SectionFrag>)}<Line label="TOTAL ASSETS" value={data.total_assets} bold border /></TableBody></Table>
            <Table><TableBody>
              {data.liabilities.map((s: Dict) => <SectionFrag key={s.title}>{sec(s)}</SectionFrag>)}
              <Line label="Total liabilities" value={data.total_liabilities} bold border />
              {sec(data.equity)}
              <Line label="TOTAL LIABILITIES & EQUITY" value={data.total_liabilities_and_equity} bold border />
            </TableBody></Table>
          </div>
        </>
      )}
    </Section>
  );
}
const SUBLEDGER: Record<string, [string, string]> = {
  RECEIVABLE: ["by customer", "/finance/books/sales?tab=aging"],
  PAYABLE: ["by supplier", "/finance/books/purchases?tab=aging"],
  INVENTORY: ["by product & batch", "/finance/books/stock?tab=valuation"],
  FIXED_ASSET: ["asset register", "/finance/books/assets"],
  CASH: ["bank register", "/finance/books/banking"],
};
const SectionFrag = ({ children }: { children: ReactNode }) => <>{children}</>;

function CashFlow({ onDrill }: { onDrill: Drill }) {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const { data, isLoading, error } = useBooks<any>(["cf", range], "/reports/cash-flow", range);
  const lines = (ls: Dict[]) => ls.map((l) => <Line key={l.account_id} indent label={l.name} value={l.amount} onClick={() => onDrill(l, range.from, range.to)} />);
  return (
    <Section title="Cash flow statement (indirect)">
      <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t })} />
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (
        <Table className="mt-3 max-w-3xl">
          <TableBody>
            <TableRow><TableCell colSpan={2} className="text-xs font-semibold uppercase text-muted-foreground">Operating activities</TableCell></TableRow>
            <Line indent label="Net profit" value={data.operating.net_profit} />
            {lines(data.operating.adjustments)}{lines(data.operating.working_capital)}
            <Line label="Net cash from operating activities" value={data.operating.total} bold />
            <TableRow><TableCell colSpan={2} className="pt-4 text-xs font-semibold uppercase text-muted-foreground">Investing activities</TableCell></TableRow>
            {lines(data.investing.lines)}<Line label="Net cash from investing activities" value={data.investing.total} bold />
            <TableRow><TableCell colSpan={2} className="pt-4 text-xs font-semibold uppercase text-muted-foreground">Financing activities</TableCell></TableRow>
            {lines(data.financing.lines)}<Line label="Net cash from financing activities" value={data.financing.total} bold />
            <Line label="Net change in cash" value={data.net_change} bold border />
            <Line label="Cash at start" value={data.opening_cash} /><Line label="Cash at end" value={data.closing_cash} bold />
          </TableBody>
        </Table>
      )}
      {data && <p className={`mt-2 text-xs ${data.reconciles ? "text-emerald-600" : "text-red-600"}`}>{data.reconciles ? "✓ Reconciles to the cash & bank accounts" : "✗ Does not reconcile to cash — check journals posting directly between cash and equity"}</p>}
    </Section>
  );
}

function RetainedEarnings() {
  const [range, setRange] = useState({ from: yearStart(), to: today() });
  const { data, isLoading, error } = useBooks<any>(["re", range], "/reports/retained-earnings", range);
  return (
    <Section title="Statement of retained earnings">
      <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t })} />
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (
        <Table className="mt-3 max-w-2xl"><TableBody>
          <Line label={`Retained earnings at ${fmtDate(data.date_from)}`} value={data.opening} />
          <Line label="Adjustments posted to retained earnings" value={data.adjustments} />
          <Line label="Net profit for the period" value={data.net_profit} />
          {Number(data.closed_to_retained_earnings) !== 0 && <Line label="(of which closed at year end)" value={data.closed_to_retained_earnings} indent />}
          <Line label={`Retained earnings at ${fmtDate(data.date_to)}`} value={data.closing} bold border />
        </TableBody></Table>
      )}
    </Section>
  );
}

function BudgetVsActual({ onDrill }: { onDrill: Drill }) {
  const [range, setRange] = useState({ from: yearStart(), to: today() });
  const { data: budgets } = useBooks<Dict[]>(["budgets"], "/budgets");
  const [budget, setBudget] = useState("");
  const chosen = budget || budgets?.find((b) => b.status === "APPROVED")?.id || budgets?.[0]?.id || "";
  const { data, isLoading, error } = useBooks<any>(["bva", chosen, range], "/reports/budget-vs-actual", { budget_id: chosen, ...range }, !!chosen);
  return (
    <Section title="Budget vs actual" actions={<CsvButton filename="budget-vs-actual.csv" rows={data?.rows} />}>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={chosen} onChange={(e) => setBudget(e.target.value)}>
          {(budgets ?? []).map((b) => <option key={b.id} value={b.id}>{b.name} ({b.status.toLowerCase()})</option>)}
        </select>
        <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t })} />
      </div>
      {budgets && budgets.length === 0 && <Empty>No budgets yet — create one under Setup → Budgets.</Empty>}
      {isLoading && chosen && <Loading />}<ErrorNote error={error} />
      {data && (
        <Table>
          <TableHeader><TableRow><TableHead>Account</TableHead><TableHead className="text-right">Budget</TableHead><TableHead className="text-right">Actual</TableHead><TableHead className="text-right">Variance</TableHead><TableHead className="text-right">%</TableHead></TableRow></TableHeader>
          <TableBody>{data.rows.map((r: Dict) => (
            <TableRow key={r.account_id} className="cursor-pointer hover:bg-muted/50" onClick={() => onDrill(r, range.from, range.to)}>
              <TableCell><span className="font-mono text-xs text-muted-foreground">{r.code}</span> {r.name}</TableCell>
              <TableCell className="text-right"><Amount value={r.budget} /></TableCell><TableCell className="text-right"><Amount value={r.actual} /></TableCell>
              <TableCell className={`text-right ${r.favourable ? "text-emerald-600" : "text-red-600"}`}>{Number(r.variance).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</TableCell>
              <TableCell className="text-right text-xs">{r.variance_pct != null ? `${r.variance_pct}%` : "—"}</TableCell>
            </TableRow>
          ))}</TableBody>
        </Table>
      )}
    </Section>
  );
}

const JOURNAL_KINDS = [
  ["sales", "Sales journal"], ["cash-receipts", "Cash receipts journal"], ["purchases", "Purchases journal"],
  ["cash-disbursements", "Cash disbursements journal"], ["cogs", "Cost of goods sold journal"],
  ["inventory-adjustments", "Inventory adjustments journal"], ["general", "General journal"], ["assets", "Fixed assets journal"],
];

function JournalReports() {
  const [sp] = useSearchParams();
  const [kind, setKind] = useState(sp.get("kind") ?? "sales");
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [journal, setJournal] = useState<string | null>(null);
  const { data, isLoading, error } = useBooks<any>(["jr", kind, range], "/reports/journal", { kind, ...range });
  return (
    <Section title={JOURNAL_KINDS.find((k) => k[0] === kind)?.[1]} actions={<CsvButton filename={`${kind}-journal-${range.from}-${range.to}.csv`} rows={data?.rows} />}>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={kind} onChange={(e) => setKind(e.target.value)}>
          {JOURNAL_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t })} />
      </div>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (data.rows.length === 0 ? <Empty>No entries in this period.</Empty> : (
        <Table>
          <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Reference</TableHead><TableHead>Account</TableHead><TableHead>Description</TableHead><TableHead className="text-right">Debit</TableHead><TableHead className="text-right">Credit</TableHead></TableRow></TableHeader>
          <TableBody>
            {data.rows.map((r: Dict, i: number) => (
              <TableRow key={i} className="cursor-pointer hover:bg-muted/50" onClick={() => setJournal(r.journal_id)}>
                <TableCell className="whitespace-nowrap">{fmtDate(r.date)}</TableCell><TableCell className="font-mono text-xs"><DrillLink to={sourceTarget(r.source_type, r.source_id)}>{r.reference ?? r.journal_number}</DrillLink></TableCell>
                <TableCell className="text-xs">{r.account_code} {r.account_name}</TableCell>
                <TableCell className="max-w-[240px] truncate text-xs">{r.product_sku && <><DrillLink to={{ type: "product", id: r.product_sku }}>{r.product_sku}</DrillLink> · </>}{r.description}</TableCell>
                <TableCell className="text-right"><Amount value={r.debit} blankZero /></TableCell><TableCell className="text-right"><Amount value={r.credit} blankZero /></TableCell>
              </TableRow>
            ))}
            <TableRow className="font-semibold"><TableCell colSpan={4}>Totals</TableCell><TableCell className="text-right"><Amount value={data.total_debit} /></TableCell><TableCell className="text-right"><Amount value={data.total_credit} /></TableCell></TableRow>
          </TableBody>
        </Table>
      ))}
      <JournalSheet id={journal} onClose={() => setJournal(null)} />
    </Section>
  );
}

function shiftYear(d: string) {
  const [y, m, day] = d.split("-").map(Number);
  const last = new Date(y - 1, m, 0).getDate();
  return `${y - 1}-${String(m).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** Operating expenses (finance meeting, 9 Dec 2026): every expense paid or billed, by account, with its supplier,
 *  reference and receipt - an expense shows here the moment it is posted. Cost of sales is on the income statement. */
function OperatingExpenses({ onDrill }: { onDrill: Drill }) {
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const { data, isLoading, error } = useBooks<any>(["opex", range], "/reports/operating-expenses", range);
  const files = async (e: Dict) => {
    const list = await books.get<Dict[]>(`/documents/${e.source_type}/${e.source_id}/files`);
    for (const f of list ?? []) await openDocFile(f.id);
  };
  return (
    <Section title="Operating expenses" actions={data && <span className="text-sm">Total <strong>{naira(data.total)}</strong></span>}>
      <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t })} />
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && data.accounts.length === 0 && <Empty>No operating expenses in these dates. Expenses paid in Purchases &amp; Payables (Pay supplier, One-off payment) or billed by a supplier show here at once.</Empty>}
      {data && data.accounts.length > 0 && (
        <Table className="mt-3">
          <TableHeader><TableRow><TableHead>Account / entry</TableHead><TableHead>Supplier</TableHead><TableHead>Reference</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
          <TableBody>
            {data.accounts.map((a: Dict) => (
              <Fragment key={a.account_id}>
                <TableRow className="cursor-pointer bg-muted/30 hover:bg-muted/50" onClick={() => setOpen({ ...open, [a.account_id]: !open[a.account_id] })}>
                  <TableCell className="font-medium">{open[a.account_id] ? "▾" : "▸"} {a.code} {a.name} <span className="text-xs font-normal text-muted-foreground">({a.entries.length})</span></TableCell>
                  <TableCell /><TableCell>
                    <button type="button" className="text-xs text-primary underline" onClick={(ev) => { ev.stopPropagation(); onDrill(a, range.from, range.to); }}>ledger</button>
                  </TableCell>
                  <TableCell className="text-right font-semibold"><Amount value={a.total} /></TableCell>
                </TableRow>
                {open[a.account_id] && a.entries.map((e: Dict, i: number) => (
                  <TableRow key={`${a.account_id}-${i}`} className="text-xs">
                    <TableCell className="pl-8">{fmtDate(e.journal_date)} · {e.description}</TableCell>
                    <TableCell>{e.supplier ?? "—"}</TableCell>
                    <TableCell className="font-mono">{e.source_ref ?? e.journal_number}
                      {Number(e.files) > 0 && <button type="button" className="ml-2 inline-flex items-center gap-0.5 text-primary" title="Open the receipt / invoice" onClick={() => void files(e)}><Paperclip className="h-3 w-3" />{e.files}</button>}</TableCell>
                    <TableCell className="text-right"><Amount value={e.amount} /></TableCell>
                  </TableRow>
                ))}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CheckCircle2, ChevronDown, FileText, Plus, RefreshCw } from "lucide-react";
import { Line, LineChart, ResponsiveContainer } from "recharts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BooksShell, currentCompany } from "@/components/books/BooksShell";
import { DataIssuesBanner } from "@/components/books/data-issues";
import { ActivityInBooks } from "@/components/books/ActivityInBooks";
import { MoneyMovement } from "@/components/books/MoneyMovement";
import { ProfitStory } from "@/components/books/ProfitStory";
import { GoLiveButton } from "@/components/books/GoLiveButton";
import { Amount, DateRange, DrillLink, ErrorNote, Loading, Section, useBooks } from "@/components/books/kit";

/** Chart colours, light and dark: income = blue, costs = orange (the reference palette's first two categorical slots,
 *  validated adjacent for colour-blind readers); profit is a neutral line. */
const CT_COLORS = `:root { --ct-rev: #257de0; --ct-cost: #f47230; } .dark { --ct-rev: #338ced; --ct-cost: #e76624; }`;
import { Dict, fmtDate, naira, today } from "@/lib/books-api";

/** Finance Control Tower (redesigned 9 Dec 2026: "a centralised hub for the entire finance ... make it feel more
 *  alive"). Read top to bottom: is everything in the books, the headline figures with their 12-month trend, how the
 *  business is doing month by month, how money moved through the banks, what was posted most recently, who owes
 *  and is owed. Every figure, bar and row opens what is behind it. Charts follow the books' latest 12 months, so
 *  before go-live they show Sage's last year instead of an empty chart. */
export default function BooksOverview() {
  const [asOf, setAsOf] = useState(today());
  const navigate = useNavigate();
  const { data: d, isLoading, error, refetch, isFetching } = useBooks<any>(["dashboard", asOf], "/dashboard", { as_of: asOf });
  const k = d?.kpis;
  const actions: [string, string][] = [
    currentCompany() === "SCN" ? ["Scancare Billing & Cashier", "/hospital/radiology?tab=billing"] : ["Billing & Cashier", "/hospital/billing"],
    ["Record receipt / HMO remittance", "/finance/books/sales?new=receipt"],
    ["Supplier bill", "/finance/books/purchases?new=bill"], ["Pay supplier or expense", "/finance/books/purchases?new=payment"],
    ["Spend / receive money", "/finance/books/banking?new=voucher"], ["Journal entry", "/finance/books/ledger?new=journal"],
    ["Stock adjustment", "/finance/books/stock?new=adjustment"],
  ];
  const trend: Dict[] = (d?.trend ?? []).map((t: Dict) => ({
    ...t, label: monthLabel(t.month), revenue: Number(t.revenue), costs: Number(t.cost_of_sales) + Number(t.expenses), net_profit: Number(t.net_profit),
  }));
  const cashTrend: number[] = (d?.cash_trend ?? []).map((c: Dict) => Number(c.balance));
  const last = trend[trend.length - 1], prev = trend[trend.length - 2];
  const stale = d && d.trend_to !== d.as_of;

  return (
    <BooksShell title="Finance Control Tower"
                actions={<Button size="sm" variant="outline" onClick={() => refetch()}><RefreshCw className={`mr-1.5 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />Refresh</Button>}>
      <style>{CT_COLORS}</style>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <DateRange single to={asOf} onChange={(_, t) => setAsOf(t)} />
          {d && <BooksStatus d={d} />}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="sm" className="gap-1.5"><Plus className="h-4 w-4" />New<ChevronDown className="h-3.5 w-3.5 opacity-70" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {actions.map(([label, to]) => <DropdownMenuItem key={to} onSelect={() => navigate(to)}>{label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <DataIssuesBanner />
      {isLoading && <Loading />}
      <ErrorNote error={error} />
      {d && k && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
            <Kpi to="/finance/books/banking" label="Cash & bank" value={k.cash} spark={cashTrend}
                 sub={cashTrend.length > 1 ? delta(cashTrend[cashTrend.length - 1], cashTrend[cashTrend.length - 2], "on the month before") : undefined} />
            <Kpi to="/finance/books/statements?tab=pl" label={stale ? `Revenue · ${last?.label ?? ""}` : "Revenue this month"}
                 value={stale ? last?.revenue ?? 0 : k.revenue_mtd} spark={trend.map((t) => t.revenue)}
                 sub={stale ? (last && prev ? delta(last.revenue, prev.revenue, "on the month before") : undefined) : `year to date ${naira(k.revenue_ytd)}`} />
            <Kpi to="/finance/books/statements?tab=pl" label={stale ? `Net profit · ${last?.label ?? ""}` : "Net profit (year to date)"}
                 value={stale ? last?.net_profit ?? 0 : k.net_profit_ytd} spark={trend.map((t) => t.net_profit)}
                 tone={Number(stale ? last?.net_profit ?? 0 : k.net_profit_ytd) >= 0 ? "good" : "bad"}
                 sub={!stale && k.gross_margin_ytd_pct ? `gross margin ${k.gross_margin_ytd_pct}%` : "income less every cost"} />
            <Kpi to="/finance/books/sales?tab=aging" label="Owed to us" value={k.receivables}
                 sub={`${naira(k.overdue_receivables)} overdue · HMOs ${naira(k.hmo_receivables)}`} tone={Number(k.overdue_receivables) > 0 ? "warn" : undefined} />
            <Kpi to="/finance/books/purchases?tab=aging" label="We owe suppliers" value={k.payables} sub={`${naira(k.overdue_payables)} overdue`} />
            <Kpi to="/finance/books/stock" label="Stock value" value={Number(k.inventory_value) ? k.inventory_value : k.shelf_stock_value}
                 sub={Number(k.inventory_value) ? `pharmacy shelves ${naira(k.shelf_stock_value)}` : "pharmacy shelves, not in the books yet"}
                 tone={Number(k.inventory_value) ? undefined : "warn"} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <ProfitStory className="lg:col-span-2" />
            <div className="space-y-4">
            <Section title="Needs attention">
              <div className="space-y-1">
                {[
                  ["Journals awaiting approval", d.pending.journals_awaiting_approval, "/finance/books/ledger"],
                  ["Draft journals", d.pending.draft_journals, "/finance/books/ledger"],
                  ["Stock adjustments to approve", d.pending.draft_adjustments, "/finance/books/stock?tab=adjustments"],
                  ["Draft invoices", d.pending.draft_invoices, "/finance/books/sales"],
                  ["Bills / payments / dispenses not posted", d.pending.failed_operations_postings, "/finance/books/close?tab=operations"],
                  ["Pharmacy adjustments to approve", d.pending.pharmacy_adjustments, "/finance/books/stock?tab=adjustments"],
                  ["Open recalls", d.pending.open_recalls, "/finance/books/stock?tab=recalls"],
                ].map(([label, n, to]) => (
                  <Link key={label as string} to={to as string}
                        className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm transition hover:bg-muted">
                    <span>{label}</span>
                    <span className={`min-w-7 rounded-full px-2 text-center text-xs font-semibold ${Number(n) > 0 ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200" : "text-muted-foreground"}`}>{n}</span>
                  </Link>
                ))}
              </div>
              <div className="mt-3 border-t pt-3">
                <Link to="/finance/books/close?tab=controls" className="flex items-center gap-2 text-sm hover:underline">
                  {d.health_failures ? <AlertTriangle className="h-4 w-4 text-amber-500" /> : <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                  {d.health.length - d.health_failures} of {d.health.length} accounting checks pass
                </Link>
                <ul className="mt-1.5 space-y-1">
                  {d.health.filter((h: Dict) => h.status !== "PASS").slice(0, 4).map((h: Dict) => (
                    <li key={h.code} className="text-xs text-muted-foreground"><span className="font-medium text-foreground">{h.title}.</span> {h.message}</li>
                  ))}
                </ul>
              </div>
            </Section>
              <Section title="Owed to us, by age" actions={<Button asChild size="sm" variant="ghost"><Link to="/finance/books/sales?tab=aging">Details</Link></Button>}>
                <AgeBars buckets={d.ar_aging.buckets} totals={d.ar_aging.totals} />
              </Section>
              <Section title="We owe, by age" actions={<Button asChild size="sm" variant="ghost"><Link to="/finance/books/purchases?tab=aging">Details</Link></Button>}>
                <AgeBars buckets={d.ap_aging.buckets} totals={d.ap_aging.totals} />
              </Section>
            </div>
          </div>

          <div data-tour-id="books-money-movement"><MoneyMovement /></div>

          <div>
            <Section title="Latest in the books"
                     actions={<Button asChild size="sm" variant="outline"><Link to="/finance/books/ledger?tab=journals">All journal entries</Link></Button>}>
              <RecentTransactions rows={d.recent ?? []} />
            </Section>
          </div>
        </>
      )}
      <div data-tour-id="books-activity"><ActivityInBooks /></div>
    </BooksShell>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
const delta = (now: number, before: number, words: string) => {
  const d = now - before;
  if (!before) return `${d >= 0 ? "+" : "-"}${naira(Math.abs(d))} ${words}`;
  return `${d >= 0 ? "▲" : "▼"} ${Math.abs((d / Math.abs(before)) * 100).toFixed(0)}% ${words}`;
};
/** Live or not, and how fresh the books are - the first thing finance needs to know before reading any figure. */
function BooksStatus({ d }: { d: Dict }) {
  return (
    <div className={`flex flex-wrap items-center gap-2 rounded-md border px-3 py-1.5 text-xs ${d.live ? "border-emerald-300 bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10" : "border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10"}`}>
      <span className={`h-2 w-2 rounded-full ${d.live ? "bg-emerald-500 motion-safe:animate-pulse" : "bg-amber-500"}`} />
      {d.live ? <span><strong>Books live</strong> - the hospital's activity posts as it happens.</span>
        : <span><strong>Not live yet</strong> - the latest entries are from {fmtDate(String(d.latest_entry ?? ""))} (Sage).</span>}
      {!d.live && <GoLiveButton />}
    </div>
  );
}

/** A headline figure: click it for the detail; the line under it is its last 12 months. */
function Kpi({ to, label, value, sub, tone, spark }: { to: string; label: string; value: unknown; sub?: string; tone?: "good" | "warn" | "bad"; spark?: number[] }) {
  const navigate = useNavigate();
  const t = tone === "good" ? "text-emerald-700 dark:text-emerald-300" : tone === "warn" ? "text-amber-700 dark:text-amber-300" : tone === "bad" ? "text-red-700 dark:text-red-300" : "";
  return (
    <div role="link" tabIndex={0} onClick={() => navigate(to)} onKeyDown={(e) => e.key === "Enter" && navigate(to)} title="Open the detail behind this figure"
         className="group flex min-w-0 cursor-pointer flex-col justify-between rounded-xl border bg-card p-3 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md hover:ring-2 hover:ring-primary/30">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground"><span className="2xl:truncate">{label}</span><ArrowUpRight className="hidden h-3.5 w-3.5 shrink-0 sm:block opacity-0 transition group-hover:opacity-100" /></div>
      <div className={`mt-1 truncate text-[clamp(1rem,1.2vw,1.3rem)] font-bold tabular-nums ${t}`}>{naira(value as any)}</div>
      {spark && spark.length > 1 && (
        <div className="mt-1 h-8">
          <ResponsiveContainer>
            <LineChart data={spark.map((v, i) => ({ i, v }))} margin={{ top: 2, right: 2, left: 2, bottom: 2 }}>
              <Line dataKey="v" stroke="var(--ct-rev)" strokeWidth={1.75} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      {sub && <div className="mt-1 text-xs text-muted-foreground 2xl:truncate" title={sub}>{sub}</div>}
    </div>
  );
}

const KIND: Record<string, string> = { SJ: "Sale / invoice", CRJ: "Money received", CDJ: "Money paid", PJ: "Supplier bill", GENJ: "General journal", PRJ: "Payroll", INVJ: "Stock" };

/** The latest transactions in the books - Roy Books journals open their journal; Sage entries open the ledger. */
function RecentTransactions({ rows }: { rows: Dict[] }) {
  const navigate = useNavigate();
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing posted yet.</p>;
  return (
    <div className="divide-y">
      {rows.map((r) => {
        const dir = r.cash_in && !r.cash_out ? "in" : r.cash_out && !r.cash_in ? "out" : null;
        const body = (
          <div className="flex min-w-0 items-center gap-3 py-2">
            <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${dir === "in" ? "bg-blue-500/10 text-blue-600 dark:text-blue-400" : dir === "out" ? "bg-red-500/10 text-red-600 dark:text-red-400" : "bg-muted text-muted-foreground"}`}>
              {dir === "in" ? <ArrowDownLeft className="h-4 w-4" /> : dir === "out" ? <ArrowUpRight className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium">{r.description || r.number}</span>
                <span className="shrink-0 rounded bg-muted px-1.5 text-[10px] font-medium uppercase text-muted-foreground">{r.origin === "SAGE" ? "Sage" : "Roy Books"}</span>
              </div>
              <div className="truncate text-xs text-muted-foreground">{fmtDate(String(r.date))} · {KIND[r.jrnl] ?? r.jrnl ?? r.source_type} · {r.accounts}</div>
            </div>
            <div className="shrink-0 text-right text-sm font-semibold tabular-nums">
              {dir === "in" ? "+" : dir === "out" ? "-" : ""}{naira(r.amount)}
              <div className="text-[11px] font-normal text-muted-foreground">{dir === "in" ? "into bank / cash" : dir === "out" ? "out of bank / cash" : "no cash moved"}</div>
            </div>
          </div>
        );
        return r.journal_id
          ? <DrillLink key={r.key} className="block w-full !no-underline hover:bg-muted/50" to={{ type: "journal", id: r.journal_id, label: r.number }}>{body}</DrillLink>
          : <button key={r.key} type="button" className="block w-full text-left hover:bg-muted/50" onClick={() => navigate(`/finance/books/ledger?tab=journals`)}>{body}</button>;
      })}
    </div>
  );
}

function AgeBars({ buckets, totals }: { buckets: string[]; totals: string[] }) {
  const max = Math.max(...totals.map((t) => Math.abs(Number(t))), 1);
  const all = totals.reduce((n, t) => n + Number(t), 0), old = Number(totals[totals.length - 1] ?? 0);
  if (!totals.some((t) => Number(t))) return <p className="text-sm text-muted-foreground">Nothing is owed.</p>;
  return (
    <div className="space-y-2">
      <p className="text-sm"><strong>{naira(all)}</strong> in all{all > 0 && old > 0 ? <>; {((old / all) * 100).toFixed(0)}% of it has waited {buckets[buckets.length - 1].toLowerCase()} days</> : null}.</p>
      {buckets.map((b, i) => (
        <div key={b} className="grid grid-cols-[minmax(0,1fr)_auto] gap-y-0.5 max-sm:[&>*:nth-child(2)]:order-last max-sm:[&>*:nth-child(2)]:col-span-2 sm:grid-cols-[90px_1fr_140px] items-center gap-2 text-sm">
          <span className="text-muted-foreground">{b} days</span>
          <div className="h-2.5 rounded-full bg-muted"><div className={`h-2.5 rounded-full ${i >= 3 ? "bg-red-500" : i >= 1 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${(Math.abs(Number(totals[i])) / max) * 100}%` }} /></div>
          <span className="text-right"><Amount value={totals[i]} /></span>
        </div>
      ))}
    </div>
  );
}

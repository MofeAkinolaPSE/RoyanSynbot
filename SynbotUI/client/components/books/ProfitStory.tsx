import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { DrillLink, ErrorNote, Loading, Section, useBooks } from "@/components/books/kit";
import { byPeriod, everyPeriod, monthPeriod, niceAxis, Period, periodLabel, PeriodPicker, short, thisMonth, yearPeriod } from "@/components/books/period";
import { Dict, fmtDate, naira } from "@/lib/books-api";

/**
 * Income, costs and profit (Control Tower, 14 Dec 2026: "a better chart, with filters to drill down further").
 * The same ledger lines as the Income Statement, for any period: a sentence that says what happened, income beside
 * costs for each day or month, the profit that left, then what the income was made of and how the costs used it up.
 * Click a month to open its days, and any line to open its ledger. Income blue, costs orange, profit green / loss red.
 */
const COLORS = `.ps-root { --ps-up: #0f8a5f; --ps-down: #d03b3b; } .dark .ps-root { --ps-up: #2fa57a; --ps-down: #e66767; }`;

export function ProfitStory({ className = "" }: { className?: string }) {
  const [range, setRange] = useState<Period>(thisMonth());
  const { data: d, isLoading, error } = useBooks<Dict>(["profit-trend", range.from, range.to], "/dashboard/profit-trend", { from: range.from, to: range.to });
  const rows = useMemo(() => {
    if (!d) return [];
    const have = byPeriod(d.periods ?? []);
    return everyPeriod(range.from, range.to, d.grain).map((p) => {
      const r: Dict = have.get(p) ?? {};
      return { period: p, label: periodLabel(p, d.grain), income: Number(r.income ?? 0), costs: Number(r.costs ?? 0), cost_of_sales: Number(r.cost_of_sales ?? 0),
               expenses: Number(r.expenses ?? 0), profit: Number(r.profit ?? 0), quiet: !have.has(p) };
    });
  }, [d, range.from, range.to]);
  const monthly = d?.grain === "month";
  const open = (e: any) => { const r = e?.activePayload?.[0]?.payload; if (r && monthly) setRange(monthPeriod(r.period, range)); };
  const main = niceAxis(rows.flatMap((r) => [r.income, r.costs]).concat(0));
  const low = niceAxis(rows.map((r) => r.profit).concat(0));
  const nothing = d && !(d.periods ?? []).length;
  const lastYear = d?.last_activity ? Number(String(d.last_activity).slice(0, 4)) : null;
  const axis = { fontSize: 11, tickLine: false, axisLine: false, stroke: "hsl(var(--muted-foreground))" };
  const cursor = { fill: "hsl(var(--muted))", opacity: 0.5 };
  return (
    <Section className={`ps-root ${className}`} title="Income, costs and profit"
             actions={<Button asChild size="sm" variant="outline"><Link to={`/finance/books/statements?tab=pl&from=${range.from}&to=${range.to}`}>Income statement for these dates</Link></Button>}>
      <style>{COLORS}</style>
      <PeriodPicker value={range} onChange={setRange} years={d?.years} />
      {isLoading && <Loading />}<ErrorNote error={error} />
      {nothing && (
        <div className="rounded-md border border-dashed p-5 text-center text-sm text-muted-foreground">
          No income or costs are in the books for these dates.
          {lastYear && <> The latest are in {lastYear}: <button type="button" className="text-primary hover:underline" onClick={() => setRange(yearPeriod(lastYear))}>show {lastYear}</button>.</>}
        </div>
      )}
      {d && !nothing && (
        <div className="space-y-4">
          <Story d={d} rows={rows} />
          <div>
            <p className="mb-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1"><Dot c="var(--ct-rev)" />Income</span>
              <span className="inline-flex items-center gap-1"><Dot c="var(--ct-cost)" />Costs</span>
              <span>{monthly ? "Click a month to open its days." : "Each day of the period."}</span>
            </p>
            <div className="h-52">
              <ResponsiveContainer>
                <BarChart data={rows} syncId="ps" barGap={2} barCategoryGap="22%" margin={{ top: 6, right: 8, left: 0, bottom: 0 }} onClick={open}>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" minTickGap={14} {...axis} />
                  <YAxis width={60} ticks={main.ticks} domain={[main.ticks[0], main.ticks[main.ticks.length - 1]]} tickFormatter={(v) => short(v, main.step)} {...axis} />
                  <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" />
                  <Tooltip cursor={cursor} content={<Tip monthly={monthly} />} />
                  <Bar dataKey="income" fill="var(--ct-rev)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} cursor={monthly ? "pointer" : undefined} />
                  <Bar dataKey="costs" fill="var(--ct-cost)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} cursor={monthly ? "pointer" : undefined} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="mb-1 mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">What was left</span>
              <span className="inline-flex items-center gap-1"><Dot c="var(--ps-up)" />Profit (above the line)</span>
              <span className="inline-flex items-center gap-1"><Dot c="var(--ps-down)" />Loss (below)</span>
            </p>
            <div className="h-32">
              <ResponsiveContainer>
                <BarChart data={rows} syncId="ps" barCategoryGap="22%" margin={{ top: 6, right: 8, left: 0, bottom: 0 }} onClick={open}>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" minTickGap={14} {...axis} />
                  <YAxis width={60} ticks={low.ticks} domain={[low.ticks[0], low.ticks[low.ticks.length - 1]]} tickFormatter={(v) => short(v, low.step)} {...axis} />
                  <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" />
                  <Tooltip cursor={cursor} content={() => null} />
                  <Bar dataKey="profit" radius={4} maxBarSize={28} isAnimationActive={false} cursor={monthly ? "pointer" : undefined}>
                    {rows.map((r) => <Cell key={r.period} fill={r.profit >= 0 ? "var(--ps-up)" : "var(--ps-down)"} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
          <Waterfall d={d} />
        </div>
      )}
    </Section>
  );
}

const Dot = ({ c }: { c: string }) => <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: c }} />;

function Story({ d, rows }: { d: Dict; rows: Dict[] }) {
  const t = d.totals, income = Number(t.income), costs = Number(t.costs), profit = Number(t.profit), was = d.before;
  const active = rows.filter((r) => !r.quiet);
  const best = [...active].sort((a, b) => b.profit - a.profit)[0], worst = [...active].sort((a, b) => a.profit - b.profit)[0];
  const top = (d.cost_accounts ?? [])[0], src = (d.income_accounts ?? [])[0];
  const change = Number(was?.income) > 0 ? ((income - Number(was.income)) / Number(was.income)) * 100 : null;
  return (
    <div className="space-y-2">
      <div className="rounded-lg border-l-4 border-l-[color:var(--ct-rev)] bg-muted/40 px-4 py-3 text-sm leading-relaxed">
        From {fmtDate(String(d.from))} to {fmtDate(String(d.to))} the hospital earned <strong>{naira(income)}</strong> and its recorded costs were <strong>{naira(costs)}</strong>,
        {" "}{profit >= 0 ? "leaving a profit of" : "which is a loss of"} <strong>{naira(Math.abs(profit))}</strong>
        {income > 0 && profit > 0 && <> (₦{(profit / income).toFixed(2)} kept out of every ₦1 earned)</>}.
        {src && Number(src.amount) > 0 && income > 0 && <> {pct(src.amount, income)} of the income came from <strong>{src.name}</strong>.</>}
        {top && costs > 0 && <> The biggest cost was <strong>{top.name}</strong> ({naira(top.amount)}).</>}
        {change !== null && <> Income is {change >= 0 ? "up" : "down"} {Math.abs(change).toFixed(0)}% on {fmtDate(String(was.from))} to {fmtDate(String(was.to))} ({naira(was.income)}), when the {Number(was.profit) >= 0 ? "profit" : "loss"} was {naira(Math.abs(Number(was.profit)))}.</>}
        {d.grain === "month" && active.length > 2 && <> Best month: <strong>{best.label}</strong> ({naira(best.profit)}); weakest: <strong>{worst.label}</strong> ({worst.profit < 0 ? "a loss of " : ""}{naira(Math.abs(worst.profit))}).</>}
      </div>
      {income > 0 && Number(t.expenses) <= 0 && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs dark:border-amber-500/40 dark:bg-amber-500/10">
          <strong>This profit is not the full picture yet.</strong> No running costs (salaries, power, rent, repairs…) have been entered for these dates, so the real profit is lower. Enter them under New › Pay supplier or expense, or as a journal.
        </p>
      )}
    </div>
  );
}

/** Income at the top, each big cost taking its part of what is left, and the profit (or loss) at the bottom. */
function Waterfall({ d }: { d: Dict }) {
  const income = Number(d.totals.income), profit = Number(d.totals.profit);
  const earned: Dict[] = (d.income_accounts ?? []).filter((a: Dict) => Number(a.amount) > 0);
  const all: Dict[] = d.cost_accounts ?? [];
  const big = all.filter((a) => Number(a.amount) > 0).slice(0, 8);
  const rest = Number(d.totals.costs) - big.reduce((n, a) => n + Number(a.amount), 0);
  let left = income;
  const steps = big.map((a) => { const start = left; left -= Number(a.amount); return { a, name: a.name as string, amount: Number(a.amount), start, end: left }; });
  if (Math.abs(rest) >= 0.5) { const start = left; left -= rest; steps.push({ a: null as any, name: `${all.length - big.length} smaller costs`, amount: rest, start, end: left }); }
  const points = [0, income, profit, ...steps.map((s) => s.end)];
  const lo = Math.min(...points), span = Math.max(...points) - lo || 1;
  const bar = (x: number, y: number, c: string) => (
    <div className="relative h-3 w-full overflow-hidden rounded bg-muted">
      <div className="absolute h-3 rounded" style={{ left: `${((Math.min(x, y) - lo) / span) * 100}%`, width: `${Math.max(0.6, (Math.abs(y - x) / span) * 100)}%`, background: c }} />
    </div>
  );
  const line = "grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,12rem)_minmax(3rem,1fr)_11rem] max-sm:[&>*:nth-child(2)]:order-last max-sm:[&>*:nth-child(2)]:col-span-2 items-center gap-2 py-1 text-sm";
  const topEarned = earned.slice(0, 8), max = Math.max(...topEarned.map((a) => Number(a.amount)), 1);
  const more = earned.slice(8).reduce((n, a) => n + Number(a.amount), 0);
  return (
    <div className="grid gap-5 border-t pt-4">
      <div className="min-w-0">
        <h4 className="text-sm font-semibold">Where the income came from</h4>
        <p className="mb-1 text-xs text-muted-foreground">Click a name for its ledger.</p>
        {earned.length === 0 && <p className="text-sm text-muted-foreground">No income in these dates.</p>}
        {topEarned.map((a) => (
          <div key={a.account_id} className={line}>
            <DrillLink to={{ type: "account", id: a.account_id, label: a.code }} className="truncate">{a.name}</DrillLink>
            <div className="h-3 overflow-hidden rounded bg-muted"><div className="h-3 rounded" style={{ width: `${Math.max(0.6, (Number(a.amount) / max) * 100)}%`, background: "var(--ct-rev)" }} /></div>
            <span className="text-right tabular-nums">{naira(a.amount)} <span className="text-xs text-muted-foreground">{pct(a.amount, income)}</span></span>
          </div>
        ))}
        {more > 0 && <p className="text-xs text-muted-foreground">and {naira(more)} from {earned.length - 8} more.</p>}
      </div>
      <div className="min-w-0">
        <h4 className="text-sm font-semibold">How the income became {profit >= 0 ? "profit" : "a loss"}</h4>
        <p className="mb-1 text-xs text-muted-foreground">Each cost takes its part of what is left.</p>
        <div className={line}><span className="font-medium">Income</span>{bar(0, income, "var(--ct-rev)")}<span className="text-right font-medium tabular-nums">{naira(income)}</span></div>
        {steps.map((s, i) => (
          <div key={i} className={line}>
            {s.a ? <DrillLink to={{ type: "account", id: s.a.account_id, label: s.a.code }} className="truncate">{s.name}</DrillLink> : <span className="truncate text-muted-foreground">{s.name}</span>}
            {bar(s.start, s.end, "var(--ct-cost)")}
            <span className="text-right tabular-nums">{s.amount >= 0 ? "−" : "+"} {naira(Math.abs(s.amount))}</span>
          </div>
        ))}
        <div className={`${line} border-t`}><span className="font-semibold">{profit >= 0 ? "Profit" : "Loss"}</span>{bar(0, profit, profit >= 0 ? "var(--ps-up)" : "var(--ps-down)")}<span className="text-right font-semibold tabular-nums">{naira(profit)}</span></div>
      </div>
    </div>
  );
}

function Tip({ active, payload, monthly }: any) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <div className="mb-1 font-semibold">{r.label}</div>
      {([["Income", r.income, "var(--ct-rev)"], ["Cost of sales", r.cost_of_sales, "var(--ct-cost)"], ["Running costs", r.expenses, "var(--ct-cost)"],
         [r.profit >= 0 ? "Profit" : "Loss", r.profit, r.profit >= 0 ? "var(--ps-up)" : "var(--ps-down)"]] as [string, number, string][]).map(([k, v, c]) => (
        <div key={k} className="flex items-center justify-between gap-4"><span className="inline-flex items-center gap-1.5 text-muted-foreground"><Dot c={c} />{k}</span><span className="tabular-nums">{naira(v)}</span></div>
      ))}
      {monthly && <div className="mt-1 text-muted-foreground">Click to open its days</div>}
    </div>
  );
}

const pct = (v: unknown, total: number) => { const p = total ? (Number(v) / total) * 100 : 0; return p > 0 && p < 1 ? "under 1%" : `${p.toFixed(0)}%`; };

import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, DrillLink, ErrorNote, Loading, Section, Stat, useBooks } from "@/components/books/kit";
import { byPeriod, everyPeriod, monthPeriod, niceAxis, Period, periodLabel, PeriodPicker, short, thisMonth, yearPeriod } from "@/components/books/period";
import { Dict, fmtDate, naira } from "@/lib/books-api";

/**
 * Money movement (Control Tower, 9 Dec 2026: "a visual representation of your bank, your books movement").
 * How money moved through every bank and cash account, straight from the ledger:
 *   - the total balance over the period, and money in vs money out each day / month
 *   - where the money came from -> the bank & cash accounts -> where it went (each named by what it is)
 *   - each account's opening, in, out and closing, opening its ledger lines
 * Money moved between the hospital's own accounts is neither in nor out; it is shown apart.
 *
 * Colour has one job here - direction: money in is blue, money out is red (a validated diverging pair, light and
 * dark), the bank itself neutral grey. Every figure also carries its name and amount, so nothing is read from colour
 * alone, and each chart has a table view.
 */

const COLORS = `
.mm-root { --mm-in: #257de0; --mm-out: #ec4647; --mm-mid: #d4d4d4; --mm-line: #1b64be; }
.dark .mm-root { --mm-in: #338ced; --mm-out: #eb6263; --mm-mid: #4a4a4a; --mm-line: #519ced; }
`;

export function MoneyMovement() {
  const [range, setRange] = useState<Period>(thisMonth());
  const [asTable, setAsTable] = useState(false);
  const [account, setAccount] = useState("");
  const { data: m, isLoading, error } = useBooks<Dict>(["money-movement", range.from, range.to], "/dashboard/money-movement", { from: range.from, to: range.to });
  // every day (or month) of the period, quiet ones included, so the spacing of the charts is real time
  const periods = useMemo(() => {
    if (!m) return [];
    const have = byPeriod(m.periods ?? []);
    let balance = Number(m.opening);
    return everyPeriod(range.from, range.to, m.grain).map((p) => {
      const r: Dict = have.get(p) ?? {};
      if (have.has(p)) balance = Number(r.balance);
      return { period: p, label: periodLabel(p, m.grain), money_in: Number(r.money_in ?? 0), money_out: -Number(r.money_out ?? 0),
               out_abs: Number(r.money_out ?? 0), transfers: Number(r.transfers ?? 0), balance };
    });
  }, [m, range.from, range.to]);
  const accounts: Dict[] = m?.accounts ?? [];
  const one = accounts.find((a) => a.account_id === account);
  // the balance line starts from the opening balance, so a quiet period still shows where the money stood
  const balanceLine = useMemo(() => {
    if (!m) return [];
    const start = { label: "Start", balance: Number(one ? one.opening : m.opening), change: 0 };
    if (!one) return [start, ...periods.map((p) => ({ label: p.label, balance: p.balance, change: p.money_in + p.money_out }))];
    const steps = byPeriod(one.steps ?? []);
    let b = start.balance;
    return [start, ...periods.map((p) => { const change = Number(steps.get(p.period)?.net ?? 0); b += change; return { label: p.label, balance: b, change }; })];
  }, [m, one, periods]);
  const axis = niceAxis(balanceLine.length ? balanceLine.map((r) => r.balance) : [0], true);
  const flow = niceAxis(periods.flatMap((r) => [r.money_in, r.money_out]).concat(0));
  const first = balanceLine[0]?.balance ?? 0, end = balanceLine[balanceLine.length - 1]?.balance ?? 0;
  const empty = m && (m.periods ?? []).length === 0;
  const lastYear = m?.last_activity ? Number(String(m.last_activity).slice(0, 4)) : null;
  const overdrawn = accounts.filter((a) => Number(a.closing) < -0.5);

  return (
    <Section title="Money movement - bank & cash" className="mm-root">
      <style>{COLORS}</style>
      <PeriodPicker value={range} onChange={setRange} years={m?.years}>
        <Button size="sm" variant="ghost" className="h-8" onClick={() => setAsTable((v) => !v)}>{asTable ? "Show charts" : "Show as table"}</Button>
      </PeriodPicker>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {m && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat label={`Cash & bank on ${fmtDate(String(m.from))}`} value={naira(m.opening)} sub="opening balance" />
            <Stat label="Money in" value={<span className="inline-flex items-center gap-1.5"><Swatch v="in" />{naira(m.money_in)}</span>} sub="received into bank & cash" />
            <Stat label="Money out" value={<span className="inline-flex items-center gap-1.5"><Swatch v="out" />{naira(m.money_out)}</span>} sub="paid out of bank & cash" />
            <Stat label={`Cash & bank on ${fmtDate(String(m.to))}`} value={naira(m.closing)}
                  sub={`${Number(m.closing) >= Number(m.opening) ? "up" : "down"} ${naira(Math.abs(Number(m.closing) - Number(m.opening)))}`}
                  tone={Number(m.closing) >= Number(m.opening) ? "good" : "bad"} />
            <Stat label="Moved between own accounts" value={naira(m.transfers)} sub="bank to bank: neither in nor out" />
          </div>

          {overdrawn.length > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
              <strong>Check {overdrawn.length === 1 ? "this account" : "these accounts"}:</strong> the books show less than nothing in{" "}
              {overdrawn.map((a, i) => <span key={a.account_id}>{i ? ", " : ""}<DrillLink to={{ type: "account", id: a.account_id, label: a.code }}>{a.name}</DrillLink> {naira(a.closing)}</span>)}.
              {" "}Unless the bank allows an overdraft, an entry went the wrong way round or money received was not recorded. Click the name to see its entries.
            </div>
          )}

          {empty ? (
            <div className="rounded-md border border-dashed p-5 text-center text-sm text-muted-foreground">
              No money moved through the bank or cash accounts in this period.
              {m.last_activity && <> The last movement in the books is on <strong>{fmtDate(String(m.last_activity))}</strong>
                {lastYear && <> - <button type="button" className="text-primary hover:underline"
                  onClick={() => setRange(yearPeriod(lastYear))}>show {lastYear}</button></>}.
                {" "}This year's movements appear once the books are live (Setup › Settings › Go live now).</>}
            </div>
          ) : asTable ? (
            <PeriodTable m={m} periods={periods} />
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold">Cash & bank balance</h4>
                    <select aria-label="Balance of which account" value={one ? account : ""} onChange={(e) => setAccount(e.target.value)} className="h-8 max-w-[16rem] rounded-md border bg-background px-2 text-sm">
                      <option value="">All bank & cash together</option>
                      {accounts.map((a) => <option key={a.account_id} value={a.account_id}>{a.name}</option>)}
                    </select>
                  </div>
                  <p className="mb-2 text-xs text-muted-foreground">
                    {Math.abs(end - first) < 0.005 ? <>Unchanged at {naira(end)}.</> : <>{end > first ? "Up" : "Down"} <strong className="text-foreground">{naira(Math.abs(end - first))}</strong>, from {naira(first)} to <strong className="text-foreground">{naira(end)}</strong>.</>}
                    {!axis.fromZero && <> The scale starts at {short(axis.ticks[0], axis.step)}, not zero, so the movement can be seen.</>}
                  </p>
                  <div className="h-56">
                    <ResponsiveContainer>
                      <LineChart data={balanceLine} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                        <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                        <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} minTickGap={16} stroke="hsl(var(--muted-foreground))" />
                        <YAxis fontSize={11} tickLine={false} axisLine={false} width={64} ticks={axis.ticks} domain={[axis.ticks[0], axis.ticks[axis.ticks.length - 1]]}
                               tickFormatter={(v) => short(v, axis.step)} stroke="hsl(var(--muted-foreground))" />
                        {axis.ticks[0] < 0 && <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" />}
                        <Tooltip cursor={{ stroke: "hsl(var(--muted-foreground))", strokeDasharray: "3 3" }} content={<BalanceTip name={one?.name} />} />
                        <Line type={m.grain === "day" ? "stepAfter" : "linear"} dataKey="balance" stroke="var(--mm-line)" strokeWidth={2} dot={false} isAnimationActive={false}
                              activeDot={{ r: 5, stroke: "hsl(var(--background))", strokeWidth: 2 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
                <div>
                  <h4 className="mb-1 text-sm font-semibold">Money in and out</h4>
                  <p className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1"><Swatch v="in" />Money in (above the line)</span>
                    <span className="inline-flex items-center gap-1"><Swatch v="out" />Money out (below)</span>
                    {m.grain === "month" && <span>Click a month to open it.</span>}
                  </p>
                  <div className="h-56">
                    <ResponsiveContainer>
                      <BarChart data={periods} stackOffset="sign" barCategoryGap="18%" margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                                onClick={(e: any) => {
                                  const r = e?.activePayload?.[0]?.payload;
                                  if (!r || m.grain !== "month") return;
                                  setRange(monthPeriod(r.period, range));
                                }}>
                        <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                        <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} minTickGap={12} stroke="hsl(var(--muted-foreground))" />
                        <YAxis fontSize={11} tickLine={false} axisLine={false} width={64} ticks={flow.ticks} domain={[flow.ticks[0], flow.ticks[flow.ticks.length - 1]]} tickFormatter={(v) => short(v, flow.step)} stroke="hsl(var(--muted-foreground))" />
                        <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" />
                        <Tooltip cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} content={<InOutTip />} />
                        <Bar dataKey="money_in" stackId="a" fill="var(--mm-in)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} style={{ cursor: m.grain === "month" ? "pointer" : undefined }} />
                        <Bar dataKey="money_out" stackId="a" fill="var(--mm-out)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} style={{ cursor: m.grain === "month" ? "pointer" : undefined }} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>

              <MoneyStory m={m} />
            </>
          )}

          <div>
            <h4 className="mb-1 text-sm font-semibold">Each bank and cash account</h4>
            <Table>
              <TableHeader><TableRow>
                <TableHead>Account</TableHead><TableHead className="text-right">Opening</TableHead><TableHead className="text-right">Money in</TableHead>
                <TableHead className="text-right">Money out</TableHead><TableHead className="text-right">Own accounts, moved in / out</TableHead><TableHead className="text-right">Closing</TableHead><TableHead className="w-40">Share of cash & bank</TableHead>
              </TableRow></TableHeader>
              <TableBody>{(m.accounts ?? []).map((a: Dict) => {
                const total = Math.max(1, (m.accounts as Dict[]).reduce((n, x) => n + Math.max(0, Number(x.closing)), 0));
                const pct = Math.max(0, Number(a.closing)) / total * 100;
                return (
                  <TableRow key={a.account_id}>
                    <TableCell><DrillLink to={{ type: "account", id: a.account_id, label: a.code }}>{a.name}</DrillLink><span className="ml-1 font-mono text-xs text-muted-foreground">{a.code}</span></TableCell>
                    <TableCell className="text-right"><Amount value={a.opening} /></TableCell>
                    <TableCell className="text-right"><Amount value={a.outside_in} blankZero /></TableCell>
                    <TableCell className="text-right"><Amount value={a.outside_out} blankZero /></TableCell>
                    <TableCell className="text-right"><Amount value={Number(a.moved_in) - Number(a.moved_out)} blankZero /></TableCell>
                    <TableCell className="text-right font-medium"><Amount value={a.closing} /></TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <div className="h-2 flex-1 rounded-full bg-muted"><div className="h-2 rounded-full" style={{ width: `${pct}%`, background: "var(--mm-line)" }} /></div>
                        <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">{pct.toFixed(0)}%</span>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}</TableBody>
            </Table>
          </div>
        </div>
      )}
    </Section>
  );
}

function Swatch({ v }: { v: "in" | "out" }) {
  return <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: v === "in" ? "var(--mm-in)" : "var(--mm-out)" }} />;
}

function TipBox({ title, rows }: { title: string; rows: [React.ReactNode, string][] }) {
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <div className="mb-1 font-semibold">{title}</div>
      {rows.map(([k, v], i) => <div key={i} className="flex items-center justify-between gap-4"><span className="inline-flex items-center gap-1.5 text-muted-foreground">{k}</span><span className="tabular-nums">{v}</span></div>)}
    </div>
  );
}

function BalanceTip({ active, payload, name }: any) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  return <TipBox title={r.label === "Start" ? "Opening balance" : r.label} rows={[
    [name ?? "Cash & bank", naira(r.balance)], ...(r.label !== "Start" ? [["Change", naira(r.change, { sign: true })]] as [React.ReactNode, string][] : []),
  ]} />;
}

function InOutTip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  return <TipBox title={r.label} rows={[
    [<><Swatch v="in" />Money in</>, naira(r.money_in)], [<><Swatch v="out" />Money out</>, naira(r.out_abs)],
    ["Net", naira(r.money_in - r.out_abs, { sign: true })], ["Balance at the end", naira(r.balance)],
    ...(Number(r.transfers) ? [["Between own accounts", naira(r.transfers)]] as [React.ReactNode, string][] : []),
  ]} />;
}

function PeriodTable({ m, periods }: { m: Dict; periods: Dict[] }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Table className="lg:col-span-1">
        <TableHeader><TableRow><TableHead>{m.grain === "month" ? "Month" : "Day"}</TableHead><TableHead className="text-right">In</TableHead><TableHead className="text-right">Out</TableHead><TableHead className="text-right">Balance</TableHead></TableRow></TableHeader>
        <TableBody>{periods.filter((r) => r.money_in || r.out_abs || r.transfers).map((r) => (
          <TableRow key={String(r.period)}><TableCell>{r.label}</TableCell><TableCell className="text-right">{naira(r.money_in)}</TableCell>
            <TableCell className="text-right">{naira(r.out_abs)}</TableCell><TableCell className="text-right">{naira(r.balance)}</TableCell></TableRow>
        ))}</TableBody>
      </Table>
      {[["Came from", m.sources, Number(m.money_in)], ["Went to", m.uses, Number(m.money_out)]].map(([t, rows, total]: any) => (
        <Table key={t}>
          <TableHeader><TableRow><TableHead>{t}</TableHead><TableHead className="text-right">Amount</TableHead><TableHead className="text-right">Share</TableHead></TableRow></TableHeader>
          <TableBody>{(rows as Dict[]).map((r) => (
            <TableRow key={r.name}><TableCell>{r.name}{r.parts && <div className="text-xs text-muted-foreground">{r.parts.slice(0, 6).map((x: Dict) => x.name).join(", ")}{r.parts.length > 6 ? "…" : ""}</div>}</TableCell>
              <TableCell className="text-right">{naira(r.amount)}</TableCell><TableCell className="text-right">{total ? `${(Number(r.amount) / total * 100).toFixed(0)}%` : "-"}</TableCell></TableRow>
          ))}</TableBody>
        </Table>
      ))}
    </div>
  );
}

// What each kind of money means, in plain words (shown under its name)
const HINT: Record<string, string> = {
  "Patients & HMOs paying their bills": "receipts against bills already raised (money owed to the hospital coming in)",
  "Paid at the counter": "cash, POS and transfers taken at billing when the service was given",
  "Direct costs": "drugs, lab kits, reagents and supplies paid for",
  "Assets bought": "land, buildings, equipment and furniture",
  "Suppliers paid": "bills from suppliers settled",
};

/**
 * The money story (Control Tower, 9 Dec 2026: "fix that chart - I don't understand what it means"). Three steps, read
 * left to right: (1) where money came in from, (2) which bank and cash accounts it landed in and what they hold now,
 * (3) what it was paid out for. Every row is a named bar with its amount, share and number of transactions, on one
 * scale for both sides; a sentence above says it in words. Blue = in, red = out (validated pair); text in text colours.
 */
function MoneyStory({ m }: { m: Dict }) {
  const moneyIn = Number(m.money_in), moneyOut = Number(m.money_out);
  const scale = Math.max(moneyIn, moneyOut, 1);
  const sources: Dict[] = m.sources ?? [], uses: Dict[] = m.uses ?? [];
  const moved: Dict[] = (m.accounts ?? []).filter((a: Dict) => Number(a.money_in) || Number(a.money_out))
    .sort((x: Dict, y: Dict) => Number(y.money_in) + Number(y.money_out) - Number(x.money_in) - Number(x.money_out));
  const nIn = sources.reduce((n, r) => n + Number(r.transactions ?? 0), 0);
  const nOut = uses.reduce((n, r) => n + Number(r.transactions ?? 0), 0);
  const net = moneyIn - moneyOut;
  const top = sources[0], topUse = uses[0], topBank = [...moved].sort((x, y) => Number(y.outside_in) - Number(x.outside_in))[0];
  const gave = moved.filter((a) => Number(a.moved_out) > 0), got = moved.filter((a) => Number(a.moved_in) > 0);
  const period = `${fmtDate(String(m.from))} to ${fmtDate(String(m.to))}`;
  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-base font-semibold">Where the money came from, and where it went</h4>
        <div className="mt-2 rounded-lg border-l-4 border-l-[color:var(--mm-line)] bg-muted/40 px-4 py-3 text-sm leading-relaxed">
          From {period}, <strong>{naira(moneyIn)}</strong> came into the hospital's bank and cash accounts{nIn ? ` (${nIn} ${nIn === 1 ? "transaction" : "transactions"})` : ""}
          {moneyOut ? <> and <strong>{naira(moneyOut)}</strong> was paid out{nOut ? ` (${nOut})` : ""}</> : <> and <strong>nothing was paid out</strong></>}.
          {" "}Cash and bank {net >= 0 ? "rose" : "fell"} by <strong>{naira(Math.abs(net))}</strong>, from {naira(m.opening)} to {naira(m.closing)}.
          {top && <> {Number(top.amount) >= moneyIn - 0.5 ? "All of it" : `The most (${pct(top.amount, moneyIn)})`} came from <strong>{lower(top.name)}</strong>.</>}
          {topBank && Number(topBank.outside_in) > 0 && <> {Number(topBank.outside_in) >= moneyIn - 0.5 ? "It all" : `The largest part, ${naira(topBank.outside_in)},`} landed in <strong>{topBank.name}</strong>.</>}
          {topUse && <> The biggest payment out was <strong>{lower(topUse.name)}</strong> ({naira(topUse.amount)}).</>}
          {Number(m.transfers) > 0 && <> Apart from that, <strong>{naira(m.transfers)}</strong> was moved between the hospital's own accounts{gave.length === 1 && got.length === 1 ? <>, from <strong>{gave[0].name}</strong> to <strong>{got[0].name}</strong></> : null}: the same money in another place, neither earned nor spent.</>}
        </div>
      </div>

      <div className="grid items-stretch gap-3 lg:grid-cols-[1fr_auto_1fr_auto_1fr]">
        <Step n={1} title="Came in from" total={moneyIn} tone="in">
          {sources.length === 0 ? <Quiet>No money came in during these dates.</Quiet>
            : sources.map((r) => <FlowRow key={r.name} r={r} total={moneyIn} scale={scale} tone="in" />)}
        </Step>
        <Arrow />
        <Step n={2} title="Landed in / paid from (bank & cash)" tone="mid"
              sub={<>{naira(m.opening)} at the start <span className="text-[color:var(--mm-in)]">+ {short(moneyIn)} in</span> <span className="text-[color:var(--mm-out)]">− {short(moneyOut)} out</span> = <strong className="text-foreground">{naira(m.closing)}</strong> now</>}>
          {moved.length === 0 ? <Quiet>No bank or cash account moved.</Quiet> : moved.slice(0, 8).map((a) => (
            <div key={a.account_id} className="space-y-1 rounded-md px-1 py-1.5">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <DrillLink to={{ type: "account", id: a.account_id, label: a.code }} className="truncate font-medium">{a.name}</DrillLink>
                <span className={`shrink-0 text-xs ${Number(a.closing) < -0.5 ? "font-medium text-red-700 dark:text-red-300" : "text-muted-foreground"}`}>{Number(a.closing) < -0.5 ? "below zero " : "holds "}{naira(a.closing)}</span>
              </div>
              {Number(a.outside_in) > 0 && <Bar2 value={Number(a.outside_in)} scale={scale} tone="in" label={`+ ${naira(a.outside_in)} in`} />}
              {Number(a.outside_out) > 0 && <Bar2 value={Number(a.outside_out)} scale={scale} tone="out" label={`− ${naira(a.outside_out)} out`} />}
              {Number(a.moved_in) > 0 && <p className="text-xs text-muted-foreground">⇄ {naira(a.moved_in)} moved in from own accounts</p>}
              {Number(a.moved_out) > 0 && <p className="text-xs text-muted-foreground">⇄ {naira(a.moved_out)} moved out to own accounts</p>}
            </div>
          ))}
          {moved.length > 8 && <p className="px-1 text-xs text-muted-foreground">and {moved.length - 8} more accounts (see the table below)</p>}
        </Step>
        <Arrow />
        <Step n={3} title="Went out to" total={moneyOut} tone="out">
          {uses.length === 0
            ? <Quiet>Nothing was paid out of bank or cash in these dates. Supplier payments, salaries and expenses appear here as soon as they are recorded in Roy Books (Purchases › Payments, or a journal).</Quiet>
            : uses.map((r) => <FlowRow key={r.name} r={r} total={moneyOut} scale={scale} tone="out" />)}
        </Step>
      </div>
      <p className="text-xs text-muted-foreground">
        Bars share one scale, so a long bar is a lot of money on either side. Click a line to see the ledger accounts behind it.
        Money moved between the hospital's own accounts ({naira(m.transfers)}) is neither in nor out: it is marked ⇄ and has no bar.
      </p>
    </div>
  );
}

function Step({ n, title, total, tone, sub, children }: { n: number; title: string; total?: number; tone: "in" | "out" | "mid"; sub?: React.ReactNode; children: React.ReactNode }) {
  const c = tone === "in" ? "var(--mm-in)" : tone === "out" ? "var(--mm-out)" : "var(--mm-line)";
  return (
    <div className="flex min-w-0 flex-col rounded-xl border bg-background shadow-sm" style={{ borderTop: `4px solid ${c}` }}>
      <div className="border-b px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-sm font-semibold"><span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-muted text-xs">{n}</span>{title}</p>
          {total !== undefined && <p className="text-base font-bold tabular-nums">{naira(total)}</p>}
        </div>
        {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
      </div>
      <div className="flex-1 space-y-1 p-2">{children}</div>
    </div>
  );
}

function FlowRow({ r, total, scale, tone }: { r: Dict; total: number; scale: number; tone: "in" | "out" }) {
  const [open, setOpen] = useState(false);
  const accounts: Dict[] = r.accounts ?? [];
  const hint = HINT[r.name] ?? (accounts.length === 1 && accounts[0].name !== r.name ? `through ${accounts[0].name}` : undefined);
  return (
    <div className="rounded-md hover:bg-muted/50">
      <button type="button" className="w-full space-y-1 px-1 py-1.5 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span className="min-w-0 font-medium">{open ? "▾" : "▸"} {r.name}</span>
          <span className="shrink-0 tabular-nums"><strong>{naira(r.amount)}</strong> <span className="text-xs text-muted-foreground">{pct(r.amount, total)}</span></span>
        </div>
        <Bar2 value={Number(r.amount)} scale={scale} tone={tone} />
        <p className="text-xs text-muted-foreground">{r.transactions ? `${r.transactions} ${r.transactions === 1 ? "transaction" : "transactions"}` : ""}{hint ? `${r.transactions ? " · " : ""}${hint}` : ""}</p>
      </button>
      {open && accounts.length > 0 && (
        <div className="mx-1 mb-2 rounded border bg-background px-2 py-1.5 text-xs">
          <p className="mb-1 font-semibold text-muted-foreground">Ledger accounts behind it</p>
          {accounts.map((a) => <div key={a.name} className="flex justify-between gap-2 py-0.5"><span className="truncate">{a.name}</span><span className="tabular-nums">{naira(a.amount)}</span></div>)}
        </div>
      )}
    </div>
  );
}

function Bar2({ value, scale, tone, label }: { value: number; scale: number; tone: "in" | "out"; label?: string }) {
  const w = Math.min(100, Math.max(1.5, (value / scale) * 100));
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="h-2.5 min-w-8 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-2.5 rounded-full" style={{ width: `${w}%`, background: tone === "in" ? "var(--mm-in)" : "var(--mm-out)" }} /></div>
      {label && <span className="shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">{label}</span>}
    </div>
  );
}

const Arrow = () => <div className="hidden items-center justify-center text-2xl text-muted-foreground lg:flex" aria-hidden>→</div>;
const lower = (s: string) => s.toLowerCase().replace(/\bhmos?\b/g, (x) => (x === "hmo" ? "HMO" : "HMOs"));
const Quiet = ({ children }: { children: React.ReactNode }) => <p className="px-2 py-4 text-sm text-muted-foreground">{children}</p>;

const pct = (v: unknown, total: number) => `${total ? ((Number(v) / total) * 100).toFixed(0) : 0}%`;

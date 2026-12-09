import { useMemo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, DateRange, DrillLink, ErrorNote, Loading, Section, Stat, useBooks } from "@/components/books/kit";
import { Dict, fmtDate, naira, today } from "@/lib/books-api";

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

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const short = (v: number) => {
  const a = Math.abs(v), s = v < 0 ? "-" : "";
  if (a >= 1e9) return `${s}₦${(a / 1e9).toFixed(1)}bn`;
  if (a >= 1e6) return `${s}₦${(a / 1e6).toFixed(1)}m`;
  if (a >= 1e3) return `${s}₦${(a / 1e3).toFixed(0)}k`;
  return `${s}₦${a.toFixed(0)}`;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const label = (p: string, grain: string) => {
  const d = new Date(p.slice(0, 10) + "T00:00:00");
  return grain === "month" ? `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}` : `${d.getDate()} ${MONTHS[d.getMonth()]}`;
};

function presets(): { key: string; label: string; from: string; to: string }[] {
  const t = new Date();
  return [
    { key: "month", label: "This month", from: ymd(new Date(t.getFullYear(), t.getMonth(), 1)), to: today() },
    { key: "3m", label: "Last 3 months", from: ymd(new Date(t.getFullYear(), t.getMonth() - 2, 1)), to: today() },
    { key: "year", label: "This year", from: `${t.getFullYear()}-01-01`, to: today() },
    { key: "12m", label: "Last 12 months", from: ymd(new Date(t.getFullYear(), t.getMonth() - 11, 1)), to: today() },
  ];
}

export function MoneyMovement() {
  const p = presets();
  const [range, setRange] = useState({ from: p[0].from, to: p[0].to, key: "month" });
  const [asTable, setAsTable] = useState(false);
  const { data: m, isLoading, error } = useBooks<Dict>(["money-movement", range.from, range.to], "/dashboard/money-movement", { from: range.from, to: range.to });
  const periods = useMemo(() => (m?.periods ?? []).map((r: Dict) => ({
    ...r, label: label(String(r.period), m!.grain), money_in: Number(r.money_in), money_out: -Number(r.money_out),
    out_abs: Number(r.money_out), balance: Number(r.balance),
  })), [m]);
  // the balance line starts from the opening balance, so a quiet period still shows where the money stood
  const balanceLine = useMemo(() => (m ? [{ label: "Start", balance: Number(m.opening), money_in: 0, out_abs: 0 }, ...periods] : []), [m, periods]);
  const empty = m && periods.length === 0;
  const lastYear = m?.last_activity ? String(m.last_activity).slice(0, 4) : null;

  return (
    <Section title="Money movement - bank & cash" className="mm-root">
      <style>{COLORS}</style>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        {p.map((x) => (
          <Button key={x.key} size="sm" variant={range.key === x.key ? "default" : "outline"} className="h-8"
                  onClick={() => setRange({ from: x.from, to: x.to, key: x.key })}>{x.label}</Button>
        ))}
        <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f ?? range.from, to: t, key: "custom" })} />
        <Button size="sm" variant="ghost" className="h-8" onClick={() => setAsTable((v) => !v)}>{asTable ? "Show charts" : "Show as table"}</Button>
      </div>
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

          {empty ? (
            <div className="rounded-md border border-dashed p-5 text-center text-sm text-muted-foreground">
              No money moved through the bank or cash accounts in this period.
              {m.last_activity && <> The last movement in the books is on <strong>{fmtDate(String(m.last_activity))}</strong>
                {lastYear && <> - <button type="button" className="text-primary hover:underline"
                  onClick={() => setRange({ from: `${lastYear}-01-01`, to: String(m.last_activity).slice(0, 10), key: "custom" })}>show {lastYear}</button></>}.
                {" "}This year's movements appear once the books are live (Setup › Settings › Go live now).</>}
            </div>
          ) : asTable ? (
            <PeriodTable m={m} periods={periods} />
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  <h4 className="mb-1 text-sm font-semibold">Cash & bank balance</h4>
                  <p className="mb-2 text-xs text-muted-foreground">All bank and cash accounts together, at the end of each {m.grain}.</p>
                  <div className="h-56">
                    <ResponsiveContainer>
                      <AreaChart data={balanceLine} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <defs>
                          <linearGradient id="mm-bal" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="var(--mm-line)" stopOpacity={0.18} />
                            <stop offset="100%" stopColor="var(--mm-line)" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                        <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} minTickGap={16} stroke="hsl(var(--muted-foreground))" />
                        <YAxis fontSize={11} tickLine={false} axisLine={false} width={56} tickFormatter={short} stroke="hsl(var(--muted-foreground))" />
                        <Tooltip cursor={{ stroke: "hsl(var(--muted-foreground))", strokeDasharray: "3 3" }} content={<BalanceTip />} />
                        <Area type="monotone" dataKey="balance" stroke="var(--mm-line)" strokeWidth={2} fill="url(#mm-bal)"
                              activeDot={{ r: 5, stroke: "hsl(var(--background))", strokeWidth: 2 }} dot={false} />
                      </AreaChart>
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
                                  const d = new Date(String(r.period).slice(0, 10) + "T00:00:00");
                                  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
                                  setRange({ from: ymd(d), to: ymd(end > new Date() ? new Date() : end), key: "custom" });
                                }}>
                        <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                        <XAxis dataKey="label" fontSize={11} tickLine={false} axisLine={false} minTickGap={12} stroke="hsl(var(--muted-foreground))" />
                        <YAxis fontSize={11} tickLine={false} axisLine={false} width={56} tickFormatter={short} stroke="hsl(var(--muted-foreground))" />
                        <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" />
                        <Tooltip cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} content={<InOutTip />} />
                        <Bar dataKey="money_in" stackId="a" fill="var(--mm-in)" radius={[4, 4, 0, 0]} style={{ cursor: m.grain === "month" ? "pointer" : undefined }} />
                        <Bar dataKey="money_out" stackId="a" fill="var(--mm-out)" radius={[0, 0, 4, 4]} style={{ cursor: m.grain === "month" ? "pointer" : undefined }} />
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
                <TableHead className="text-right">Money out</TableHead><TableHead className="text-right">Closing</TableHead><TableHead className="w-40">Share of cash & bank</TableHead>
              </TableRow></TableHeader>
              <TableBody>{(m.accounts ?? []).map((a: Dict) => {
                const total = Math.max(1, (m.accounts as Dict[]).reduce((n, x) => n + Math.max(0, Number(x.closing)), 0));
                const pct = Math.max(0, Number(a.closing)) / total * 100;
                return (
                  <TableRow key={a.account_id}>
                    <TableCell><DrillLink to={{ type: "account", id: a.account_id, label: a.code }}>{a.name}</DrillLink><span className="ml-1 font-mono text-xs text-muted-foreground">{a.code}</span></TableCell>
                    <TableCell className="text-right"><Amount value={a.opening} /></TableCell>
                    <TableCell className="text-right"><Amount value={a.money_in} blankZero /></TableCell>
                    <TableCell className="text-right"><Amount value={a.money_out} blankZero /></TableCell>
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

function BalanceTip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  return <TipBox title={r.label === "Start" ? "Opening balance" : r.label} rows={[
    ["Cash & bank", naira(r.balance)],
    ...(r.label !== "Start" ? [[<><Swatch v="in" />In</>, naira(r.money_in)], [<><Swatch v="out" />Out</>, naira(r.out_abs)]] as [React.ReactNode, string][] : []),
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
        <TableBody>{periods.map((r) => (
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
  const top = sources[0], topUse = uses[0], topBank = [...moved].sort((x, y) => Number(y.money_in) - Number(x.money_in))[0];
  const period = `${fmtDate(String(m.from))} to ${fmtDate(String(m.to))}`;
  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-base font-semibold">Where the money came from, and where it went</h4>
        <div className="mt-2 rounded-lg border-l-4 border-l-[color:var(--mm-line)] bg-muted/40 px-4 py-3 text-sm leading-relaxed">
          From {period}, <strong>{naira(moneyIn)}</strong> came into the hospital's bank and cash accounts{nIn ? ` (${nIn} ${nIn === 1 ? "transaction" : "transactions"})` : ""}
          {moneyOut ? <> and <strong>{naira(moneyOut)}</strong> was paid out{nOut ? ` (${nOut})` : ""}</> : <> and <strong>nothing was paid out</strong></>}.
          {" "}Cash and bank {net >= 0 ? "rose" : "fell"} by <strong>{naira(Math.abs(net))}</strong>, from {naira(m.opening)} to {naira(m.closing)}.
          {top && <> {Number(top.amount) >= moneyIn - 0.5 ? "All of it" : `The most (${pct(top.amount, moneyIn)})`} came from <strong>{top.name.toLowerCase()}</strong>.</>}
          {topBank && Number(topBank.money_in) > 0 && <> {naira(topBank.money_in)} of it landed in <strong>{topBank.name}</strong>.</>}
          {topUse && <> The biggest payment out was <strong>{topUse.name.toLowerCase()}</strong> ({naira(topUse.amount)}).</>}
        </div>
      </div>

      <div className="grid items-stretch gap-3 lg:grid-cols-[1fr_auto_1fr_auto_1fr]">
        <Step n={1} title="Came in from" total={moneyIn} tone="in">
          {sources.length === 0 ? <Quiet>No money came in during these dates.</Quiet>
            : sources.map((r) => <FlowRow key={r.name} r={r} total={moneyIn} scale={scale} tone="in" />)}
        </Step>
        <Arrow />
        <Step n={2} title="Landed in (bank & cash)" tone="mid"
              sub={<>{naira(m.opening)} at the start <span className="text-[color:var(--mm-in)]">+ {short(moneyIn)} in</span> <span className="text-[color:var(--mm-out)]">− {short(moneyOut)} out</span> = <strong className="text-foreground">{naira(m.closing)}</strong> now</>}>
          {moved.length === 0 ? <Quiet>No bank or cash account moved.</Quiet> : moved.slice(0, 8).map((a) => (
            <div key={a.account_id} className="space-y-1 rounded-md px-1 py-1.5">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <DrillLink to={{ type: "account", id: a.account_id, label: a.code }} className="truncate font-medium">{a.name}</DrillLink>
                <span className="shrink-0 text-xs text-muted-foreground">now {naira(a.closing)}</span>
              </div>
              {Number(a.money_in) > 0 && <Bar2 value={Number(a.money_in)} scale={scale} tone="in" label={`+ ${naira(a.money_in)} in`} />}
              {Number(a.money_out) > 0 && <Bar2 value={Number(a.money_out)} scale={scale} tone="out" label={`− ${naira(a.money_out)} out`} />}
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
        Money moved between the hospital's own accounts ({naira(m.transfers)}) is neither in nor out and is left out.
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
          <span className="min-w-0 truncate font-medium">{open ? "▾" : "▸"} {r.name}</span>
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
  const w = Math.max(1.5, (value / scale) * 100);
  return (
    <div className="flex items-center gap-2">
      <div className="h-2.5 flex-1 rounded-full bg-muted"><div className="h-2.5 rounded-full" style={{ width: `${w}%`, background: tone === "in" ? "var(--mm-in)" : "var(--mm-out)" }} /></div>
      {label && <span className="w-32 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{label}</span>}
    </div>
  );
}

const Arrow = () => <div className="hidden items-center justify-center text-2xl text-muted-foreground lg:flex" aria-hidden>→</div>;
const Quiet = ({ children }: { children: React.ReactNode }) => <p className="px-2 py-4 text-sm text-muted-foreground">{children}</p>;

const pct = (v: unknown, total: number) => `${total ? ((Number(v) / total) * 100).toFixed(0) : 0}%`;

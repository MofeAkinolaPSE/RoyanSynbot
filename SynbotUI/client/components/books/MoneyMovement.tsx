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

              <div>
                <h4 className="mb-1 text-sm font-semibold">Where the money came from, and where it went</h4>
                <p className="mb-2 text-xs text-muted-foreground">
                  Left: what paid money into the bank and cash accounts. Right: what the money was paid out for. Each band's thickness is its amount; hover a band for its share.
                </p>
                <Flow sources={m.sources} uses={m.uses} moneyIn={Number(m.money_in)} moneyOut={Number(m.money_out)} />
              </div>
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

/**
 * Sources -> bank & cash -> uses, drawn as bands whose thickness is the amount (one scale for both sides, so a
 * month that spent more than it took in looks it). Labels sit beside their bar in the text colours; the band colour
 * says only direction. Small items keep a minimum slot for their label; their bar stays to scale.
 */
function Flow({ sources, uses, moneyIn, moneyOut }: { sources: Dict[]; uses: Dict[]; moneyIn: number; moneyOut: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const W = 1000, LX = 262, CX = 470, CW = 60, RX = 728, NW = 12, SLOT = 38, GAP = 6, TOP = 34;
  const k = 260 / Math.max(moneyIn, moneyOut, 1);
  const lay = (rows: Dict[]): Dict[] => {
    let y = TOP;
    return rows.map((r): Dict => {
      const h = Math.max(2, Number(r.amount) * k);
      const slot = Math.max(h, SLOT);
      const node = { ...r, h, y: y + (slot - h) / 2, slot, top: y };
      y += slot + GAP;
      return node;
    });
  };
  const L = lay(sources), R = lay(uses);
  const centreH = Math.max(moneyIn, moneyOut) * k;
  const lastL = L[L.length - 1], lastR = R[R.length - 1];
  const height = Math.max(TOP + centreH + 20, (lastL?.top ?? 0) + (lastL?.slot ?? 0) + 10, (lastR?.top ?? 0) + (lastR?.slot ?? 0) + 10);
  const cy = TOP + Math.max(0, (Math.max(height - TOP - 10, centreH) - centreH) / 2);
  const band = (x1: number, y1: number, x2: number, y2: number, h1: number, h2: number) => {
    const mx = (x1 + x2) / 2;
    return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2} L${x2},${y2 + h2} C${mx},${y2 + h2} ${mx},${y1 + h1} ${x1},${y1 + h1} Z`;
  };
  let inY = cy, outY = cy;
  if (!sources.length && !uses.length) return <p className="text-sm text-muted-foreground">Nothing to show for this period.</p>;
  return (
    <div className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${W} ${height}`} className="min-w-[720px] w-full" role="img"
           aria-label={`Money in ${naira(moneyIn)} from ${sources.length} sources; money out ${naira(moneyOut)} to ${uses.length} uses`}>
        {L.map((n) => {
          const p = band(LX + NW, n.y, CX, inY, n.h, n.h); const key = `in:${n.name}`; inY += n.h;
          return <path key={key} d={p} fill="var(--mm-in)" opacity={hover === null ? 0.32 : hover === key ? 0.6 : 0.12}
                       onMouseEnter={() => setHover(key)} onMouseLeave={() => setHover(null)} style={{ transition: "opacity 150ms" }}>
            <title>{`${n.name}: ${naira(n.amount)} (${((Number(n.amount) / (moneyIn || 1)) * 100).toFixed(0)}% of money in)${n.parts ? `\n${n.parts.map((x: Dict) => `${x.name} ${naira(x.amount)}`).join("\n")}` : ""}`}</title>
          </path>;
        })}
        {R.map((n) => {
          const p = band(CX + CW, outY, RX, n.y, n.h, n.h); const key = `out:${n.name}`; outY += n.h;
          return <path key={key} d={p} fill="var(--mm-out)" opacity={hover === null ? 0.32 : hover === key ? 0.6 : 0.12}
                       onMouseEnter={() => setHover(key)} onMouseLeave={() => setHover(null)} style={{ transition: "opacity 150ms" }}>
            <title>{`${n.name}: ${naira(n.amount)} (${((Number(n.amount) / (moneyOut || 1)) * 100).toFixed(0)}% of money out)${n.parts ? `\n${n.parts.map((x: Dict) => `${x.name} ${naira(x.amount)}`).join("\n")}` : ""}`}</title>
          </path>;
        })}
        {L.map((n) => (
          <g key={`ln:${n.name}`} onMouseEnter={() => setHover(`in:${n.name}`)} onMouseLeave={() => setHover(null)}>
            <rect x={LX} y={n.y} width={NW} height={n.h} rx={2} fill="var(--mm-in)" />
            <text x={LX - 8} y={n.top + n.slot / 2 - 3} textAnchor="end" fontSize={12.5} className="fill-foreground">{trim(n.name)}</text>
            <text x={LX - 8} y={n.top + n.slot / 2 + 12} textAnchor="end" fontSize={11.5} className="fill-muted-foreground">{naira(n.amount)} · {pct(n.amount, moneyIn)}</text>
          </g>
        ))}
        {R.map((n) => (
          <g key={`rn:${n.name}`} onMouseEnter={() => setHover(`out:${n.name}`)} onMouseLeave={() => setHover(null)}>
            <rect x={RX} y={n.y} width={NW} height={n.h} rx={2} fill="var(--mm-out)" />
            <text x={RX + NW + 8} y={n.top + n.slot / 2 - 3} fontSize={12.5} className="fill-foreground">{trim(n.name)}</text>
            <text x={RX + NW + 8} y={n.top + n.slot / 2 + 12} fontSize={11.5} className="fill-muted-foreground">{naira(n.amount)} · {pct(n.amount, moneyOut)}</text>
          </g>
        ))}
        <rect x={CX} y={cy} width={CW} height={Math.max(centreH, 4)} rx={4} fill="var(--mm-mid)" />
        <text x={CX + CW / 2} y={TOP - 18} textAnchor="middle" fontSize={13} fontWeight={600} className="fill-foreground">Bank & cash</text>
        <text x={CX + CW / 2} y={TOP - 4} textAnchor="middle" fontSize={11} className="fill-muted-foreground">in {short(moneyIn)} · out {short(moneyOut)}</text>
        <text x={LX + NW} y={14} textAnchor="end" fontSize={11} fontWeight={600} className="fill-muted-foreground">CAME FROM</text>
        <text x={RX} y={14} fontSize={11} fontWeight={600} className="fill-muted-foreground">WENT TO</text>
      </svg>
    </div>
  );
}

const trim = (s: string) => (s.length > 34 ? s.slice(0, 33) + "…" : s);
const pct = (v: unknown, total: number) => `${total ? ((Number(v) / total) * 100).toFixed(0) : 0}%`;

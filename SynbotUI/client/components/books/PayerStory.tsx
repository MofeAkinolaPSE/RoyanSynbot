import { useMemo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, ErrorNote, Loading, useBooks } from "@/components/books/kit";
import { Dict, fmtDate, naira } from "@/lib/books-api";

/**
 * The story behind one debtor's balance (finance, 9 Dec 2026: "when I click on it, it needs to lead into that financial
 * lineage - the story behind that payer, what they collected over that period, explanation").
 * Month by month from the first bill to today: before go-live what Hope billed and Sage recorded as received, from
 * go-live what Roy Books invoiced, received and credited - one running balance across both.
 *
 * Colour has one job - which side of the account: billed is orange, collected is blue (the Control Tower's validated
 * pair, light and dark); the balance is a neutral line in its own chart (one axis per chart). A table view carries
 * every figure.
 */

const COLORS = `
.ps-root { --ps-billed: #f47230; --ps-collected: #257de0; --ps-line: #404040; }
.dark .ps-root { --ps-billed: #e76624; --ps-collected: #338ced; --ps-line: #d4d4d4; }
`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (v: number) => {
  const a = Math.abs(v), s = v < 0 ? "-" : "";
  if (a >= 1e9) return `${s}₦${(a / 1e9).toFixed(1)}bn`;
  if (a >= 1e6) return `${s}₦${(a / 1e6).toFixed(1)}m`;
  if (a >= 1e3) return `${s}₦${(a / 1e3).toFixed(0)}k`;
  return `${s}₦${a.toFixed(0)}`;
};

type Grain = "year" | "month";
type Span = "all" | "5y" | "12m";

export function PayerStory({ customerId, payerId, actions }: { customerId?: string | number | null; payerId?: number | null; actions?: React.ReactNode }) {
  const { data, isLoading, error } = useBooks<Dict>(["payer-story", customerId, payerId], "/ledgers/payer-story",
    { customer_id: customerId ?? undefined, payer_id: payerId ?? undefined }, !!(customerId || payerId));
  const [span, setSpan] = useState<Span>("all");
  const [grain, setGrain] = useState<Grain | null>(null);
  const [asTable, setAsTable] = useState(false);

  const months: Dict[] = data?.months ?? [];
  const g: Grain = grain ?? (months.length > 36 && span !== "12m" ? "year" : "month");
  const points = useMemo(() => {
    const now = new Date();
    const cutoff = span === "12m" ? new Date(now.getFullYear(), now.getMonth() - 11, 1) : span === "5y" ? new Date(now.getFullYear() - 4, 0, 1) : null;
    const rows = months.filter((m) => !cutoff || new Date(String(m.month).slice(0, 10) + "T00:00:00") >= cutoff);
    const out: Dict[] = [];
    for (const m of rows) {
      const d = new Date(String(m.month).slice(0, 10) + "T00:00:00");
      const key = g === "year" ? String(d.getFullYear()) : `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
      let p = out[out.length - 1];
      if (!p || p.key !== key) { p = { key, billed: 0, collected: 0, hope: 0, sage: 0, books_billed: 0, books_received: 0, credited: 0, balance: 0, before: m.before_go_live }; out.push(p); }
      p.billed += Number(m.billed); p.collected += Number(m.collected);
      p.hope += Number(m.hope_billed); p.sage += Number(m.sage_received);
      p.books_billed += Number(m.books_billed); p.books_received += Number(m.books_received); p.credited += Number(m.books_credited);
      p.balance = Number(m.balance); p.before = p.before && m.before_go_live;
    }
    return out;
  }, [months, span, g]);

  if (isLoading) return <Loading />;
  if (error) return <ErrorNote error={error} />;
  if (!data) return null;
  const t = data.totals ?? {};
  const rate = Number(t.billed) > 0 ? Math.round((Number(t.collected) / Number(t.billed)) * 100) : null;
  const goLiveKey = data.cutover ? (() => { const d = new Date(String(data.cutover).slice(0, 10) + "T00:00:00");
    return g === "year" ? String(d.getFullYear()) : `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`; })() : null;

  return (
    <div className="ps-root space-y-4 text-sm">
      <style>{COLORS}</style>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Tile label="Billed, all time" value={t.billed} swatch="var(--ps-billed)" />
        <Tile label="Collected, all time" value={t.collected} swatch="var(--ps-collected)" sub={rate !== null ? `${rate}% of what was billed` : undefined} />
        <Tile label="Owed today" value={t.balance} strong />
        <Tile label="First bill" text={data.first ? fmtDate(data.first) : "—"} sub={data.party_type ? String(data.party_type).toLowerCase() : undefined} />
      </div>

      <div className="rounded-lg border bg-muted/30 p-3">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">The story</p>
        <ul className="list-disc space-y-1 pl-5 leading-relaxed">{(data.story ?? []).map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
      </div>

      {months.length === 0 ? <p className="text-muted-foreground">Nothing billed or received yet.</p> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {(["all", "5y", "12m"] as Span[]).map((s) => (
              <Button key={s} size="sm" variant={span === s ? "default" : "outline"} className="h-8" onClick={() => { setSpan(s); setGrain(null); }}>
                {s === "all" ? "All time" : s === "5y" ? "Last 5 years" : "Last 12 months"}</Button>))}
            <span className="mx-1 h-5 w-px bg-border" />
            <Button size="sm" variant={g === "year" ? "default" : "outline"} className="h-8" onClick={() => setGrain("year")}>By year</Button>
            <Button size="sm" variant={g === "month" ? "default" : "outline"} className="h-8" onClick={() => setGrain("month")}>By month</Button>
            <Button size="sm" variant="ghost" className="ml-auto h-8" onClick={() => setAsTable(!asTable)}>{asTable ? "Show charts" : "Show as table"}</Button>
          </div>

          {asTable ? (
            <div className="max-h-[420px] overflow-auto rounded border">
              <Table>
                <TableHeader><TableRow><TableHead>{g === "year" ? "Year" : "Month"}</TableHead><TableHead className="text-right">Hope billed</TableHead>
                  <TableHead className="text-right">Sage received</TableHead><TableHead className="text-right">Roy Books invoiced</TableHead>
                  <TableHead className="text-right">Roy Books received</TableHead><TableHead className="text-right">Credited</TableHead><TableHead className="text-right">Balance</TableHead></TableRow></TableHeader>
                <TableBody>{points.map((p) => (
                  <TableRow key={p.key}><TableCell className="whitespace-nowrap">{p.key}</TableCell>
                    <TableCell className="text-right"><Amount value={p.hope} blankZero /></TableCell><TableCell className="text-right"><Amount value={p.sage} blankZero /></TableCell>
                    <TableCell className="text-right"><Amount value={p.books_billed} blankZero /></TableCell><TableCell className="text-right"><Amount value={p.books_received} blankZero /></TableCell>
                    <TableCell className="text-right"><Amount value={p.credited} blankZero /></TableCell><TableCell className="text-right font-medium"><Amount value={p.balance} /></TableCell></TableRow>))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <>
              <div>
                <div className="mb-1 flex flex-wrap items-center gap-4 text-xs">
                  <span className="font-semibold">Billed vs collected, each {g}</span>
                  <Key color="var(--ps-billed)">Billed</Key><Key color="var(--ps-collected)">Collected</Key>
                  {goLiveKey && <span className="text-muted-foreground">dashed line: go-live</span>}
                </div>
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={points} barGap={2} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} strokeOpacity={0.15} />
                      <XAxis dataKey="key" tickLine={false} axisLine={false} fontSize={11} minTickGap={12} />
                      <YAxis tickFormatter={short} tickLine={false} axisLine={false} fontSize={11} width={56} />
                      <Tooltip cursor={{ fillOpacity: 0.06 }} content={<StoryTip />} />
                      {goLiveKey && <ReferenceLine x={goLiveKey} strokeDasharray="4 3" stroke="currentColor" strokeOpacity={0.5} />}
                      <Bar dataKey="billed" name="Billed" fill="var(--ps-billed)" radius={[4, 4, 0, 0]} maxBarSize={22} />
                      <Bar dataKey="collected" name="Collected" fill="var(--ps-collected)" radius={[4, 4, 0, 0]} maxBarSize={22} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div>
                <p className="mb-1 text-xs font-semibold">What they owed at the end of each {g}</p>
                <div className="h-36">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={points} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} strokeOpacity={0.15} />
                      <XAxis dataKey="key" tickLine={false} axisLine={false} fontSize={11} minTickGap={12} />
                      <YAxis tickFormatter={short} tickLine={false} axisLine={false} fontSize={11} width={56} />
                      <Tooltip content={<StoryTip balance />} />
                      {goLiveKey && <ReferenceLine x={goLiveKey} strokeDasharray="4 3" stroke="currentColor" strokeOpacity={0.5} />}
                      <Area type="monotone" dataKey="balance" name="Owed" stroke="var(--ps-line)" strokeWidth={2} fill="var(--ps-line)" fillOpacity={0.08} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {(data.open_at_go_live ?? []).length > 0 && (
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer font-medium">Months still open at go-live ({data.open_at_go_live.length}) · {naira(data.open_at_go_live.reduce((s: number, m: Dict) => s + Number(m.open), 0))}</summary>
          <p className="mt-2 text-xs text-muted-foreground">Receipts are set against the oldest month first, so what is left open is the most recent billing.</p>
          <div className="mt-2 grid grid-cols-2 gap-1 text-xs sm:grid-cols-3">
            {data.open_at_go_live.map((m: Dict) => <div key={String(m.month)} className="flex justify-between rounded border px-2 py-1"><span>{fmtDate(m.month)}</span><Amount value={m.open} /></div>)}
          </div>
        </details>
      )}
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

function Tile({ label, value, text, sub, swatch, strong }: { label: string; value?: any; text?: string; sub?: string; swatch?: string; strong?: boolean }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">{swatch && <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: swatch }} />}{label}</p>
      <p className={`mt-0.5 ${strong ? "text-xl font-bold" : "text-lg font-semibold"}`}>{text ?? <Amount value={value} />}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function Key({ color, children }: { color: string; children: React.ReactNode }) {
  return <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: color }} />{children}</span>;
}

function StoryTip({ active, payload, balance }: any) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as Dict;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-semibold">{p.key}{p.before ? " · before go-live" : ""}</p>
      {balance ? <p>Owed at the end: <strong>{naira(p.balance)}</strong></p> : <>
        <p>Billed: <strong>{naira(p.billed)}</strong>{p.hope && p.books_billed ? ` (Hope ${naira(p.hope)}, Roy Books ${naira(p.books_billed)})` : p.hope ? " (Hope)" : p.books_billed ? " (Roy Books)" : ""}</p>
        <p>Collected: <strong>{naira(p.collected)}</strong>{p.sage ? " (Sage)" : p.books_received ? " (Roy Books)" : ""}{p.credited ? ` incl. ${naira(p.credited)} credited` : ""}</p>
        <p className="text-muted-foreground">Owed at the end: {naira(p.balance)}</p></>}
    </div>
  );
}

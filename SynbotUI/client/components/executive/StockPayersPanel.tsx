/**
 * Executive overview: pharmacy stock in, and which payers it went to (rec 150; staff meeting 2; items 6.5 / 6.7).
 * Every bar, payer row and drug opens the story behind it: the drugs, the HMOs, the patients, and that month's
 * deliveries - each delivery opening its own story (what came in, the supplier, the invoice, where it went).
 *
 * Colour follows the payer, never its rank: four categorical slots from the validated reference palette (light and
 * dark steps, CVD-checked) plus gray for "other". Values and labels stay in text inks; a legend and the table give
 * every colour a name.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Info, Loader2, PackageCheck, Pill, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { DeliverySheet } from "@/components/procurement/StoreStory";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

type Dict = Record<string, any>;
const GROUPS = ["PRIVATE", "HMO", "CORPORATE", "STAFF", "OTHER"] as const;
const LABEL: Record<string, string> = { PRIVATE: "Private", HMO: "HMO", CORPORATE: "Corporate", STAFF: "Staff (RHS)", OTHER: "Other / not recorded" };
export const COLORS = {
  light: { PRIVATE: "#257de0", HMO: "#f47230", CORPORATE: "#00b894", STAFF: "#f2a600", OTHER: "#9ca3af", line: "#4b5563" },
  dark: { PRIVATE: "#338ced", HMO: "#e76624", CORPORATE: "#00a888", STAFF: "#d28e05", OTHER: "#6b7280", line: "#d1d5db" },
};
export const M = (v: any) => {
  const n = Number(v ?? 0);
  const a = Math.abs(n);
  return a >= 1e9 ? `₦${(n / 1e9).toFixed(1)}B` : a >= 1e6 ? `₦${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `₦${Math.round(n / 1e3)}k` : `₦${Math.round(n)}`;
};
const NAIRA = (v: any) => `₦${Math.round(Number(v ?? 0)).toLocaleString()}`;
const N = (v: any) => Number(v ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
const mon = (p: string, long = false) => new Date(`${p}-15`).toLocaleDateString("en-GB", long ? { month: "long", year: "numeric" } : { month: "short", year: "2-digit" });
const day = (v?: string | null) => (v ? new Date(String(v).slice(0, 10) + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");

export function useColors() {
  const { resolvedTheme } = useTheme();
  return resolvedTheme === "dark" ? COLORS.dark : COLORS.light;
}

export function Swatch({ g }: { g: string }) {
  const c = useColors() as Record<string, string>;
  return <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: c[g] }} />;
}

type Pick = { month?: string; payer?: string; formulary_id?: number; title: string };

export function StockPayersPanel() {
  const c = useColors();
  const q = useQuery({ queryKey: ["executive-stock-payers"], queryFn: () => api.dashboard.stockPayers(), staleTime: 300_000 });
  const [pick, setPick] = useState<Pick | null>(null);
  const [view, setView] = useState<"cost" | "charged">("cost");
  const s: Dict = q.data ?? {};
  const t: Dict = s.totals ?? {};
  const present = useMemo(() => GROUPS.filter((g) => (s.payers ?? []).some((p: Dict) => p.group === g)), [s]);
  const months = useMemo(() => (s.months ?? []).map((m: Dict) => {
    const row: Dict = { month: m.month, label: mon(m.month), bought: m.bought, deliveries: m.deliveries, used: m.used, charged: m.charged };
    for (const g of GROUPS) row[g] = view === "cost" ? m[g.toLowerCase()] : m[`${g.toLowerCase()}_charged`];
    return row;
  }), [s, view]);
  const items = useMemo(() => (s.top_items ?? []).map((i: Dict) => ({ ...i, name: i.item, ...Object.fromEntries(GROUPS.map((g) => [g, i[g.toLowerCase()]])) })), [s]);

  if (q.isLoading) return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (!q.data) return <p className="text-sm text-muted-foreground">Stock by payer is not available{(q.error as any)?.message ? `: ${(q.error as any).message}` : ""}.</p>;

  const gap = (t.used ?? 0) - (t.bought ?? 0);
  return (
    <div className="space-y-5">
      {/* the headline: bought, used at cost, charged, margin */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Fig label="Deliveries recorded" value={M(t.bought)} sub={`${N(t.deliveries)} deliveries`} onClick={() => setPick({ title: "All deliveries and dispensing, 12 months" })} />
        <Fig label="Dispensed, at cost" value={M(t.used)} sub={`${N(t.dispensings)} dispensings`} />
        <Fig label="Charged to patients" value={M(t.charged)} />
        <Fig label="Margin on drugs" value={M(t.margin)} tone={(t.margin ?? 0) < 0 ? "danger" : "good"} sub={t.used ? `${Math.round((t.margin / t.used) * 100)}% on cost` : undefined} />
      </div>

      {/* chart 1: by month - used at cost (or charged) stacked by payer; recorded deliveries as a line on the same ₦ axis */}
      <div>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">Each month: stock that went out, by payer{view === "cost" ? " (at cost)" : " (as charged)"}, against deliveries recorded</p>
          <div className="flex rounded-md border p-0.5 text-xs">
            {(["cost", "charged"] as const).map((v) => (
              <button key={v} onClick={() => setView(v)} className={cn("rounded px-2 py-0.5", view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                {v === "cost" ? "At cost" : "As charged"}
              </button>
            ))}
          </div>
        </div>
        <div className="h-72">
          <ResponsiveContainer>
            <ComposedChart data={months} margin={{ top: 6, right: 6, left: 0, bottom: 0 }} barCategoryGap="22%">
              <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
              <XAxis dataKey="label" fontSize={10} tickLine={false} axisLine={false} />
              <YAxis fontSize={10} tickLine={false} axisLine={false} width={48} tickFormatter={(v) => M(v)} />
              <Tooltip content={<MonthTip />} cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              {present.map((g, i) => (
                <Bar key={g} dataKey={g} name={LABEL[g]} stackId="p" fill={c[g]} stroke="hsl(var(--card))" strokeWidth={1}
                  radius={i === present.length - 1 ? [4, 4, 0, 0] : undefined} className="cursor-pointer"
                  onClick={(row: any) => setPick({ month: row.month, payer: g, title: `${LABEL[g]} · ${mon(row.month, true)}` })} />
              ))}
              <Line dataKey="bought" name="Deliveries recorded" stroke={c.line} strokeWidth={2} strokeDasharray="4 3"
                dot={{ r: 4, strokeWidth: 0, fill: c.line }} activeDot={{ r: 6, className: "cursor-pointer", onClick: (_: any, e: any) => e?.payload && setPick({ month: e.payload.month, title: `${mon(e.payload.month, true)}: deliveries and dispensing` }) }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <p className="text-[11px] text-muted-foreground">Click a coloured segment for that payer's drugs, patients and HMOs that month; click a dot on the line for the month's deliveries.</p>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        {/* the table: one row per payer */}
        <div>
          <p className="mb-1 text-sm font-medium">By payer, 12 months</p>
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader><TableRow><TableHead>Payer</TableHead><TableHead className="text-right">Share</TableHead><TableHead className="text-right">At cost</TableHead>
                <TableHead className="text-right">Charged</TableHead><TableHead className="text-right">Margin</TableHead><TableHead className="text-right">Dispensings</TableHead></TableRow></TableHeader>
              <TableBody>
                {(s.payers ?? []).map((p: Dict) => (
                  <TableRow key={p.group} className="cursor-pointer hover:bg-muted/50" onClick={() => setPick({ payer: p.group, title: `${p.label}, 12 months` })}>
                    <TableCell><span className="flex items-center gap-2 font-medium"><Swatch g={p.group} />{p.label}</span></TableCell>
                    <TableCell className="text-right tabular-nums">{p.share}%</TableCell>
                    <TableCell className="text-right tabular-nums">{M(p.cost)}</TableCell>
                    <TableCell className="text-right tabular-nums">{M(p.charged)}</TableCell>
                    <TableCell className={cn("text-right tabular-nums", p.margin < 0 ? "text-red-600" : "text-emerald-600")}>{M(p.margin)}
                      <div className="text-[10px] text-muted-foreground">{p.cost ? `${Math.round((p.margin / p.cost) * 100)}%` : ""}</div></TableCell>
                    <TableCell className="text-right tabular-nums">{N(p.dispensings)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>

        {/* chart 2: the drugs that cost the most, split by payer */}
        <div>
          <p className="mb-1 text-sm font-medium">The 12 drugs that cost the most, by payer (at cost)</p>
          <div style={{ height: Math.max(items.length * 26 + 30, 120) }}>
            <ResponsiveContainer>
              <BarChart data={items} layout="vertical" margin={{ left: 4, right: 12, top: 0, bottom: 0 }} barCategoryGap="18%">
                <CartesianGrid strokeDasharray="3 3" horizontal={false} className="stroke-muted" />
                <XAxis type="number" fontSize={10} tickLine={false} axisLine={false} tickFormatter={(v) => M(v)} />
                <YAxis type="category" dataKey="name" fontSize={10} tickLine={false} axisLine={false} width={150}
                  tickFormatter={(v: string) => (v.length > 24 ? `${v.slice(0, 23)}…` : v)} />
                <Tooltip content={<ItemTip />} cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} />
                {present.map((g, i) => (
                  <Bar key={g} dataKey={g} name={LABEL[g]} stackId="i" fill={c[g]} stroke="hsl(var(--card))" strokeWidth={1}
                    radius={i === present.length - 1 ? [0, 4, 4, 0] : undefined} className="cursor-pointer"
                    onClick={(row: any) => setPick({ formulary_id: row.formulary_id, title: `${row.item}, 12 months` })} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="space-y-1 rounded-md bg-muted/40 p-3 text-[11px] text-muted-foreground">
        <p className="flex gap-1.5"><Info className="mt-0.5 h-3 w-3 shrink-0" />
          {day(s.from)} to {day(s.to)}. Cost is each dispensing's batch cost where the dispensing names its batch (this system), otherwise the drug's average
          purchase cost; "charged" is the price on the dispensing. The payer is the visit's payer, or the payer on Hope's bill for that patient that day.</p>
        {gap > 0 && (
          <p className="flex gap-1.5 text-amber-700 dark:text-amber-300"><Info className="mt-0.5 h-3 w-3 shrink-0" />
            {M(t.used)} of stock went out at cost but only {M(t.bought)} of deliveries were recorded in Hope - about {M(gap)} of purchases
            (for example drugs bought for one patient) never went through goods-received. From go-live every delivery is received with its invoice.</p>
        )}
      </div>

      <Drill pick={pick} onClose={() => setPick(null)} onPick={setPick} />
    </div>
  );
}

function Fig({ label, value, sub, tone, onClick }: { label: string; value: string; sub?: string; tone?: "good" | "danger"; onClick?: () => void }) {
  return (
    <div onClick={onClick} className={cn("rounded-lg bg-muted/40 p-2.5", onClick && "cursor-pointer hover:bg-muted/70")}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("text-lg font-semibold tabular-nums", tone === "good" && "text-emerald-700 dark:text-emerald-400", tone === "danger" && "text-red-600")}>{value}</div>
      {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

function TipBox({ title, rows, foot }: { title: string; rows: { g?: string; label: string; value: string }[]; foot?: string }) {
  return (
    <div className="min-w-[200px] rounded-lg border bg-popover p-2.5 text-xs shadow-md">
      <p className="mb-1 font-semibold">{title}</p>
      {rows.map((r, i) => (
        <div key={i} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-1.5 text-muted-foreground">{r.g && <Swatch g={r.g} />}{r.label}</span>
          <span className="tabular-nums">{r.value}</span>
        </div>
      ))}
      {foot && <p className="mt-1 border-t pt-1 text-[10px] text-muted-foreground">{foot}</p>}
    </div>
  );
}

function MonthTip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  const total = GROUPS.reduce((a, g) => a + Number(r[g] ?? 0), 0);
  return (
    <TipBox title={mon(r.month, true)}
      rows={[...GROUPS.filter((g) => r[g]).map((g) => ({ g, label: LABEL[g], value: `${M(r[g])} · ${total ? Math.round((r[g] / total) * 100) : 0}%` })),
             { label: "Total out", value: M(total) }, { label: `Deliveries recorded (${r.deliveries})`, value: M(r.bought) }]}
      foot="Click a segment to see what is behind it" />
  );
}

function ItemTip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  return (
    <TipBox title={r.item}
      rows={[...GROUPS.filter((g) => r[g]).map((g) => ({ g, label: LABEL[g], value: M(r[g]) })),
             { label: "At cost", value: M(r.cost) }, { label: "Charged", value: M(r.charged) }, { label: "Units", value: N(r.qty) }]}
      foot="Click for its patients, payers and deliveries" />
  );
}

// ── The click-through ─────────────────────────────────────────────────────────────────────────────────────

function Drill({ pick, onClose, onPick }: { pick: Pick | null; onClose: () => void; onPick: (p: Pick) => void }) {
  const nav = useNavigate();
  const [delivery, setDelivery] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["executive-stock-payers", "detail", pick?.month, pick?.payer, pick?.formulary_id],
    queryFn: () => api.dashboard.stockPayersDetail({ month: pick?.month, payer: pick?.payer, formulary_id: pick?.formulary_id }),
    enabled: !!pick,
  });
  const d: Dict = q.data ?? {};
  const cost = (d.by_payer ?? []).reduce((a: number, r: Dict) => a + r.cost, 0);
  const charged = (d.by_payer ?? []).reduce((a: number, r: Dict) => a + r.charged, 0);
  const narrow = (p: Partial<Pick>, title: string) => onPick({ month: pick?.month, payer: pick?.payer, formulary_id: pick?.formulary_id, ...p, title });

  return (
    <>
      <DetailSheet open={!!pick} onOpenChange={(o) => !o && onClose()} size="wide" icon={Pill} title={pick?.title ?? ""}
        description={d.from ? `${day(d.from)} to ${day(d.to)} · pharmacy stock dispensed, at cost and as charged` : undefined}>
        {q.isLoading && <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>}
        {q.isError && <p className="text-sm text-red-600">{(q.error as any)?.message || "Could not load this."}</p>}
        {q.data && (
          <>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Fig label="At cost" value={NAIRA(cost)} />
              <Fig label="Charged" value={NAIRA(charged)} />
              <Fig label="Margin" value={NAIRA(charged - cost)} tone={charged - cost < 0 ? "danger" : "good"} sub={cost ? `${Math.round(((charged - cost) / cost) * 100)}% on cost` : undefined} />
              <Fig label="Patients" value={N((d.by_payer ?? []).reduce((a: number, r: Dict) => a + Number(r.patients), 0))} />
            </div>

            {!pick?.payer && (d.by_payer ?? []).length > 0 && (
              <div>
                <p className="mb-1.5 text-sm font-medium">By payer</p>
                <div className="flex h-3 overflow-hidden rounded-full">
                  {d.by_payer.map((r: Dict) => <PayerSeg key={r.grp} g={r.grp} pct={cost ? (r.cost / cost) * 100 : 0} label={`${r.label}: ${NAIRA(r.cost)}`} />)}
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  {d.by_payer.map((r: Dict) => (
                    <button key={r.grp} className="flex items-center gap-1.5 text-xs hover:underline" onClick={() => narrow({ payer: r.grp }, `${r.label}${pick?.title ? ` · ${pick.title}` : ""}`)}>
                      <Swatch g={r.grp} />{r.label} <span className="tabular-nums text-muted-foreground">{NAIRA(r.cost)} at cost · {NAIRA(r.charged)} charged</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-sm font-medium"><Pill className="h-4 w-4 text-primary" />Drugs</p>
                <div className="max-h-[380px] overflow-auto rounded-md border">
                  <Table>
                    <TableHeader><TableRow><TableHead>Drug</TableHead><TableHead className="text-right">Units</TableHead><TableHead className="text-right">At cost</TableHead>
                      <TableHead className="text-right">Charged</TableHead><TableHead className="text-right">Margin</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {(d.drugs ?? []).map((r: Dict) => (
                        <TableRow key={r.formulary_id ?? r.item} className={cn(r.formulary_id && !pick?.formulary_id && "cursor-pointer hover:bg-muted/50")}
                          onClick={() => r.formulary_id && !pick?.formulary_id && narrow({ formulary_id: r.formulary_id }, `${r.item}${pick?.title ? ` · ${pick.title}` : ""}`)}>
                          <TableCell className="text-xs font-medium">{r.item}<div className="text-[10px] font-normal text-muted-foreground">{N(r.patients)} patients{r.exact ? " · exact cost" : ""}</div></TableCell>
                          <TableCell className="text-right tabular-nums">{N(r.qty)}</TableCell>
                          <TableCell className="text-right tabular-nums">{NAIRA(r.cost)}</TableCell>
                          <TableCell className="text-right tabular-nums">{NAIRA(r.charged)}</TableCell>
                          <TableCell className={cn("text-right tabular-nums", r.charged - r.cost < 0 ? "text-red-600" : "text-emerald-600")}>{NAIRA(r.charged - r.cost)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
              <div className="space-y-4">
                {(d.payer_names ?? []).length > 0 && (
                  <div>
                    <p className="mb-1.5 text-sm font-medium">HMOs, corporates and staff schemes</p>
                    <div className="max-h-[200px] overflow-auto rounded-md border">
                      <Table>
                        <TableHeader><TableRow><TableHead>Payer</TableHead><TableHead className="text-right">Patients</TableHead><TableHead className="text-right">At cost</TableHead><TableHead className="text-right">Charged</TableHead></TableRow></TableHeader>
                        <TableBody>
                          {d.payer_names.map((r: Dict, i: number) => (
                            <TableRow key={i}>
                              <TableCell className="text-xs"><span className="flex items-center gap-1.5"><Swatch g={r.grp} />{r.payer}</span></TableCell>
                              <TableCell className="text-right tabular-nums">{N(r.patients)}</TableCell>
                              <TableCell className="text-right tabular-nums">{NAIRA(r.cost)}</TableCell>
                              <TableCell className={cn("text-right tabular-nums", r.charged < r.cost && "text-red-600")}>{NAIRA(r.charged)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}
                <div>
                  <p className="mb-1.5 flex items-center gap-1.5 text-sm font-medium"><Users className="h-4 w-4 text-primary" />Patients who used the most</p>
                  <div className="max-h-[260px] overflow-auto rounded-md border">
                    <Table>
                      <TableHeader><TableRow><TableHead>Patient</TableHead><TableHead>Payer</TableHead><TableHead className="text-right">At cost</TableHead><TableHead className="text-right">Charged</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {(d.patients ?? []).map((r: Dict) => (
                          <TableRow key={r.patient_id} className="cursor-pointer hover:bg-muted/50" onClick={() => r.mrn && nav(`/hospital/patients/${encodeURIComponent(r.mrn)}`)}>
                            <TableCell className="text-xs font-medium">{r.patient}<div className="text-[10px] font-normal text-muted-foreground"><Mrn v={r.mrn} /> · {N(r.dispensings)} dispensings · last {day(r.last)}</div></TableCell>
                            <TableCell className="text-xs">{r.payer || r.label}</TableCell>
                            <TableCell className="text-right tabular-nums">{NAIRA(r.cost)}</TableCell>
                            <TableCell className={cn("text-right tabular-nums", r.charged < r.cost && "text-red-600")}>{NAIRA(r.charged)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              </div>
            </div>

            {pick?.month && (
              <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-sm font-medium"><PackageCheck className="h-4 w-4 text-primary" />
                  What came in that month{pick.formulary_id ? " (this drug)" : ""} - click one for where it went</p>
                {(d.deliveries ?? []).length === 0 ? <p className="text-xs text-muted-foreground">No deliveries recorded that month.</p> : (
                  <div className="grid gap-1.5 md:grid-cols-2">
                    {d.deliveries.map((r: Dict) => (
                      <button key={r.key} onClick={() => setDelivery(r.key)} className="flex items-start justify-between gap-2 rounded-md border px-3 py-2 text-left text-xs hover:bg-muted/50">
                        <span className="min-w-0"><span className="block truncate font-medium">{r.supplier || r.first_item}</span>
                          <span className="block truncate text-muted-foreground">{day(r.date)} · {r.first_item}{r.lines > 1 ? ` +${r.lines - 1} more` : ""} · {r.ref}</span></span>
                        <span className="shrink-0 font-medium tabular-nums">{M(r.amount)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {!pick?.month && (
              <Button variant="outline" size="sm" onClick={() => nav("/procurement?tab=stores")}><PackageCheck className="mr-1.5 h-4 w-4" />Every delivery and where it went: Procurement & Stores</Button>
            )}
          </>
        )}
      </DetailSheet>
      <DeliverySheet refKey={delivery} onClose={() => setDelivery(null)} onOrder={() => nav("/procurement?tab=stores")} />
    </>
  );
}

function PayerSeg({ g, pct, label }: { g: string; pct: number; label: string }) {
  const c = useColors() as Record<string, string>;
  return <div title={label} style={{ width: `${pct}%`, background: c[g] }} className="h-full border-r-2 border-card last:border-r-0" />;
}

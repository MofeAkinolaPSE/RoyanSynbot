/**
 * Stock by department, and what is left (tracker 6.7 parts 2 and 3). Where the stock went at cost: given to each
 * department's patients (by where the patient was when it was dispensed), used from the department stores, written
 * off; and what is still on the shelf, in date, expiring or expired. A department opens the items behind it.
 * GET /dashboard/stock-departments (services/stock_departments.py).
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Boxes, Info, Loader2 } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DetailSheet } from "@/components/workspace/DetailSheet";
import { M, Swatch, useColors } from "@/components/executive/StockPayersPanel";
import { api } from "@/lib/api-client";

type Dict = Record<string, any>;
const GROUPS = ["PRIVATE", "HMO", "CORPORATE", "STAFF", "OTHER"] as const;
const LABEL: Record<string, string> = { PRIVATE: "Private", HMO: "HMO", CORPORATE: "Corporate", STAFF: "Staff (RHS)", OTHER: "Other / not recorded" };
const NAIRA = (v: any) => `₦${Math.round(Number(v ?? 0)).toLocaleString()}`;
const N = (v: any) => Number(v ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
const long = (v?: string) => (v ? new Date(`${String(v).slice(0, 10)}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
// Shelf states are states, not series: the reserved status inks, each with its label in the table.
const STATE_CLS: Record<string, string> = {
  in_date: "bg-emerald-500", expiring: "bg-amber-500", expired: "bg-red-500", no_expiry: "bg-slate-400", held: "bg-purple-500",
};

function Fig({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-bold tabular-nums">{value}</p>
      {sub && <p className="truncate text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function DeptTip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload.raw;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-medium">{r.department} · {NAIRA(r.given)} at cost</p>
      {GROUPS.filter((g) => r[g.toLowerCase()] > 0).map((g) => (
        <p key={g} className="flex items-center gap-1.5"><Swatch g={g} />{LABEL[g]}: {NAIRA(r[g.toLowerCase()])}</p>
      ))}
      <p className="mt-1 text-muted-foreground">{N(r.dispensings)} dispensings · charged {NAIRA(r.charged)}. Click for the items.</p>
    </div>
  );
}

function DepartmentSheet({ dept, onClose }: { dept: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ["executive-stock-departments", "detail", dept], queryFn: () => api.dashboard.stockDepartmentsDetail(dept!), enabled: !!dept });
  const d: Dict = q.data ?? {};
  return (
    <DetailSheet open={!!dept} onOpenChange={(o) => !o && onClose()} size="wide" icon={Boxes} title={dept ?? ""}
      description={d.from ? `Stock that went to ${dept}, at cost, ${long(d.from)} to ${long(d.to)}` : undefined}>
      {q.isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : q.isError ? <p className="text-sm text-red-600">Could not load the department.</p> : (
        <div className="space-y-5">
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">Given to patients (top 60 by cost)</p>
            {(d.items ?? []).length === 0 ? <p className="text-sm text-muted-foreground">Nothing dispensed to this department's patients in the period.</p> : (
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Item</TableHead><TableHead className="text-right">Qty</TableHead>
                  {GROUPS.map((g) => <TableHead key={g} className="text-right"><span className="inline-flex items-center gap-1"><Swatch g={g} />{LABEL[g].split(" ")[0]}</span></TableHead>)}
                  <TableHead className="text-right">At cost</TableHead><TableHead className="text-right">Charged</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {d.items.map((i: Dict) => (
                    <TableRow key={i.formulary_id ?? i.item}>
                      <TableCell className="text-xs">{i.item}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{N(i.qty)}</TableCell>
                      {GROUPS.map((g) => <TableCell key={g} className="text-right text-xs tabular-nums">{i[g.toLowerCase()] ? M(i[g.toLowerCase()]) : "—"}</TableCell>)}
                      <TableCell className="text-right text-xs font-medium tabular-nums">{M(i.cost)}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{M(i.charged)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">Used or written off from the department's own store</p>
            {(d.moves ?? []).length === 0 ? <p className="text-sm text-muted-foreground">None recorded. Issues, expiries and damage appear here once the store records them on its stock page.</p> : (
              <Table>
                <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>What</TableHead><TableHead>Item</TableHead>
                  <TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Value</TableHead><TableHead>Reason</TableHead></TableRow></TableHeader>
                <TableBody>
                  {d.moves.map((m: Dict, i: number) => (
                    <TableRow key={i}>
                      <TableCell className="text-xs">{long(m.day)}</TableCell>
                      <TableCell className="text-xs capitalize">{m.move_type === "ISSUE" ? "used" : String(m.move_type).toLowerCase()}</TableCell>
                      <TableCell className="text-xs">{m.item}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{N(m.qty)}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{NAIRA(m.value)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{m.reason}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </div>
      )}
    </DetailSheet>
  );
}

export function StockDepartmentsPanel() {
  const c = useColors() as Record<string, string>;
  const q = useQuery({ queryKey: ["executive-stock-departments"], queryFn: () => api.dashboard.stockDepartments(), staleTime: 300_000 });
  const [open, setOpen] = useState<string | null>(null);
  const d: Dict = q.data?.departments ?? {};
  const sh: Dict = q.data?.shelf ?? {};
  const depts: Dict[] = d.departments ?? [];
  const t: Dict = d.totals ?? {};
  const st: Dict = sh.totals ?? {};
  const chart = useMemo(() => depts.filter((r) => r.given > 0).map((r) => ({ name: r.department, raw: r,
    ...Object.fromEntries(GROUPS.map((g) => [g, r[g.toLowerCase()]])) })), [depts]);
  const present = GROUPS.filter((g) => depts.some((r) => r[g.toLowerCase()] > 0));
  const written = (sh.written_off ?? []).reduce((s: number, w: Dict) => s + Number(w.value ?? 0), 0);

  if (q.isLoading) return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (!q.data) return <p className="text-sm text-muted-foreground">Stock by department is not available{(q.error as any)?.message ? `: ${(q.error as any).message}` : ""}.</p>;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Fig label="Given to patients, at cost" value={M(t.given)} sub={`${long(d.from)} to ${long(d.to)}`} />
        <Fig label="Used from department stores" value={M(t.store_used)} sub={d.store_moves ? `${N(d.store_moves)} movements` : "none recorded yet"} />
        <Fig label="Written off" value={M(Number(t.written_off ?? 0))} sub="expired or damaged, from the store ledgers" />
        <Fig label="On the shelf now, at cost" value={M(st.total)} sub={`${M(st.expired)} expired · ${M(st.expiring)} expiring in 90 days`} />
      </div>

      <div>
        <p className="mb-1 text-sm font-medium">Where it went: each department's patients, by payer (at cost)</p>
        <ResponsiveContainer width="100%" height={Math.max(180, chart.length * 36 + 40)}>
          <BarChart data={chart} layout="vertical" margin={{ left: 4, right: 16, top: 0, bottom: 0 }} barCategoryGap="22%">
            <CartesianGrid horizontal={false} strokeOpacity={0.15} />
            <XAxis type="number" tickFormatter={(v) => M(v)} fontSize={11} tickLine={false} />
            <YAxis type="category" dataKey="name" width={190} fontSize={12} tickLine={false} axisLine={false} />
            <Tooltip content={<DeptTip />} cursor={{ fillOpacity: 0.06 }} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            {present.map((g, i) => (
              <Bar key={g} dataKey={g} name={LABEL[g]} stackId="s" fill={c[g]} stroke="hsl(var(--card))" strokeWidth={1}
                radius={i === present.length - 1 ? [0, 4, 4, 0] : undefined} className="cursor-pointer"
                onClick={(row: any) => setOpen(row?.name ?? row?.payload?.name)} />
            ))}
          </BarChart>
        </ResponsiveContainer>
        <div className="mt-2 overflow-x-auto rounded-md border">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Department</TableHead><TableHead className="text-right">Dispensings</TableHead>
              <TableHead className="text-right">Given, at cost</TableHead><TableHead className="text-right">Charged</TableHead>
              <TableHead className="text-right">From its store</TableHead><TableHead className="text-right">Written off</TableHead>
              <TableHead className="text-right">Total</TableHead><TableHead className="text-right">Share</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {depts.map((r) => (
                <TableRow key={r.department} className="cursor-pointer hover:bg-muted/40" onClick={() => setOpen(r.department)}>
                  <TableCell className="text-sm font-medium">{r.department}</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{N(r.dispensings)}</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{M(r.given)}</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{M(r.charged)}</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{r.store_used ? M(r.store_used) : "—"}</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{r.written_off ? M(r.written_off) : "—"}</TableCell>
                  <TableCell className="text-right text-sm font-medium tabular-nums">{M(r.total)}</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{r.share ?? "—"}%</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>

      <div>
        <p className="mb-1 text-sm font-medium">What is left on the shelf, at cost</p>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Store</TableHead><TableHead className="w-[28%]" />
              {(sh.states ?? []).map((s: Dict) => (
                <TableHead key={s.key} className="text-right"><span className="inline-flex items-center gap-1"><span className={`inline-block h-2.5 w-2.5 rounded-sm ${STATE_CLS[s.key]}`} />{s.label}</span></TableHead>
              ))}
              <TableHead className="text-right">Total</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {(sh.stores ?? []).map((r: Dict) => (
                <TableRow key={r.store}>
                  <TableCell className="text-sm font-medium">{r.store}<span className="block text-xs font-normal text-muted-foreground">{N(r.batches)} batches{r.no_cost ? `, ${r.no_cost} with no cost` : ""}</span></TableCell>
                  <TableCell>
                    <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
                      {(sh.states ?? []).filter((s: Dict) => r[s.key] > 0).map((s: Dict) => (
                        <div key={s.key} className={STATE_CLS[s.key]} style={{ width: `${(r[s.key] / r.total) * 100}%` }} title={`${s.label}: ${NAIRA(r[s.key])}`} />
                      ))}
                    </div>
                  </TableCell>
                  {(sh.states ?? []).map((s: Dict) => <TableCell key={s.key} className="text-right text-sm tabular-nums">{r[s.key] ? M(r[s.key]) : "—"}</TableCell>)}
                  <TableCell className="text-right text-sm font-medium tabular-nums">{M(r.total)}</TableCell>
                </TableRow>
              ))}
              <TableRow className="font-medium">
                <TableCell>All stores</TableCell><TableCell />
                {(sh.states ?? []).map((s: Dict) => <TableCell key={s.key} className="text-right text-sm tabular-nums">{st[s.key] ? M(st[s.key]) : "—"}</TableCell>)}
                <TableCell className="text-right text-sm tabular-nums">{M(st.total)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
        {(sh.written_off ?? []).length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">Written off in the period: {sh.written_off.map((w: Dict) => `${w.store} ${w.kind} ${M(w.value)}`).join(" · ")} (total {M(written)}).</p>
        )}
      </div>

      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>Hope recorded every dispensing against the pharmacy, so the department is where the patient was that day:
          theatre (surgery that day), a ward stay, A&E, urology or physiotherapy; then the go-live visit's department; otherwise the
          pharmacy counter. Costs are the batch's cost, or the drug's average delivery cost where Hope kept no batch. Bulk issues to
          wards, theatre, A&E and lab, and write-offs, count once the stores record them on their stock pages. Shelf stock with no
          cost recorded counts as nothing.</span>
      </p>
      <DepartmentSheet dept={open} onClose={() => setOpen(null)} />
    </div>
  );
}

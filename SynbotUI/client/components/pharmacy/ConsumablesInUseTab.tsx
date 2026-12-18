import { NotInStock } from "@/components/pharmacy/NotInStock";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, PackageOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
const qty = (v: any) => Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 3 });
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-GB", { month: "short", year: "2-digit" });

/**
 * Consumables nobody is charged for (pharmacy meeting, Dec 2026): Dettol, hydrogen peroxide, povidone, plaster... A whole
 * container leaves the pharmacy "opened / in use" in a unit at what it cost, so the hospital sees what each unit spends
 * and how long a container lasts. Ward requisitions for the unit's own use land here too.
 */
export function ConsumablesInUseTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { roles } = useAuth();
  const canIssue = (roles ?? []).some((r: string) => r === "pharmacist" || r === "admin");
  const [months, setMonths] = useState(6);
  const [state, setState] = useState<"open" | "all">("open");
  const spend = useQuery({ queryKey: ["consumables-spend", months], queryFn: () => api.hospital.pharmacy.requisitions.spend(months) });
  const inUse = useQuery({ queryKey: ["consumables-in-use", state], queryFn: () => api.hospital.pharmacy.requisitions.inUse(state) });
  const depts = useQuery({ queryKey: ["requisition-departments"], queryFn: () => api.hospital.pharmacy.requisitions.departments(), staleTime: 600_000 });
  const deptName = (c: string) => depts.data?.departments.find((d) => d.code === c)?.name ?? c;

  // the spend table: one row per unit, one column per month (a table, so every figure is readable as it is)
  const table = useMemo(() => {
    const rows: any[] = spend.data?.by_month ?? [];
    const ms = Array.from(new Set(rows.map((r) => r.month))).sort();
    const byDept = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const d = byDept.get(r.department) ?? {};
      d[r.month] = Number(r.value || 0);
      byDept.set(r.department, d);
    }
    return { months: ms, rows: Array.from(byDept.entries()).map(([dept, v]) => ({ dept, v, total: Object.values(v).reduce((a, b) => a + b, 0) }))
      .sort((a, b) => b.total - a.total) };
  }, [spend.data]);

  const refresh = () => { for (const k of ["consumables-spend", "consumables-in-use", "pharmacy-inventory"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const finished = useMutation({
    mutationFn: (id: number) => api.hospital.pharmacy.requisitions.finished(id),
    onSuccess: () => { toast({ title: "Marked finished" }); refresh(); },
    onError: (e: any) => toast({ title: "Could not mark it", description: e?.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      {canIssue && <OpenContainerForm departments={depts.data?.departments ?? []} onDone={refresh} />}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-sm">Spent on consumables nobody is charged for, by unit (at cost)</CardTitle>
          <select className="h-8 rounded-md border bg-background px-2 text-sm" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            {[3, 6, 12].map((m) => <option key={m} value={m}>Last {m} months</option>)}
          </select>
        </CardHeader>
        <CardContent className="p-0">
          {spend.isLoading ? <Loader2 className="m-4 h-5 w-5 animate-spin text-muted-foreground" /> : table.rows.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">Nothing opened for a unit's own use yet.</p>
          ) : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Unit</TableHead>
                {table.months.map((m) => <TableHead key={m} className="text-right">{monthLabel(m)}</TableHead>)}
                <TableHead className="text-right">Total</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {table.rows.map((r) => (
                  <TableRow key={r.dept}>
                    <TableCell className="font-medium">{deptName(r.dept)}</TableCell>
                    {table.months.map((m) => <TableCell key={m} className="text-right tabular-nums">{r.v[m] ? naira(r.v[m]) : "-"}</TableCell>)}
                    <TableCell className="text-right font-semibold tabular-nums">{naira(r.total)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {(spend.data?.items ?? []).length > 0 && (
            <div className="border-t p-3">
              <p className="mb-1 text-xs font-medium text-muted-foreground">Most spent on</p>
              <ul className="grid gap-x-6 gap-y-0.5 text-sm sm:grid-cols-2">
                {spend.data.items.slice(0, 10).map((i: any) => (
                  <li key={`${i.item_name}-${i.department}`} className="flex justify-between gap-2">
                    <span className="truncate">{i.item_name} <span className="text-muted-foreground">· {deptName(i.department)} · {qty(i.quantity)} opened
                      {i.avg_days != null ? ` · lasts ~${Math.round(Number(i.avg_days))} d` : ""}</span></span>
                    <span className="tabular-nums">{naira(i.value)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-sm">Containers {state === "open" ? "in use now" : "opened"}</CardTitle>
          <div className="flex gap-1">
            {(["open", "all"] as const).map((s) => (
              <Button key={s} size="sm" variant={state === s ? "default" : "outline"} className="h-7" onClick={() => setState(s)}>{s === "open" ? "In use" : "All"}</Button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {(inUse.data?.items ?? []).length === 0 ? <p className="p-4 text-sm text-muted-foreground">None.</p> : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Item</TableHead><TableHead>Unit</TableHead><TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Value</TableHead><TableHead>Opened</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {inUse.data.items.map((c: any) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">{c.item_name}{c.batch_number ? <span className="text-xs text-muted-foreground"> · {c.batch_number}</span> : null}</TableCell>
                    <TableCell>{deptName(c.department)}{c.ward_name ? ` · ${c.ward_name}` : ""}</TableCell>
                    <TableCell className="text-right tabular-nums">{qty(c.quantity)} {c.unit ?? ""}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(c.value)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{new Date(c.opened_at).toLocaleDateString("en-GB")} · {Math.round(Number(c.days_open))} d
                      {c.collected_by ? ` · ${c.collected_by}` : ""}</TableCell>
                    <TableCell className="text-right">
                      {c.finished_at ? <span className="text-xs text-muted-foreground">Finished</span> : (
                        <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={finished.isPending} onClick={() => finished.mutate(c.id)}>Finished</Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function OpenContainerForm({ departments, onDone }: { departments: { code: string; name: string }[]; onDone: () => void }) {
  const { toast } = useToast();
  const [dq, setDq] = useState("");
  const [item, setItem] = useState<any | null>(null);
  const [dept, setDept] = useState("WARD");
  const [n, setN] = useState("1");
  const [who, setWho] = useState("");
  const drugs = useQuery({ queryKey: ["in-use-drugs", dq], queryFn: () => api.hospital.billing.counterDrugs(dq.trim(), true),
                           enabled: !item && dq.trim().length >= 2, staleTime: 30_000 });
  const save = useMutation({
    mutationFn: () => api.hospital.pharmacy.requisitions.openContainer({ formulary_id: item.id, department: dept, quantity: Number(n),
                                                                         collected_by: who.trim() || undefined }),
    onSuccess: () => { toast({ title: "Opened for use", description: `${item.name} - ${departments.find((d) => d.code === dept)?.name ?? dept}` });
                       setItem(null); setDq(""); setN("1"); setWho(""); onDone(); },
    onError: (e: any) => toast({ title: "Could not open it", description: e?.message, variant: "destructive" }),
  });
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><PackageOpen className="h-4 w-4" /> Open a container for a unit</CardTitle></CardHeader>
      <CardContent className="flex flex-wrap items-end gap-2">
        <div className="relative min-w-64 flex-1 space-y-1"><Label className="text-xs">Item</Label>
          {item ? (
            <div className="flex h-9 items-center justify-between rounded-md border px-2 text-sm">{item.name}
              <button type="button" className="text-xs text-muted-foreground" onClick={() => setItem(null)}>change</button></div>
          ) : (
            <>
              <Input className="h-9" value={dq} placeholder="e.g. Dettol, povidone, plaster" onChange={(e) => setDq(e.target.value)} />
              {dq.trim().length >= 2 && ((drugs.data?.drugs ?? []).length > 0 || (drugs.data?.not_in_stock ?? []).length > 0) && (
                <div className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-md border bg-popover text-sm shadow">
                  {drugs.data!.drugs.map((d: any) => (
                    <button key={d.id} type="button" className="flex w-full justify-between gap-2 px-3 py-1.5 text-left hover:bg-muted" onClick={() => setItem(d)}>
                      <span>{d.name}</span><span className="text-xs text-muted-foreground">{d.on_hand} {d.unit ?? ""}</span>
                    </button>
                  ))}
                  <NotInStock data={drugs.data} />
                </div>
              )}
            </>
          )}
        </div>
        <div className="space-y-1"><Label className="text-xs">For</Label>
          <select className="h-9 rounded-md border bg-background px-2 text-sm" value={dept} onChange={(e) => setDept(e.target.value)}>
            {(departments.length ? departments : [{ code: "WARD", name: "Ward" }]).map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
          </select></div>
        <div className="space-y-1"><Label className="text-xs">How many</Label>
          <Input className="h-9 w-20" type="number" min="1" value={n} onChange={(e) => setN(e.target.value)} /></div>
        <div className="space-y-1"><Label className="text-xs">Collected by</Label>
          <StaffNameInput kind="nurse" className="w-52" value={who} onChange={setWho} /></div>
        <Button size="sm" className="h-9" disabled={!item || !(Number(n) > 0) || save.isPending} onClick={() => save.mutate()}>
          {save.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Open for use
        </Button>
      </CardContent>
    </Card>
  );
}

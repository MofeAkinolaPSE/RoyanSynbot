import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api-client";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "warn" }) {
  return (
    <Card>
      <CardContent className="pt-5">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-2xl font-bold tabular-nums">{value}</p>
        {note && <p className={tone === "warn" ? "mt-0.5 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400" : "mt-0.5 text-xs text-muted-foreground"}>
          {tone === "warn" && <AlertTriangle className="h-3 w-3" />}{note}</p>}
      </CardContent>
    </Card>
  );
}

/**
 * Stock against what is owed (pharmacy meeting, Dec 2026): what the hospital holds at cost - the pharmacy and every
 * department store - against what it owes its suppliers, so management sees whether the shelves are paid for.
 */
export function StockVsOwedTab() {
  const { data, isLoading, error } = useQuery({ queryKey: ["stock-vs-owed"], queryFn: () => api.hospital.pharmacy.requisitions.stockVsOwed(),
                                               staleTime: 120_000 });
  const depts = useQuery({ queryKey: ["requisition-departments"], queryFn: () => api.hospital.pharmacy.requisitions.departments(), staleTime: 600_000 });
  const deptName = (c: string) => (c === "PHARMACY" ? "Pharmacy" : depts.data?.departments.find((d) => d.code === c)?.name ?? c);
  if (isLoading) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  if (error || !data) return <p className="text-sm text-muted-foreground">Could not load it{(error as any)?.message ? `: ${(error as any).message}` : ""}.</p>;
  const s = data.stock, o = data.owed;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Stock held (usable, at cost)" value={naira(s.usable)} note={s.expired > 0 ? `plus ${naira(s.expired)} expired on the shelves` : undefined}
          tone={s.expired > 0 ? "warn" : undefined} />
        <Tile label="Owed to suppliers" value={naira(o.total)} note={o.overdue > 0 ? `${naira(o.overdue)} past due` : "nothing past due"}
          tone={o.overdue > 0 ? "warn" : undefined} />
        <Tile label="Stock minus what is owed" value={naira(data.net)}
          note={data.cover != null ? `the shelves cover ${data.cover.toFixed(2)}× what is owed` : "nothing owed"} tone={data.net < 0 ? "warn" : undefined} />
        <Tile label="Received, invoice not in yet" value={naira(o.received_not_invoiced)} note="also owed once the supplier's bill comes" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Stock by store (at cost)</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Store</TableHead><TableHead className="text-right">Value</TableHead><TableHead className="text-right">Expired</TableHead></TableRow></TableHeader>
              <TableBody>
                {s.departments.map((d: any) => (
                  <TableRow key={d.department}>
                    <TableCell>{deptName(d.department)}</TableCell>
                    <TableCell className="text-right tabular-nums">{naira(d.value)}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">{d.expired_value ? naira(d.expired_value) : "-"}</TableCell>
                  </TableRow>
                ))}
                <TableRow><TableCell className="font-semibold">Total</TableCell><TableCell className="text-right font-semibold tabular-nums">{naira(s.total)}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{s.expired ? naira(s.expired) : "-"}</TableCell></TableRow>
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Owed to suppliers - largest first</CardTitle></CardHeader>
          <CardContent className="p-0">
            {o.suppliers.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Nothing owed.</p> : (
              <Table>
                <TableHeader><TableRow><TableHead>Supplier</TableHead><TableHead className="text-right">Owed</TableHead><TableHead className="text-right">Past due</TableHead></TableRow></TableHeader>
                <TableBody>
                  {o.suppliers.map((r: any) => (
                    <TableRow key={r.supplier}>
                      <TableCell>{r.supplier}</TableCell>
                      <TableCell className="text-right tabular-nums">{naira(r.owed)}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.overdue > 0 ? naira(r.overdue) : "-"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">
        Stock is the shelves at what they cost (the pharmacy's batches and the department stores). Owed is the suppliers' unpaid bills in the books
        (aged by due date). Consumables opened for units' own use this month: {naira(data.consumables_used_this_month)}.
      </p>
    </div>
  );
}

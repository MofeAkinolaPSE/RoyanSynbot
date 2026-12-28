/**
 * Awaiting payment (client, 28 Dec 2026): patients discharged from a bed before paying. The bed was freed for the next
 * admission; the bills stay as they are, and the patient stays on this list until what they owe is paid at the
 * cashier (or the bill is voided, waived or written off). Then they leave it by themselves.
 */
import { useQuery } from "@tanstack/react-query";
import { Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Mrn } from "@/components/shared/Mrn";
import { api } from "@/lib/api-client";

const naira = (n: number) => `₦${Number(n || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (v?: string) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

export function useAwaitingPayment() {
  return useQuery({ queryKey: ["wards-awaiting-payment"], queryFn: () => api.hospital.wards.awaitingPayment(), refetchInterval: 60_000 });
}

/** compact: on the IPD queue, shown only when someone is waiting. Otherwise (Wards & Beds tab) it says when nobody is. */
export function AwaitingPayment({ compact }: { compact?: boolean }) {
  const q = useAwaitingPayment();
  const rows = q.data?.patients ?? [];
  if (compact && !rows.length) return null;
  return (
    <Card className="border-amber-500/40 bg-amber-500/5" data-tour-id="wards-awaiting-payment">
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm">
        <Wallet className="h-4 w-4 text-amber-600" />
        <span className="font-semibold">Discharged, awaiting payment</span>
        <Badge variant="outline" className="border-amber-500/40 tabular-nums">{rows.length} · {naira(q.data?.total ?? 0)}</Badge>
        <span className="text-xs text-muted-foreground">Their beds are free. Each one leaves this list once the cashier takes the payment.</span>
      </div>
      {q.isLoading ? <p className="px-4 py-3 text-xs text-muted-foreground">Loading...</p>
        : !rows.length ? <p className="px-4 py-3 text-xs text-muted-foreground">Nobody: every discharged patient has paid.</p>
        : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Patient</TableHead><TableHead>Was in</TableHead><TableHead>Discharged</TableHead>
                <TableHead>By</TableHead><TableHead className="text-right">Still owed</TableHead><TableHead>Bills</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows.map((r: any) => (
                  <TableRow key={r.encounter_id}>
                    <TableCell className="text-xs"><div className="font-medium">{r.patient_name}</div><Mrn v={r.mrn} />{r.phone ? <span className="ml-1 text-muted-foreground">· {r.phone}</span> : null}</TableCell>
                    <TableCell className="text-xs">{[r.ward, r.bed_number && `bed ${r.bed_number}`].filter(Boolean).join(", ") || "-"}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{when(r.discharge_at ?? r.discharge_owing_at)}</TableCell>
                    <TableCell className="text-xs">{r.discharge_owing_by}<div className="text-muted-foreground">{r.discharge_owing_reason}</div></TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{naira(r.owed)}</TableCell>
                    <TableCell className="text-xs">
                      {r.bills.map((b: any) => (
                        <a key={b.bill_id} className="mr-2 font-mono underline" href={`#/hospital/billing?status=all&q=${encodeURIComponent(r.mrn ?? "")}`}>{b.bill_number}</a>
                      ))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
    </Card>
  );
}

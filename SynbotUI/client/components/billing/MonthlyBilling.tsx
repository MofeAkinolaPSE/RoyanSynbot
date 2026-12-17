/**
 * Monthly billing (client, 17 Dec 2026): patients who come in through the month on a running tab and pay one bill at the
 * end of it, the other way round from the patient card. Their list on Awaiting Generation, the tag beside their name, and
 * the front desk's line with what is on the tab.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Loader2, ReceiptText } from "lucide-react";
import { BillingWorkspacePanel } from "@/components/billing/BillingWorkspacePanel";
import { Mrn, cardOf } from "@/components/shared/Mrn";
import { Segmented } from "@/components/shared/Segmented";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString()}`;
const day = (t?: string | null) => (t ? new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");

export function MonthlyTag({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200", className)}>
      <CalendarClock className="h-3 w-3" /> Monthly billing
    </span>
  );
}

export const useMonthlyAccounts = (enabled = true) =>
  useQuery({ queryKey: ["monthly-accounts"], queryFn: () => api.hospital.billing.monthlyAccounts(), refetchInterval: 60_000, enabled });

/** Front desk: what is on this patient's tab, and what is still to pay on a bill already generated. */
export function MonthlyStrip({ patientId }: { patientId: number }) {
  const { data } = useQuery({ queryKey: ["monthly-accounts", patientId], queryFn: () => api.hospital.billing.monthlyAccounts(patientId) });
  const a = data?.accounts?.[0];
  if (!a) return null;
  return (
    <div className="rounded-md border border-indigo-300 bg-indigo-50 px-3 py-2 text-sm text-indigo-950 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-100">
      <p><b>Monthly billing.</b> Nothing to pay today: this visit goes on the tab, and the cashier makes one bill at the end of the month.</p>
      <p className="text-xs">On the tab now: <b className="tabular-nums">{naira(a.total)}</b>{a.visits > 0 && ` from ${a.visits} visit${a.visits === 1 ? "" : "s"} since ${day(a.since)}`}.
        {a.owed > 0 && <> Still to pay from earlier bills: <b className="tabular-nums">{naira(a.owed)}</b>.</>}</p>
    </div>
  );
}

export function MonthlyBilling({ term = "" }: { term?: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useMonthlyAccounts();
  const [everyone, setEveryone] = useState(false);
  const [open, setOpen] = useState<any | null>(null);
  const [bill, setBill] = useState<any | null>(null);
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  const all: any[] = (data?.accounts ?? []).filter((a: any) => {
    const t = `${a.patient_name} ${a.patient_mrn} ${cardOf(a.patient_mrn) ?? ""} ${a.phone ?? ""}`.toLowerCase();
    return words.every((w) => t.includes(w));
  });
  const rows = everyone || words.length ? all : all.filter((a) => a.items > 0);
  const quiet = all.length - rows.length;
  return (
    <div className="mt-4 space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><CalendarClock className="h-4 w-4" /> Monthly billing
        <span className="ml-auto font-normal text-muted-foreground">On the tabs: <b className="text-foreground tabular-nums">{naira(data?.total)}</b></span>
      </h3>
      <p className="text-xs text-muted-foreground">These patients are seen all month without paying. Everything from every visit gathers here. At the end of the month press <b>Generate the bill</b>: it becomes one bill in Bills, each item with its date, ready to pay.</p>
      <Card>
        <CardContent className="p-0">
          {isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            : rows.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{words.length ? `Nobody on monthly billing matches “${term}”.` : "Nothing on any tab yet."}</p> : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Patient</TableHead><TableHead>Visits</TableHead><TableHead className="max-sm:hidden">Since</TableHead>
                <TableHead className="text-right">On the tab</TableHead><TableHead className="text-right max-md:hidden">Earlier bills to pay</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {rows.map((a) => (
                  <TableRow key={a.patient_id} className="cursor-pointer" onClick={() => setOpen(a)}>
                    <TableCell><div className="text-sm font-medium">{a.patient_name}</div><div className="font-mono text-xs text-muted-foreground"><Mrn v={a.patient_mrn} /></div>
                      {a.in_bed && <div className="text-xs text-teal-700 dark:text-teal-300">In a bed now: {a.in_bed}</div>}</TableCell>
                    <TableCell className="text-sm tabular-nums">{a.visits || "—"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground max-sm:hidden">{a.since ? day(a.since) : `Last seen ${day(a.last_visit)}`}</TableCell>
                    <TableCell className="text-right"><div className="text-sm font-semibold tabular-nums">{naira(a.total)}</div>
                      <div className="text-xs text-muted-foreground">{a.items} item{a.items === 1 ? "" : "s"}{a.unpriced ? `, ${a.unpriced} without a price` : ""}</div></TableCell>
                    <TableCell className={cn("text-right text-sm tabular-nums max-md:hidden", a.owed > 0 ? "font-semibold text-red-700 dark:text-red-400" : "text-muted-foreground")}>{a.owed > 0 ? naira(a.owed) : "—"}</TableCell>
                    <TableCell className="w-[1%] whitespace-nowrap text-right">{a.items > 0 &&
                      <Button size="sm" className="gap-1.5" onClick={(e) => { e.stopPropagation(); setOpen(a); }}><ReceiptText className="h-3.5 w-3.5" /> Generate the bill</Button>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {(quiet > 0 || everyone) && !words.length && (
        <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setEveryone((v) => !v)}>
          {everyone ? "Show only those with something on the tab" : `${quiet} more on monthly billing, with nothing on the tab. Show them`}</button>
      )}
      {open && <TabDialog account={open} onClose={() => setOpen(null)} onMade={(bills) => {
        for (const k of ["monthly-accounts", "hospital-bills", "hospital-billing-stats"]) void qc.invalidateQueries({ queryKey: [k] });
        toast({ title: `${open.patient_name}: the month is on ${bills.length === 1 ? "bill" : "bills"} ${bills.map((b) => b.bill_number).join(", ")}`, description: "It is in Bills now, ready to pay." });
        setBill({ ...bills[0], patient_name: open.patient_name, patient_mrn: open.patient_mrn, payer_type: "private" });
        setOpen(null);
      }} />}
      {bill && <BillingWorkspacePanel bill={bill} receive onClose={() => setBill(null)} />}
    </div>
  );
}

/** The whole tab, visit by visit, read before the bill is generated. */
function TabDialog({ account: a, onClose, onMade }: { account: any; onClose: () => void; onMade: (bills: any[]) => void }) {
  const { toast } = useToast();
  const { data, isLoading } = useQuery({ queryKey: ["monthly-account", a.patient_id], queryFn: () => api.hospital.billing.monthlyAccount(a.patient_id), staleTime: 0 });
  const t = data ?? a;
  // bills made in the first days of a month are usually for the month before
  const now = new Date();
  const lastMonth = new Date(now.getFullYear(), now.getMonth(), 0);
  const both = t.earlier > 0 && t.earlier < t.total;
  const [pick, setPick] = useState<"all" | "earlier" | null>(null);
  const upto = both && (pick ?? (now.getDate() <= 10 ? "earlier" : "all")) === "earlier";
  const iso = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, "0")}-${String(lastMonth.getDate()).padStart(2, "0")}`;
  const make = useMutation({
    mutationFn: () => api.hospital.billing.generateMonthlyBill(a.patient_id, upto ? iso : undefined),
    onSuccess: (r: any) => onMade(r.bills),
    onError: (e: any) => toast({ title: "Could not generate the bill", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">{a.patient_name} <MonthlyTag /></DialogTitle>
          <DialogDescription><Mrn v={a.patient_mrn} />{a.in_bed ? ` · In a bed now (${a.in_bed}): that stay joins the tab when they go home` : ""}</DialogDescription>
        </DialogHeader>
        {isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
          : !t.detail?.length ? <p className="py-4 text-center text-sm text-muted-foreground">Nothing on the tab. Last seen {day(a.last_visit)}.</p> : (
          <div className="space-y-3 text-sm">
            {t.detail.map((v: any) => (
              <section key={v.encounter_id ?? v.at} className="rounded-md border">
                <p className="flex justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 font-semibold"><span>{day(v.at)} <span className="font-normal text-muted-foreground">· {v.seen_at}</span></span><span className="tabular-nums">{naira(v.total)}</span></p>
                <table className="w-full"><tbody>
                  {v.lines.map((l: any, i: number) => (
                    <tr key={i} className="border-t first:border-t-0"><td className="px-3 py-1">{l.description}{l.entity === "SCANCARE" && <span className="text-xs text-muted-foreground"> · Scancare</span>}</td>
                      <td className="whitespace-nowrap px-2 text-right text-xs tabular-nums text-muted-foreground">{l.quantity > 1 ? `${l.quantity} × ${naira(l.unit_price)}` : ""}</td>
                      <td className="whitespace-nowrap px-3 text-right tabular-nums">{l.unit_price > 0 ? naira(l.total) : <span className="text-amber-700">no price</span>}</td></tr>
                  ))}
                </tbody></table>
              </section>
            ))}
            {both && <Segmented size="sm" label="What to bill" value={upto ? "earlier" : "all"} onChange={setPick}
              options={[{ value: "earlier", label: `Up to ${day(lastMonth.toISOString())}: ${naira(t.earlier)}` }, { value: "all", label: `Everything so far: ${naira(t.total)}` }]} />}
          </div>
        )}
        <DialogFooter className="items-center gap-2">
          {t.owed > 0 && <span className="mr-auto text-sm text-red-700 dark:text-red-400">{naira(t.owed)} still to pay on earlier bills</span>}
          <Button variant="outline" onClick={onClose}>Close</Button>
          {t.items > 0 && <Button className="gap-1.5" disabled={make.isPending || isLoading} onClick={() => make.mutate()}>
            {make.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />} Generate the bill: {naira(upto ? t.earlier : t.total)}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

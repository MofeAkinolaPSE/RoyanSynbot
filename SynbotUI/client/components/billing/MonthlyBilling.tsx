/**
 * Monthly billing (client, 17 Dec 2026): patients who come in through the month on a running tab and pay one bill at the
 * end of it, the other way round from the patient card. Their page in Billing, the tag beside their name, and the front
 * desk's line with what is on the tab.
 */
import { useEffect, useState } from "react";
import { CompanyTag } from "@/lib/identity";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banknote, CalendarClock, Loader2, ReceiptText, Users } from "lucide-react";
import { BillingWorkspacePanel } from "@/components/billing/BillingWorkspacePanel";
import { Mrn, cardOf } from "@/components/shared/Mrn";
import { Segmented } from "@/components/shared/Segmented";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PANEL_WIDTH } from "@/components/shared/panel-shared";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { KpiStrip } from "@/components/workspace/KpiStrip";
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

/** Billing > Monthly billing (client, 18 Dec 2026): the figures, everyone on it, and a side panel with each one's account. */
export function MonthlyBilling({ term = "", openPatient }: { term?: string; openPatient?: number | null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useMonthlyAccounts();
  const [show, setShow] = useState<"tab" | "owing" | "all">("tab");
  const [open, setOpen] = useState<any | null>(null);
  const [bill, setBill] = useState<{ bill: any; receive: boolean } | null>(null);
  const everyone: any[] = data?.accounts ?? [];
  useEffect(() => { if (openPatient && data) { const a = data.accounts.find((x: any) => Number(x.patient_id) === Number(openPatient)); if (a) setOpen(a); } }, [openPatient, !!data]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  const all = everyone.filter((a) => {
    const t = `${a.patient_name} ${a.patient_mrn} ${cardOf(a.patient_mrn) ?? ""} ${a.phone ?? ""}`.toLowerCase();
    return words.every((w) => t.includes(w));
  });
  const owing = all.filter((a) => a.owed > 0), onTab = all.filter((a) => a.items > 0);
  const rows = words.length || show === "all" ? all : show === "owing" ? owing : onTab;
  const refresh = () => { for (const k of ["monthly-accounts", "monthly-account", "hospital-bills", "hospital-billing-stats"]) void qc.invalidateQueries({ queryKey: [k] }); };
  return (
    <div className="mt-4 space-y-4">
      <KpiStrip items={[
        { label: "On the tabs, not billed yet", value: naira(data?.total), icon: CalendarClock, sub: `${data?.waiting ?? 0} patient${data?.waiting === 1 ? "" : "s"}` },
        { label: "Billed, still to pay", value: naira(data?.owed), icon: ReceiptText, tone: (data?.owed ?? 0) > 0 ? "danger" : "default", sub: `${everyone.filter((a) => a.owed > 0).length} patient${everyone.filter((a) => a.owed > 0).length === 1 ? "" : "s"}` },
        { label: "Paid this month", value: naira(data?.paid_this_month), icon: Banknote, tone: "success", sub: `${data?.bills_this_month ?? 0} monthly bill${data?.bills_this_month === 1 ? "" : "s"} made` },
        { label: "On monthly billing", value: data?.count ?? 0, icon: Users, sub: "patients in all" },
      ]} />
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Who to show" value={show} onChange={setShow} options={[
          { value: "tab", label: "Something on the tab", count: onTab.length }, { value: "owing", label: "Still to pay", count: owing.length }, { value: "all", label: "Everyone", count: all.length }]} />
        <p className="text-xs text-muted-foreground">Seen all month without paying. Press a patient to see what each visit ran up, then make one bill for the month.</p>
      </div>
      <Card>
        <CardContent className="p-0">
          {isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            : rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{words.length ? `Nobody on monthly billing matches “${term}”.` : show === "owing" ? "Nobody owes on an earlier bill." : "Nothing on any tab yet. Choose Everyone to see all the patients on monthly billing."}</p> : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Patient</TableHead><TableHead>Visits</TableHead><TableHead className="max-sm:hidden">Since</TableHead>
                <TableHead className="text-right">On the tab</TableHead><TableHead className="text-right max-md:hidden">Billed, to pay</TableHead><TableHead />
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
                    <TableCell className="w-[1%] whitespace-nowrap text-right"><Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setOpen(a); }}>Open</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {open && <AccountPanel account={open} onClose={() => setOpen(null)} onBill={(b, receive) => setBill({ bill: { ...b, patient_id: open.patient_id, patient_name: open.patient_name, patient_mrn: open.patient_mrn, payer_type: "private" }, receive })}
        onMade={(bills) => {
          refresh();
          toast({ title: `${open.patient_name}: the month is on ${bills.length === 1 ? "bill" : "bills"} ${bills.map((b) => b.bill_number).join(", ")}`, description: "Ready to print, or to pay." });
        }} />}
      {bill && <BillingWorkspacePanel bill={bill.bill} receive={bill.receive} onClose={() => { setBill(null); refresh(); }} />}
    </div>
  );
}

const PAID_BY: Record<string, string> = { cash: "Cash", pos: "POS", card: "POS", transfer: "Transfer", cheque: "Cheque", wallet: "Patient card" };

/** One patient's account: what is on the tab visit by visit, the bills made from it, and what they have paid. */
function AccountPanel({ account: a, onClose, onMade, onBill }: { account: any; onClose: () => void; onMade: (bills: any[]) => void; onBill: (bill: any, receive: boolean) => void }) {
  const { toast } = useToast();
  const { data, isLoading } = useQuery({ queryKey: ["monthly-account", a.patient_id], queryFn: () => api.hospital.billing.monthlyAccount(a.patient_id), staleTime: 0 });
  const t = data ?? a;
  const bills: any[] = (t.bills ?? []).filter((b: any) => !b.on_tab), payments: any[] = t.payments ?? [];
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
  const head = "mb-1.5 text-sm font-semibold";
  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className={cn(PANEL_WIDTH.default, "flex flex-col overflow-hidden p-0")}>
        <SheetHeader className="shrink-0 border-b px-5 pb-3 pt-5 text-left">
          <SheetTitle className="flex flex-wrap items-center gap-2">{a.patient_name} <MonthlyTag /></SheetTitle>
          <SheetDescription><Mrn v={a.patient_mrn} />{a.phone ? ` · ${a.phone}` : ""} · Last seen {day(a.last_visit)}{a.in_bed ? ` · In a bed now (${a.in_bed}): that stay joins the tab when they go home` : ""}</SheetDescription>
          <dl className="grid grid-cols-3 gap-2 pt-2 text-sm">
            {[["On the tab", t.total, ""], ["Billed, to pay", t.owed, t.owed > 0 ? "text-red-700 dark:text-red-400" : ""], ["Last payment", payments[0]?.amount, "text-green-700 dark:text-green-400"]].map(([l, v, cls]) => (
              <div key={l as string} className="rounded-md border px-3 py-2"><dt className="text-xs text-muted-foreground">{l}</dt><dd className={cn("text-base font-semibold tabular-nums", cls as string)}>{v == null ? "None yet" : naira(v)}</dd>
                {l === "Last payment" && payments[0] && <dd className="text-xs text-muted-foreground">{day(payments[0].received_at)}</dd>}</div>
            ))}
          </dl>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
          {isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div> : <>
            <section>
              <h3 className={head}>On the tab, visit by visit</h3>
              {!t.detail?.length ? <p className="text-muted-foreground">Nothing since the last bill.</p> : (
                <div className="space-y-2">
                  {t.detail.map((v: any) => (
                    <div key={v.encounter_id ?? v.at} className="rounded-md border">
                      <p className="flex justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 font-semibold"><span>{day(v.at)} <span className="font-normal text-muted-foreground">· {v.seen_at}</span></span><span className="tabular-nums">{naira(v.total)}</span></p>
                      <table className="w-full"><tbody>
                        {v.lines.map((l: any, i: number) => (
                          <tr key={i} className="border-t first:border-t-0"><td className="px-3 py-1">{l.description}<CompanyTag code={l.entity}>{(n) => <span className="text-xs text-muted-foreground"> · {n}</span>}</CompanyTag></td>
                            <td className="whitespace-nowrap px-2 text-right text-xs tabular-nums text-muted-foreground">{l.quantity > 1 ? `${l.quantity} × ${naira(l.unit_price)}` : ""}</td>
                            <td className="whitespace-nowrap px-3 text-right tabular-nums">{l.unit_price > 0 ? naira(l.total) : <span className="text-amber-700">no price</span>}</td></tr>
                        ))}
                      </tbody></table>
                    </div>
                  ))}
                  {both && <Segmented size="sm" label="What to bill" value={upto ? "earlier" : "all"} onChange={setPick}
                    options={[{ value: "earlier", label: `Up to ${day(lastMonth.toISOString())}: ${naira(t.earlier)}` }, { value: "all", label: `Everything so far: ${naira(t.total)}` }]} />}
                </div>
              )}
            </section>
            <section>
              <h3 className={head}>Bills</h3>
              {!bills.length ? <p className="text-muted-foreground">No bill has been made for this patient yet.</p> : (
                <ul className="divide-y rounded-md border">
                  {bills.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onBill(b, false)}>
                        <span className="font-medium text-primary underline underline-offset-2">{b.bill_number}</span>
                        <span className="block text-xs text-muted-foreground">{day(b.billed_at)} · {b.monthly_bill_at ? (b.notes ?? "Monthly bill") : `${b.items} item${b.items === 1 ? "" : "s"}`}<CompanyTag code={b.entity} /></span>
                      </button>
                      <span className="text-right tabular-nums"><span className="font-semibold">{naira(b.due)}</span>
                        <span className={cn("block text-xs", b.owing > 0 ? "font-medium text-red-700 dark:text-red-400" : "text-green-700 dark:text-green-400")}>{b.owing > 0 ? `${naira(b.owing)} to pay` : "Paid"}</span></span>
                      <span className="flex gap-1">
                        {b.owing > 0 && <Button size="sm" className="h-7 px-2 text-xs" onClick={() => onBill(b, true)}>Receive</Button>}
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice`, "_blank")}>Invoice</Button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section>
              <h3 className={head}>Payments</h3>
              {!payments.length ? <p className="text-muted-foreground">No payment yet.</p> : (
                <ul className="divide-y rounded-md border">
                  {payments.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 px-3 py-1.5">
                      <span className="min-w-0 flex-1">{day(p.received_at)} · {PAID_BY[p.method] ?? p.method}<span className="block text-xs text-muted-foreground">{p.bill_number ? `For ${p.bill_number}` : ""}</span></span>
                      <span className="font-semibold tabular-nums">{naira(p.amount)}</span>
                      {p.billing_id && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${p.billing_id}/invoice?receipt=${p.id}`, "_blank")}>Receipt</Button>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>}
        </div>
        {t.items > 0 && <div className="shrink-0 border-t px-5 py-3">
          <Button className="w-full gap-1.5" disabled={make.isPending || isLoading} onClick={() => make.mutate()}>
            {make.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />} Generate the bill: {naira(upto ? t.earlier : t.total)}</Button>
          <p className="mt-1.5 text-center text-xs text-muted-foreground">All the visits above become one bill and one invoice, each item with its date.</p>
        </div>}
      </SheetContent>
    </Sheet>
  );
}

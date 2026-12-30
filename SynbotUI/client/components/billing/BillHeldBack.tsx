/**
 * What the patient has not paid for yet, on the bill's Detail tab (client, 30 Dec 2026). A private patient pays for some
 * of the items and comes back later for the rest: what was unticked is not deleted, it waits on the visit and is not
 * given (lab, pharmacy) until it is paid. When the patient comes back, the cashier opens the old bill, ticks what they
 * are paying for now and bills it: on a bill nothing was paid on yet it goes back on the same bill; on a bill already
 * paid (or part paid) it is billed as an add-on to it, so the bill shows only what is still to pay, and the receipts
 * already given stay as they are.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Link2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionLabel } from "@/components/shared/panel-shared";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { naira } from "@/components/billing/billing-shared";

interface Props {
  bill: any;
  items: any[];
  /** nothing was paid on the bill yet: what is ticked goes back on it */
  editable: boolean;
  /** an admitted patient: the nights and nursing are on the running bill, not here */
  stay: boolean;
  /** open a bill; pay = on its Payments tab */
  onOpen: (billId: string, pay?: boolean) => void;
}

const key = (a: any) => `${a.source}|${a.source_id}`;
const amount = (a: any) => Math.round((Number(a.quantity) || 1) * (Number(a.unit_price) || 0) * 100) / 100;

export function BillHeldBack({ bill, items, editable, stay, onOpen }: Props) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [ticked, setTicked] = useState<string[]>([]);
  const live = !!bill?.id && !!bill.encounter_id && bill.status !== "void" && !stay;

  const { data } = useQuery({
    queryKey: ["bill-addable", String(bill?.id)],
    queryFn: () => api.hospital.billing.billAddable(bill.id),
    enabled: live,
  });
  // what was unticked or not yet billed first; what was taken off and not charged after it
  const waiting = useMemo(() => {
    const xs = (data?.items ?? []).filter((a: any) => a.source && a.source_id != null);
    return [...xs.filter((a: any) => !a.left_off), ...xs.filter((a: any) => a.left_off)];
  }, [data]);
  const chosen = waiting.filter((a: any) => ticked.includes(key(a)));
  const total = chosen.reduce((s: number, a: any) => s + amount(a), 0);

  const bill_them = useMutation({
    mutationFn: async () => {
      if (editable) {
        const res = await api.hospital.billing.reviseBill(bill.id, {
          keep: Object.fromEntries(items.map((i: any) => [i.id, Number(i.quantity) || 1])),
          add: chosen.map((a: any) => { const { priced, matched, ...raw } = a; return { ...raw, own_price: false }; }),
          leave_off: false,
          reason: "the patient came back to pay for it",
        });
        return { id: String(res.bill?.id ?? ""), number: res.bill?.bill_number, same: true };
      }
      const res = await api.hospital.billing.billAddOn(bill.id, chosen.map((a: any) => ({ source: String(a.source), source_id: String(a.source_id) })));
      return { id: String(res.bill?.id ?? ""), number: res.bill?.bill_number, same: false };
    },
    onSuccess: (r) => {
      toast({ title: r.same ? `Put back on the bill: ${r.number ?? ""}` : `Added to ${bill.bill_number}: ${r.number ?? ""}`,
              description: `${naira(total)} to pay now. When it is paid, it goes to the lab or the pharmacy.` });
      setTicked([]);
      void qc.invalidateQueries({ queryKey: ["bill-addable"] });
      if (r.id) onOpen(r.id, true);
    },
    onError: (e: any) => toast({ title: "Could not bill it", description: e?.message, variant: "destructive" }),
  });

  const addOns: any[] = bill?.add_ons ?? [];
  const addedTo = bill?.added_to;
  if (!live && !addOns.length && !addedTo) return null;
  if (!waiting.length && !addOns.length && !addedTo) return null;

  return (
    <section className="space-y-2" data-tour-id="bill-held-back">
      {addedTo && (
        <p className="flex items-center gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
          <Link2 className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span>Added to bill <button type="button" className="font-semibold text-primary hover:underline" onClick={() => onOpen(String(addedTo.id))}>{addedTo.bill_number}</button>: paid for when the patient came back.</span>
        </p>
      )}

      {addOns.length > 0 && (
        <div className="space-y-1">
          <SectionLabel icon={<Link2 className="h-3.5 w-3.5" />} label="Added to this bill later" />
          <div className="divide-y rounded-md border text-sm">
            {addOns.map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                <span className="min-w-0">
                  <button type="button" className="font-medium text-primary hover:underline" onClick={() => onOpen(String(a.id))}>{a.bill_number}</button>
                  <span className="block truncate text-xs text-muted-foreground" title={a.lines}>{a.lines}</span>
                </span>
                {Number(a.to_pay) > 0 ? (
                  <Button size="sm" className="h-7 shrink-0 text-xs" onClick={() => onOpen(String(a.id), true)}>Take {naira(a.to_pay)}</Button>
                ) : (
                  <span className="shrink-0 text-xs font-medium text-emerald-700 dark:text-emerald-400">{a.status === "waived" ? "waived" : `paid ${naira(a.paid ?? a.total)}`}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {live && waiting.length > 0 && (
        <div className="space-y-1.5">
          <SectionLabel icon={<Clock className="h-3.5 w-3.5" />} label="Not paid for yet" />
          <div className="rounded-md border border-amber-500/40 text-sm">
            <p className="border-b bg-amber-500/10 px-3 py-1.5 text-xs text-muted-foreground">
              On this visit, on no bill: not given until paid. Tick what the patient is paying for now.
            </p>
            {waiting.map((a: any) => {
              const on = ticked.includes(key(a));
              return (
                <label key={key(a) + (a.left_off ? ":off" : "")} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-muted">
                  <input type="checkbox" checked={on} onChange={() => setTicked((t) => (on ? t.filter((x) => x !== key(a)) : [...t, key(a)]))} />
                  <span className={cn("min-w-0 flex-1 truncate", !on && "text-muted-foreground")}>
                    {a.description}{Number(a.quantity) > 1 ? ` × ${Number(a.quantity)}` : ""}
                    {a.left_off && <span className="text-xs text-amber-700 dark:text-amber-400"> · taken off before, not charged</span>}
                  </span>
                  <span className={cn("tabular-nums", !on && "text-muted-foreground")}>{Number(a.unit_price) > 0 ? naira(amount(a)) : "no price"}</span>
                </label>
              );
            })}
          </div>
          <Button size="sm" className="w-full gap-1.5" disabled={!chosen.length || bill_them.isPending} onClick={() => bill_them.mutate()}>
            {bill_them.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {chosen.length ? `${editable ? "Put on this bill" : "Add to this bill"}: ${naira(total)} to pay` : "Tick what is paid for now"}
          </Button>
        </div>
      )}
    </section>
  );
}

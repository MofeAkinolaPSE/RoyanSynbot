/**
 * Each charge on the bill panel opens to its lines (client, 31 Dec 2026). The stay's lab charges read ₦198,000, and nobody
 * could see that ₦193,000 of it was paid at OPD before the admission. Lab, Pharmacy, Bed and the rest now open to every test
 * and drug on this bill, and below them the same kind of lines on the stay's other bills: paid at OPD before the admission,
 * paid, or still owed. Edit bill changes this bill's lines; a line on another bill opens that bill.
 */
import { useState } from "react";
import { ChevronDown, ChevronRight, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { naira } from "@/components/billing/billing-shared";
import { cn } from "@/lib/utils";

export type ChargeKey = "consultation" | "lab" | "pharmacy" | "ward" | "procedure" | "other";
const NAMED: ChargeKey[] = ["consultation", "lab", "pharmacy", "ward", "procedure"];

/** Which charge a line is under: the panel's rows (other = everything without a row of its own). */
export function chargeOf(category?: string | null): ChargeKey {
  const c = String(category || "misc").toLowerCase();
  return (NAMED as string[]).includes(c) ? (c as ChargeKey) : "other";
}

const amountOf = (l: any) => Number(l.patient_amount ?? 0) + Number(l.covered_amount ?? 0) || Number(l.quantity ?? 1) * Number(l.unit_price ?? 0);

/** This bill's lines and the stay's other lines under one charge, with what was paid already of the others. */
export function chargeLines(key: ChargeKey, items: any[], stayLines: any[]) {
  const mine = items.filter((l) => chargeOf(l.category) === key);
  const others = stayLines.filter((l) => chargeOf(l.category) === key);
  const sum = (list: any[]) => list.reduce((t, l) => t + amountOf(l), 0);
  return {
    mine, others,
    beforeAdmission: sum(others.filter((l) => l.paid_before_admission)),
    paidElsewhere: sum(others.filter((l) => l.paid && !l.paid_before_admission)),
    owedElsewhere: sum(others.filter((l) => !l.paid)),
  };
}

export function ChargeRow({ label, chargeKey, amount, items, stayLines, onEdit, onOpenBill }: {
  label: string; chargeKey: ChargeKey; amount?: number | null; items: any[]; stayLines: any[];
  onEdit?: () => void; onOpenBill?: (billId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const g = chargeLines(chargeKey, items, stayLines);
  if (!amount && !g.mine.length && !g.others.length) return null;
  const note = [g.beforeAdmission > 0 && `${naira(g.beforeAdmission)} paid at OPD before admission`,
                g.paidElsewhere > 0 && `${naira(g.paidElsewhere)} paid on other bills`,
                g.owedElsewhere > 0 && `${naira(g.owedElsewhere)} owed on other bills`].filter(Boolean).join(" · ");
  return (
    <div className="border-b border-dashed last:border-0" data-tour-id={`bill-charge-${chargeKey}`}>
      <button type="button" className="flex w-full items-start justify-between gap-2 py-1.5 text-left text-sm hover:bg-muted/40" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="flex min-w-0 items-start gap-1 text-muted-foreground">
          {open ? <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
          <span>{label}{g.mine.length > 0 && <span className="ml-1 text-xs">({g.mine.length})</span>}
            {note && <span className="block text-xs text-emerald-700 dark:text-emerald-400">{note}</span>}</span>
        </span>
        <span className="shrink-0 tabular-nums">{amount ? naira(amount) : "—"}</span>
      </button>
      {open && (
        <div className="mb-2 ml-5 space-y-2 text-xs">
          {g.mine.length > 0 ? (
            <ul className="space-y-0.5">
              {g.mine.map((l, i) => (
                <li key={l.id ?? i} className="flex justify-between gap-3">
                  <span className="min-w-0">{l.description} <span className="text-muted-foreground">{Number(l.quantity ?? 1)} × {naira(l.unit_price)}</span>
                    {Number(l.covered_amount) > 0 && <span className="text-muted-foreground"> · HMO {naira(l.covered_amount)}</span>}</span>
                  <span className="shrink-0 tabular-nums">{naira(amountOf(l))}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-muted-foreground">Nothing of this on this bill.</p>}
          {onEdit && g.mine.length > 0 && (
            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={onEdit}><Pencil className="h-3 w-3" /> Edit these lines</Button>
          )}
          {g.others.length > 0 && (
            <div className="rounded-md border bg-muted/30 px-2 py-1.5">
              <p className="mb-1 font-semibold">On the stay's other bills</p>
              <ul className="space-y-1">
                {g.others.map((l, i) => (
                  <li key={l.id ?? i} className="flex justify-between gap-3">
                    <span className="min-w-0">{l.description} <span className="text-muted-foreground">{Number(l.quantity ?? 1)} × {naira(l.unit_price)}</span>
                      <span className="block">
                        <span className={cn("font-medium", l.paid ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>
                          {l.paid_before_admission ? "Paid at OPD before admission" : l.paid ? "Paid" : `Owed ${naira(l.bill_owed)} on that bill`}</span>
                        {" · "}{onOpenBill
                          ? <button type="button" className="font-mono text-primary underline" onClick={() => onOpenBill(Number(l.bill_id))}>{l.bill_number}</button>
                          : <span className="font-mono">{l.bill_number}</span>}
                      </span></span>
                    <span className="shrink-0 tabular-nums">{naira(amountOf(l))}</span>
                  </li>
                ))}
              </ul>
              {g.beforeAdmission > 0 && <p className="mt-1 text-muted-foreground">Paid at OPD before the admission: not in this bill and not on the stay invoice's charges. It prints apart, under Paid at OPD before admission.</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

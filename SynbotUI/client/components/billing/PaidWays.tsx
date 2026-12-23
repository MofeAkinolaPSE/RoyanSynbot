/**
 * One payment made in more than one way: part cash, part POS or transfer (Scancare, 21 Dec 2026). The cashier types every
 * part but the last, which is the rest, so the parts always add up to what is being paid.
 */
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PAYMENT_METHOD_LABELS } from "@/components/billing/billing-shared";

export interface PaidWay { payment_method: string; amount: string; reference: string }
export const NO_WAY: PaidWay = { payment_method: "", amount: "", reference: "" };
const kobo = (n: number) => Math.round(n * 100) / 100;

/** The parts as they are sent: the last one is what the others leave. */
export function withRest(ways: PaidWay[], total: number) {
  const typed = ways.slice(0, -1).reduce((n, w) => n + (Number(w.amount) || 0), 0);
  return ways.map((w, i) => ({
    payment_method: w.payment_method, reference: w.reference.trim(),
    amount: kobo(i === ways.length - 1 ? total - typed : Number(w.amount) || 0),
  }));
}

/** What still stops the payment, in the cashier's words; "" when it can be received. */
export function waysProblem(ways: PaidWay[], total: number, onCard: number): string {
  const parts = withRest(ways, total);
  if (parts.some((p) => !p.payment_method)) return "Choose how each part was paid";
  if (parts.some((p) => p.payment_method === "cheque" && !p.reference)) return "Write the cheque number (and the bank) in its reference";
  if (parts.slice(0, -1).some((p) => !(p.amount > 0))) return "Type the amount of each part";
  if (!(parts[parts.length - 1].amount > 0)) return "The parts leave nothing for the last line";
  const card = parts.filter((p) => p.payment_method === "wallet");
  if (card.length > 1) return "Put the patient card on one line only";
  if (card.length && card[0].amount > onCard + 0.001) return `Only ₦${onCard.toLocaleString("en-NG")} is on the card`;
  return "";
}

export function PaidWays({ ways, onChange, total, card, wrong }: {
  ways: PaidWay[]; onChange: (w: PaidWay[] | null) => void; total: number; card: boolean; wrong: string;
}) {
  const parts = withRest(ways, total);
  const last = ways.length - 1;
  const set = (i: number, p: Partial<PaidWay>) => onChange(ways.map((w, k) => (k === i ? { ...w, ...p } : w)));
  return (
    <div className="space-y-2 rounded-md border px-3 py-2" data-tour-id="billing-paid-ways">
      <div className="flex items-center justify-between">
        <Label>Paid in more than one way</Label>
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onChange(null)}>One way only</Button>
      </div>
      {ways.map((w, i) => (
        <div key={i} className="flex items-center gap-2">
          <select aria-label={`Way ${i + 1}`} value={w.payment_method} onChange={(e) => set(i, { payment_method: e.target.value })}
            className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm">
            <option value="">Choose…</option>
            {["cash", "pos", "transfer", "cheque", "card", ...(card ? ["wallet"] : [])].map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
          </select>
          {i === last
            ? <span className="w-28 text-right text-sm font-semibold tabular-nums" title="The rest of the payment">₦{Math.max(parts[i].amount, 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}</span>
            : <Input type="number" min="0" aria-label={`Amount ${i + 1}`} placeholder="Amount" className="h-9 w-28 text-right" value={w.amount}
                onChange={(e) => set(i, { amount: e.target.value })} />}
          <Input aria-label={`Reference ${i + 1}`} placeholder={w.payment_method === "cheque" ? "Cheque no. · bank" : "Reference"} className="h-9 w-28" value={w.reference} onChange={(e) => set(i, { reference: e.target.value })} />
          {ways.length > 2 && (
            <button type="button" aria-label={`Take line ${i + 1} off`} className="text-muted-foreground hover:text-foreground"
              onClick={() => onChange(ways.filter((_, k) => k !== i))}><X className="h-4 w-4" /></button>
          )}
        </div>
      ))}
      <div className="flex items-center justify-between gap-2 text-xs">
        {ways.length < 4 ? (
          <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs"
            onClick={() => onChange([...ways.slice(0, -1), NO_WAY, ways[last]])}><Plus className="h-3.5 w-3.5" /> Another way</Button>
        ) : <span />}
        <span className={wrong ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}>{wrong || "The last line is the rest"}</span>
      </div>
    </div>
  );
}

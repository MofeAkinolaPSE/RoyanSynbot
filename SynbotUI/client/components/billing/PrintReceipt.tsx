import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { naira } from "@/components/billing/billing-shared";
import { cn } from "@/lib/utils";

/** The receipt of one payment, printed again as often as the cashier needs (client, 22 Dec 2026). `latest`: the last one. */
export const receiptUrl = (billId: any, paymentId: any = "latest") => `#/hospital/billing/${billId}/invoice?receipt=${paymentId}`;

/** Receipts that still stand (not voided), the latest first; a part-cash part-POS payment prints as one receipt. */
export function receiptsToPrint(payments: any[]): any[] {
  const standing = (payments ?? []).filter((p) => (p.status ?? "posted") !== "void" && String(p.status ?? "").toUpperCase() !== "VOID");
  const seen = new Set<string>();
  return standing
    .slice()
    .sort((a, b) => new Date(b.received_at ?? 0).getTime() - new Date(a.received_at ?? 0).getTime() || Number(b.id) - Number(a.id))
    .filter((p) => { const k = p.paid_with ? `w${p.paid_with}` : `p${p.id}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Print receipt: one payment opens its receipt; several let the cashier choose which. Nothing when nothing was paid. */
export function PrintReceipt({ billId, payments, className, size = "sm" }: { billId: any; payments: any[]; className?: string; size?: "sm" | "xs" }) {
  const list = receiptsToPrint(payments);
  if (!list.length) return null;
  const cls = cn(size === "xs" ? "h-7 gap-1 text-xs" : "gap-1.5", className);
  const open = (id: any) => window.open(receiptUrl(billId, id), "_blank");
  if (list.length === 1) {
    return (
      <Button size="sm" variant="outline" className={cls} data-tour-id="print-receipt" onClick={() => open(list[0].id)}>
        <Printer className={size === "xs" ? "h-3 w-3" : "h-3.5 w-3.5"} /> Print receipt
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className={cls} data-tour-id="print-receipt">
          <Printer className={size === "xs" ? "h-3 w-3" : "h-3.5 w-3.5"} /> Print receipt ({list.length})
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {list.map((p) => (
          <DropdownMenuItem key={p.id} onClick={() => open(p.id)}>
            {p.receipt_number ?? `#${p.id}`} · {naira(p.amount)}
            {p.received_at ? ` · ${new Date(p.received_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Walkthrough, 9 Dec 2026 (part payment): what a patient still owes from earlier bills - part-paid, or released by
 * the cashier so they could go ahead - shown wherever the patient comes back: the front desk, the cashier's bill.
 */
import { useQuery } from "@tanstack/react-query";
import { CompanyTag } from "@/lib/identity";
import { AlertTriangle } from "lucide-react";
import { api } from "@/lib/api-client";

const naira = (n: number) => `₦${Number(n || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function OwedBanner({ patientId, excludeBillId, label = "Still owing from earlier bills", onOpenBill }: {
  patientId?: number | string | null; excludeBillId?: number | string | null; label?: string;
  onOpenBill?: (billId: number) => void;
}) {
  const q = useQuery({
    queryKey: ["patient-owed", String(patientId ?? ""), String(excludeBillId ?? "")],
    queryFn: () => api.hospital.billing.patientOwed(patientId!, excludeBillId ?? undefined),
    enabled: !!patientId,
    staleTime: 30_000,
  });
  const bills: any[] = q.data?.bills ?? [];
  if (!bills.length) return null;
  return (
    <div className="rounded-md border-2 border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm">
      <p className="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
        <AlertTriangle className="h-4 w-4" /> {label}: {naira(q.data.total)}
      </p>
      <ul className="mt-1 space-y-0.5 text-xs text-amber-900/80 dark:text-amber-200/80">
        {bills.map((b) => (
          <li key={b.id}>
            {onOpenBill
              ? <button type="button" className="font-mono underline" onClick={() => onOpenBill(b.id)}>{b.bill_number}</button>
              : <span className="font-mono">{b.bill_number}</span>}
            {" "}· {new Date(b.billed_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
            <CompanyTag code={b.company} /> · {naira(b.owed)} owing{b.status === "partial" ? " (part paid)" : ""}{b.left_owing ? " · went home owing" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Hourglass, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { askConfirm, askText } from "@/lib/ask";

/** Pay after care (client, 24 Dec 2026): a private patient pays for everything once all the care is given. Only the
 *  cashier turns it on; the lab, pharmacy, scans and doctor then serve the patient without sending them to the till. */
export function PayAfterCareTag({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded border border-violet-400/60 bg-violet-50 px-1.5 py-0.5 text-xs font-medium text-violet-800 dark:bg-violet-950/30 dark:text-violet-300 ${className}`}
      title="The cashier agreed this patient pays for everything after all the care is given. Serve them; they pay before leaving.">
      <Hourglass className="h-3 w-3" /> Pays after care
    </span>
  );
}

const TILL = ["cashier", "finance", "admin", "management"];

/** The cashier's switch on a bill of the visit. Shown for an open private outpatient visit, to the till's roles only. */
export function PayAfterCareButton({ encounterId, on, onDone }: { encounterId: number | string; on: boolean; onDone?: () => void }) {
  const { roles } = useAuth() as any;
  const { toast } = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (!(roles ?? []).some((r: string) => TILL.includes(r))) return null;
  const change = async () => {
    let reason: string | null | undefined;
    if (!on) {
      reason = await askText("Let this patient pay after care?\nThe lab, pharmacy, scans and the doctor serve them without waiting for payment. Every bill stays open, and the visit cannot close until it is paid. Say why.", "Agreed with the patient");
      if (!reason || !reason.trim()) return;
    } else if (!(await askConfirm("Back to paying at each step? Services not yet given wait for payment again."))) return;
    setBusy(true);
    try {
      await api.hospital.billing.payAfterCare(encounterId, !on, reason?.trim());
      toast({ title: on ? "Pays at each step again" : "Pays after care", description: on ? undefined : "Services go ahead; the patient pays everything before leaving." });
      for (const k of ["billing-panel-detail", "hospital-bills", "hospital-unbilled-encounters", "clinical-queue"]) void qc.invalidateQueries({ queryKey: [k] });
      onDone?.();
    } catch (e: any) {
      toast({ title: "Not changed", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="outline" className="h-7 gap-1 border-violet-400/60 text-xs text-violet-800 dark:text-violet-300" disabled={busy} onClick={() => void change()}
      data-tour-id="billing-pay-after-care" title={on ? "Back to paying before each service" : "The patient pays for everything after all the care is given"}>
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Hourglass className="h-3 w-3" />} {on ? "Pay at each step again" : "Pays after care"}
    </Button>
  );
}

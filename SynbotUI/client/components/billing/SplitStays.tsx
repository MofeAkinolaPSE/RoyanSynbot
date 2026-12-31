/**
 * Ward stays billed in pieces (client, 31 Dec 2026). A ward patient had a bill per meal and per drug, each on another
 * visit or on none, beside the stay bill: the stay invoice was short and nobody could see the balance. New bills now go
 * on the stay by themselves; these are what is left from before (or a bill paid in part, which cannot move). The
 * cashier's Billing page lists them until each is on its stay bill, and the books' close checklist warns about them.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Layers, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { naira } from "@/components/billing/billing-shared";

export function SplitStays({ onFind }: { onFind: (q: string) => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["split-stays"], queryFn: () => api.hospital.billing.splitStays(), staleTime: 60_000, retry: false });
  const go = useMutation({
    mutationFn: (stay: number) => api.hospital.billing.gatherStay(stay),
    onSuccess: (r: any) => {
      toast({ title: `${r.voided?.length ?? 0} bill${r.voided?.length === 1 ? "" : "s"} brought onto the stay`,
        description: r.bill ? `One bill for the stay: ${r.bill.bill_number}.` : undefined });
      qc.invalidateQueries({ queryKey: ["split-stays"] });
      qc.invalidateQueries({ queryKey: ["hospital-bills"] });
    },
    onError: (e: any) => toast({ title: "Could not bring the bills onto the stay", description: e?.message, variant: "destructive" }),
  });
  const stays: any[] = data?.stays ?? [];
  if (!stays.length) return null;
  return (
    <div className="space-y-2 rounded-lg border-2 border-amber-500/40 bg-amber-500/5 px-3 py-2.5 text-sm" data-tour-id="billing-split-stays">
      <p className="font-semibold">Ward stays billed in pieces: {stays.length} ({naira(data?.owed)} still to pay)</p>
      <p className="text-xs text-muted-foreground">
        These ward patients have bills from their stay on another visit or on no visit, so the stay invoice is short. Press <b>Bring onto the stay bill</b>:
        each is voided and its items go on the one bill for the stay. A bill paid in part stays where it is and is still on the stay invoice. New bills for a patient in a bed go on the stay by themselves.
      </p>
      <ul className="divide-y rounded-md border bg-background">
        {stays.map((s) => (
          <li key={s.stay_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <span className="min-w-0 flex-1">
              <b>{s.patient_name}</b> <span className="font-mono text-xs text-muted-foreground">{s.mrn}</span>
              <span className="ml-1 text-xs text-muted-foreground">{s.on_ward ? "on the ward" : "discharged"}{s.stay_bill ? ` · stay bill ${s.stay_bill.bill_number}` : ""}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {s.bills.map((b: any) => `${b.bill_number}${b.what ? ` (${b.what})` : ""}${b.can_move ? "" : ", paid in part"}`).join(" · ")}
              </span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums">{naira(s.owed)}</span>
            {s.can_move ? (
              <Button size="sm" className="h-7 gap-1.5" disabled={go.isPending} onClick={() => go.mutate(s.stay_id)}>
                {go.isPending && go.variables === s.stay_id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers className="h-3.5 w-3.5" />} Bring onto the stay bill
              </Button>
            ) : (
              <Button size="sm" variant="outline" className="h-7 gap-1.5" onClick={() => onFind(s.mrn)}><Search className="h-3.5 w-3.5" /> Find the bills</Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** On the bed: this stay's bills on another visit, so the ward sees it too, and the cashier can bring them over from here. */
export function StayBillsElsewhere({ encounterId, canMove }: { encounterId: number | string; canMove: boolean }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["stay-others", String(encounterId)], queryFn: () => api.hospital.billing.stayOthers(encounterId), staleTime: 30_000, retry: false });
  const go = useMutation({
    mutationFn: () => api.hospital.billing.gatherStay(encounterId),
    onSuccess: (r: any) => {
      toast({ title: `${r.voided?.length ?? 0} bill${r.voided?.length === 1 ? "" : "s"} brought onto the stay` });
      qc.invalidateQueries({ queryKey: ["stay-others", String(encounterId)] });
      qc.invalidateQueries({ queryKey: ["split-stays"] });
    },
    onError: (e: any) => toast({ title: "Could not bring the bills onto the stay", description: e?.message, variant: "destructive" }),
  });
  const bills: any[] = data?.bills ?? [];
  if (!bills.length) return null;
  const movable = bills.some((b) => b.can_move);
  return (
    <div className="space-y-1.5 rounded-md border-2 border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm" data-tour-id="bed-bills-elsewhere">
      <p className="font-semibold">{bills.length} bill{bills.length === 1 ? "" : "s"} of this stay {bills.length === 1 ? "is" : "are"} not on the stay bill ({naira(data?.owed)})</p>
      <p className="text-xs text-muted-foreground">
        {bills.map((b) => `${b.bill_number}${b.what ? ` (${b.what})` : ""}`).join(" · ")}.{" "}
        {canMove ? "Bring them onto the stay bill, so the patient has one bill and one invoice." : "The cashier brings them onto the stay bill. Add what the patient uses here, from the bed, so it goes on the stay."}
      </p>
      {canMove && movable && (
        <Button size="sm" className="h-7 gap-1.5" disabled={go.isPending} onClick={() => go.mutate()}>
          {go.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers className="h-3.5 w-3.5" />} Bring onto the stay bill
        </Button>
      )}
    </div>
  );
}

/**
 * Who pays for this patient, changed after registration (client, 17 Dec 2026): another HMO, a staff scheme (Royan,
 * Placeware, Scancare) or private. The visit open now follows, so its prices and cover are the new payer's.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PayerChooser, payerReady, type Payer } from "@/components/shared/PayerChooser";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

export function ChangePayerDialog({ mrn, name, current, start, onClose }: {
  mrn: string; name?: string; current?: string | null; start?: Payer["type"]; onClose: (changed: boolean, result?: any) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [payer, setPayer] = useState<Payer>({ type: start ?? "hmo", scheme_id: "", member: "" });
  const save = useMutation({
    mutationFn: () => api.hospital.patients.changePayer(mrn, {
      patient_type: payer.type === "monthly" ? "private" : payer.type, monthly_billing: payer.type === "monthly", payer_scheme_id: payer.scheme_id ? Number(payer.scheme_id) : undefined, membership_id: payer.member.trim() || undefined }),
    onSuccess: (r: any) => {
      toast({ title: `${name ?? "The patient"} is now ${r.monthly_billing ? "on monthly billing" : r.payer === "Private" ? "a private patient" : `with ${r.payer}`}`,
        description: r.monthly_billing ? "From now, what they use goes on the tab. Bills not paid yet join it." : r.bills_before?.length ? `Bill ${r.bills_before.join(", ")} was made before the change and keeps its prices. Void it and bill again if the new payer should pay it.`
          : "What is billed from now uses the new prices and cover." });
      void qc.invalidateQueries();
      onClose(true, r);
    },
    onError: (e: any) => toast({ title: "Not changed", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(false); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Change who pays</DialogTitle>
          <DialogDescription>{name ? `${name}. ` : ""}Now: {current || "Private"}. The prices and cover of the one you choose apply from now.</DialogDescription>
        </DialogHeader>
        <PayerChooser value={payer} onChange={setPayer} monthly />
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose(false)}>Cancel</Button>
          <Button disabled={!payerReady(payer) || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

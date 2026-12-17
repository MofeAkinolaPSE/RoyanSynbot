import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Ban, Loader2, ShieldAlert, ShieldCheck, ShieldQuestion, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

export type Cover = { ok: boolean; why?: string; hmo_name?: string; waiting?: boolean };

/** The patient's HMO does not pay for this drug (client, 17 Dec 2026): said before it is given, with the four ways on. */
export function CoverAlert({ rxId, drug, cover, open, onOpenChange, onDone, onNotGiven, onGiveAnyway }: {
  rxId: string; drug?: string; cover: Cover; open: boolean; onOpenChange: (v: boolean) => void; onDone: () => void; onNotGiven: () => void; onGiveAnyway?: () => void;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const pick = useMutation({
    mutationFn: (choice: "patient" | "ask_hmo") => { setBusy(choice); return api.hospital.pharmacy.whoPays(rxId, choice); },
    onSuccess: (r: any, choice) => {
      toast(choice === "patient" ? { title: "The patient pays for this drug", description: `It is on ${r?.bill_number ? `bill ${r.bill_number}` : "their bill"} at our own price. Give it once the cashier has the payment.` }
        : { title: "Sent to the HMO desk", description: "The drug is held until the HMO answers." });
      onOpenChange(false); onDone();
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
    onSettled: () => setBusy(null),
  });
  const Way = ({ icon: Icon, title, note, go, id }: { icon: typeof Wallet; title: string; note: string; go: () => void; id?: string }) => (
    <button type="button" disabled={pick.isPending} onClick={go} className="flex w-full items-start gap-3 rounded-md border px-3 py-2.5 text-left transition-colors hover:border-primary hover:bg-primary/5 disabled:opacity-60">
      {busy && busy === id ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" /> : <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
      <span><span className="block text-sm font-semibold">{title}</span><span className="block text-xs text-muted-foreground">{note}</span></span>
    </button>
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm" data-tour-id="pharmacy-cover">
        <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600" />
        <span className="min-w-0 flex-1"><b>{cover.waiting ? "Waiting for the HMO." : "Check before you give it."}</b> {cover.why}</span>
        {!cover.waiting && <Button size="sm" className="h-7" onClick={() => onOpenChange(true)}>Say who pays</Button>}
      </div>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-6 text-base"><ShieldAlert className="h-5 w-5 shrink-0 text-amber-600" /> {drug}</DialogTitle>
            <DialogDescription>{cover.why}{cover.waiting ? "" : " What should happen?"}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {!cover.waiting && <Way id="ask_hmo" icon={ShieldQuestion} title="Ask the HMO desk" note="They confirm with the HMO. The drug is held until they answer." go={() => pick.mutate("ask_hmo")} />}
            <Way id="patient" icon={Wallet} title="The patient pays for it" note="It moves to the patient at our own price. Give it after the cashier has the payment." go={() => pick.mutate("patient")} />
            <Way icon={Ban} title="Do not give it" note="Recorded as not given, with your reason, and taken off the bill." go={() => { onOpenChange(false); onNotGiven(); }} />
            {onGiveAnyway && <Way icon={ShieldCheck} title="The HMO has already agreed" note="Give it now. It stays on the HMO's bill." go={() => { onOpenChange(false); onGiveAnyway(); }} />}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

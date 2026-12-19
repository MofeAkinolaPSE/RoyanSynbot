import { Mrn } from "@/components/shared/Mrn";
import { MonthlyTag } from "@/components/billing/MonthlyBilling";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BedDouble, Loader2, ReceiptText, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BillingWorkspacePanel } from "@/components/billing/BillingWorkspacePanel";
import { DischargeSteps } from "@/components/wards/DischargeSteps";
import { InpatientCharges } from "@/components/wards/InpatientCharges";
import { PatientWalletCard } from "@/components/billing/PatientWalletCard";
import { cardOf } from "@/components/shared/Mrn";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString()}`;

/**
 * Patients on admission: their bill grows here through the stay and is generated once, at the end - not one bill per
 * drug or test (client, 14 Dec 2026). Discharge generates what is left by itself.
 */
export function OpenStays({ term = "" }: { term?: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery({ queryKey: ["open-stays"], queryFn: () => api.hospital.billing.openStays(), refetchInterval: 60_000 });
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  const all: any[] = (data?.stays ?? []).filter((s: any) => { const t = `${s.patient_name} ${s.patient_mrn} ${cardOf(s.patient_mrn) ?? ""} ${s.ward} ${s.bed_number}`.toLowerCase(); return words.every((w) => t.includes(w)); });
  const [everyone, setEveryone] = useState(false);
  // once the bill is made the patient is in Bills; they come back here only when something new is used
  const stays = everyone || words.length ? all : all.filter((s) => s.items > 0);
  const quiet = all.length - stays.length;
  const [open, setOpen] = useState<any | null>(null);
  const [deposit, setDeposit] = useState<any | null>(null);      // money taken in advance goes on the patient's card
  const [bill, setBill] = useState<{ bill: any; receive: boolean } | null>(null);
  const make = useMutation({
    mutationFn: (s: any) => api.hospital.billing.billStay(s.encounter_id),
    onSuccess: (r: any, s) => {
      for (const k of ["open-stays", "hospital-bills", "hospital-billing-stats", "encounter-charges"]) void qc.invalidateQueries({ queryKey: [k] });
      const made: any[] = r?.stay_bills ?? [];
      const first = made.find((b) => b.outstanding > 0) ?? made[made.length - 1];
      toast({ title: `${s.patient_name}: the whole stay is on ${made.length === 1 ? "bill" : "bills"} ${made.map((b) => b.bill_number).join(", ")}`,
        description: r?.unpriced?.length ? `No price yet: ${r.unpriced.join(", ")}.` : "Check it, press Edit bill to change anything, then Receive." });
      if (first) setBill({ bill: { ...first, patient_name: s.patient_name, patient_mrn: s.patient_mrn, payer_type: s.payer_type }, receive: false });      // checked and edited first, then received
    },
    onError: (e: any) => toast({ title: "Could not generate the bill", description: e?.message, variant: "destructive" }),
  });
  return (
    <div className="mt-4 space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><BedDouble className="h-4 w-4" /> On admission now
        <span className="ml-auto font-normal text-muted-foreground">Not billed yet: <b className="text-foreground tabular-nums">{naira(data?.total)}</b></span>
      </h3>
      <p className="text-xs text-muted-foreground">Everything from the stay is on one bill: the bed, drugs, tests, scans and procedures. Press <b>Generate the bill</b> when the patient is going home; the bill opens for you to check, edit or add to, then receive the payment. Press the row to read every item first.</p>
      <Card>
        <CardContent className="p-0">
          {isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            : stays.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{words.length ? `Nobody in a bed matches “${term}”.` : quiet ? "Every inpatient’s bill is made." : "Nobody is in a bed."}</p> : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Patient</TableHead><TableHead>Ward and bed</TableHead><TableHead>Admitted</TableHead>
                <TableHead>Pays</TableHead><TableHead className="text-right">Not billed yet</TableHead><TableHead className="text-right">To pay in all</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {stays.map((s) => (
                  <TableRow key={s.encounter_id} className="cursor-pointer" onClick={() => setOpen(s)}>
                    <TableCell><div className="text-sm font-medium">{s.patient_name} {s.monthly && <MonthlyTag />}</div><div className="font-mono text-xs text-muted-foreground"><Mrn v={s.patient_mrn} /></div></TableCell>
                    <TableCell className="text-sm">{s.room?.label ?? `${s.ward} · bed ${s.bed_number}`}
                      {s.room && <div className="text-xs text-muted-foreground">{s.room.rate > 0 ? `${naira(s.room.rate)} a night · ${s.room.nights} night${s.room.nights === 1 ? "" : "s"}` : "no price a night"}</div>}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{s.admitted_at ? new Date(s.hope_admitted_at ?? s.admitted_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—"}</TableCell>
                    <TableCell className="text-sm uppercase">{s.payer_type ?? "—"}</TableCell>
                    <TableCell className="text-right"><div className="text-sm font-semibold tabular-nums">{naira(s.not_billed)}</div>
                      <div className="text-xs text-muted-foreground">{s.items} item{s.items === 1 ? "" : "s"}{s.unpriced ? `, ${s.unpriced} without a price` : ""}</div></TableCell>
                    <TableCell className="text-right text-sm font-semibold tabular-nums">{naira(Math.max(Number(s.not_billed ?? 0) + Number(s.to_pay ?? 0) - Number(s.deposit ?? 0), 0))}
                      {Number(s.deposit) > 0 && <div className="text-xs font-normal text-muted-foreground">after deposit {naira(s.deposit)}</div>}</TableCell>
                    <TableCell className="w-[1%] whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" variant="outline" className="mr-1.5 gap-1.5" title="Money paid in advance for this stay" onClick={() => setDeposit(s)}><Wallet className="h-3.5 w-3.5" /> Deposit</Button>
                      {s.items > 0 ? <Button size="sm" className="gap-1.5" disabled={make.isPending} onClick={() => make.mutate(s)}>
                        {make.isPending && make.variables?.encounter_id === s.encounter_id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ReceiptText className="h-3.5 w-3.5" />} Generate the bill</Button>
                        : <Button size="sm" variant="outline" onClick={() => setOpen(s)}>See the bill</Button>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {(quiet > 0 || everyone) && !words.length && (
        <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setEveryone((v) => !v)}>
          {everyone ? "Show only those with something to bill" : `${quiet} more in a bed, with nothing new to bill. Show them`}</button>
      )}
      <Dialog open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{open?.patient_name}</DialogTitle>
            <DialogDescription>{open?.ward} · bed {open?.bed_number} · <Mrn v={open?.patient_mrn} /></DialogDescription></DialogHeader>
          {open && <InpatientCharges encounterId={open.encounter_id} onOpenBill={(b, receive) => {
            setBill({ bill: { ...b, patient_name: open.patient_name, patient_mrn: open.patient_mrn, payer_type: open.payer_type }, receive }); setOpen(null); }} />}
          {open && <DischargeSteps encounterId={open.encounter_id} patient={open.patient_name} />}
        </DialogContent>
      </Dialog>
      <Dialog open={!!deposit} onOpenChange={(o) => { if (!o) setDeposit(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader><DialogTitle>Deposit for {deposit?.patient_name}</DialogTitle>
            <DialogDescription>Press Load money. It is kept on the patient card, counts as paid on the invoice, and settles the bill with Pay from the card.</DialogDescription></DialogHeader>
          {deposit && <PatientWalletCard patientId={deposit.patient_id} onChanged={() => void qc.invalidateQueries({ queryKey: ["open-stays"] })} />}
        </DialogContent>
      </Dialog>
      {bill && <BillingWorkspacePanel bill={bill.bill} receive={bill.receive} onClose={() => setBill(null)} />}
    </div>
  );
}

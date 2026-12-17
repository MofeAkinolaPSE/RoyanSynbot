import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BedDouble, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BillingWorkspacePanel } from "@/components/billing/BillingWorkspacePanel";
import { DischargeSteps } from "@/components/wards/DischargeSteps";
import { InpatientCharges } from "@/components/wards/InpatientCharges";
import { api } from "@/lib/api-client";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString()}`;

/**
 * Patients on admission: their bill grows here through the stay and is generated once, at the end - not one bill per
 * drug or test (client, 14 Dec 2026). Discharge generates what is left by itself.
 */
export function OpenStays() {
  const { data, isLoading } = useQuery({ queryKey: ["open-stays"], queryFn: () => api.hospital.billing.openStays(), refetchInterval: 60_000 });
  const stays: any[] = data?.stays ?? [];
  const [open, setOpen] = useState<any | null>(null);
  const [bill, setBill] = useState<{ bill: any; receive: boolean } | null>(null);
  return (
    <div className="mt-4 space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><BedDouble className="h-4 w-4" /> On admission now
        <span className="ml-auto font-normal text-muted-foreground">Not billed yet: <b className="text-foreground tabular-nums">{naira(data?.total)}</b></span>
      </h3>
      <p className="text-xs text-muted-foreground">Everything used during the stay adds up here on one bill. Open the bill to see every item, print it or take the payment. What is used after a payment goes on the next bill.</p>
      <Card>
        <CardContent className="p-0">
          {isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
            : stays.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nobody is in a bed.</p> : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Patient</TableHead><TableHead>Ward and bed</TableHead><TableHead>Admitted</TableHead>
                <TableHead>Pays</TableHead><TableHead className="text-right">Not billed yet</TableHead><TableHead className="text-right">To pay in all</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {stays.map((s) => (
                  <TableRow key={s.encounter_id} className="cursor-pointer" onClick={() => setOpen(s)}>
                    <TableCell><div className="text-sm font-medium">{s.patient_name}</div><div className="font-mono text-xs text-muted-foreground"><Mrn v={s.patient_mrn} /></div></TableCell>
                    <TableCell className="text-sm">{s.ward} · bed {s.bed_number}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{s.admitted_at ? new Date(s.hope_admitted_at ?? s.admitted_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—"}</TableCell>
                    <TableCell className="text-sm uppercase">{s.payer_type ?? "—"}</TableCell>
                    <TableCell className="text-right"><div className="text-sm font-semibold tabular-nums">{naira(s.not_billed)}</div>
                      <div className="text-xs text-muted-foreground">{s.items} item{s.items === 1 ? "" : "s"}{s.unpriced ? `, ${s.unpriced} without a price` : ""}</div></TableCell>
                    <TableCell className="text-right text-sm font-semibold tabular-nums">{naira(Number(s.not_billed ?? 0) + Number(s.to_pay ?? 0))}</TableCell>
                    <TableCell className="w-[1%] text-right"><Button size="sm">See the bill</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Dialog open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{open?.patient_name}</DialogTitle>
            <DialogDescription>{open?.ward} · bed {open?.bed_number} · <Mrn v={open?.patient_mrn} /></DialogDescription></DialogHeader>
          {open && <InpatientCharges encounterId={open.encounter_id} onOpenBill={(b, receive) => {
            setBill({ bill: { ...b, patient_name: open.patient_name, patient_mrn: open.patient_mrn, payer_type: open.payer_type }, receive }); setOpen(null); }} />}
          {open && <DischargeSteps encounterId={open.encounter_id} patient={open.patient_name} />}
        </DialogContent>
      </Dialog>
      {bill && <BillingWorkspacePanel bill={bill.bill} receive={bill.receive} onClose={() => setBill(null)} />}
    </div>
  );
}

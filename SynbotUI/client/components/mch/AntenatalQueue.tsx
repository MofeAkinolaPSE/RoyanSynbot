/**
 * Item 3.2: today's antenatal queue.
 *
 * Everyone the front desk checked in for "Antenatal" who is still in the building, and a pregnant patient seeing the gynaecologist. The same
 * visit is on the main queue and on the Gynaecology queue (client, 18 Dec 2026); Doctor opens the notes, orders and prescribing. A mother with an active ANC record
 * shows her weeks pregnant today, EDD, risk factors and last visit; "Open ANC record" opens her workspace for this
 * visit, where the midwife records today's ANC visit. A mother not yet booked gets "Book ANC" (the registration form,
 * filled in with her and this visit). Once today's visit is recorded and nothing is owed, "Finish" closes the visit.
 */
import { payerWords } from "@/components/shared/PayerTag";
import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { inQueue, QueueSearch } from "@/components/clinics/QueueSearch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, HeartPulse, Loader2, Stethoscope } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { VisitServicesButton } from "@/components/clinics/VisitServices";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { fmtDay, gestation, highBp, RiskBadges } from "@/components/mch/mch-shared";
import { useDoctorPanel } from "@/components/mch/useDoctorPanel";

const STAGE: Record<string, string> = {
  patient_registered: "Waiting for vitals", triaged: "Waiting for vitals", nurse_assessment: "Ready for the doctor", called: "Called in",
  consulting: "With the doctor", lab_ordered: "Tests ordered", awaiting_results: "Results back", pharmacy_dispensing: "At the pharmacy", billing_pending: "At the cashier",
};

export function AntenatalQueue({ onOpen, onBook }: {
  onOpen: (anc: any, encounterId: number) => void;
  onBook: (patient: { id: number; first_name: string; last_name: string; mrn: string }, encounterId: number) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { openDoctor, panel } = useDoctorPanel();
  const q = useQuery({ queryKey: ["antenatal-queue"], queryFn: () => api.hospital.mch.antenatalQueue(), refetchInterval: 30_000 });
  // those the doctor is done with come last
  const [find, setFind] = useState("");
  const ended = (r: any) => ["pharmacy_dispensing", "billing_pending"].includes(r.status);
  const all: any[] = q.data?.queue ?? [];
  const rows = all.filter((r) => inQueue(r, find)).sort((a, b) => Number(ended(a)) - Number(ended(b)));
  const finish = useMutation({
    mutationFn: (encounterId: number) => api.hospital.mch.finishAntenatalVisit(encounterId),
    onSuccess: () => { toast({ title: "Visit finished" }); for (const k of ["antenatal-queue", "clinic-queue"]) void qc.invalidateQueries({ queryKey: [k] }); },
    onError: (e: any) => toast({ title: "Cannot finish yet", description: e?.message, variant: "destructive" }),
  });

  return (
    <Card className="border-pink-300/50">
      <CardHeader className="flex-row items-center gap-2 space-y-0 pb-2">
        <HeartPulse className="h-4 w-4 text-pink-600" />
        <CardTitle className="text-sm">Today's antenatal queue</CardTitle>
        <span className="text-xs text-muted-foreground">checked in at the front desk</span>
        <Badge variant="outline" className="ml-auto text-xs">{all.length}</Badge>
      </CardHeader>
      <CardContent className="space-y-2 pt-0">
        <QueueSearch value={find} onChange={setFind} shown={rows.length} />
        {q.isLoading && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading…</p>}
        {!q.isLoading && all.length === 0 && (
          <p className="text-xs text-muted-foreground">Nobody is waiting. Mothers appear here when the front desk checks them in for "Antenatal".</p>
        )}
        {rows.map((r) => {
          const [first, ...rest] = String(r.patient_name || "").split(" ");
          return (
            <div key={r.encounter_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2">
              <span className="font-mono text-xs text-muted-foreground">{r.queue_number}</span>
              <div className="min-w-[10rem]">
                <p className="text-sm font-medium">{r.patient_name}</p>
                <p className="text-xs text-muted-foreground"><Mrn v={r.mrn} />{payerWords(r) ? ` · ${payerWords(r)}` : ""}</p>
              </div>
              <div className="text-xs">
                <p className="text-muted-foreground">{r.clinic_specialty === "Gynaecology" ? "Gynaecologist" : "Antenatal"}</p>
                <p>{STAGE[r.status] ?? String(r.status).replace(/_/g, " ")}{r.vitals?.bp_systolic ? <span className={cn(highBp(r.vitals.bp_systolic, r.vitals.bp_diastolic) && "font-semibold text-red-700")}>{` · BP ${r.vitals.bp_systolic}/${r.vitals.bp_diastolic}`}</span> : ""}</p>
              </div>
              {r.anc ? (
                <>
                  <div className="text-xs">
                    <p className="text-muted-foreground">Pregnancy</p>
                    <p>{gestation(r.anc) || "weeks not known"}{r.anc.edd ? ` · due ${fmtDay(r.anc.edd)}` : ""}{r.anc.gravida != null ? ` · G${r.anc.gravida}P${r.anc.para ?? 0}` : ""}</p>
                  </div>
                  <div className="text-xs">
                    <p className="text-muted-foreground">Last ANC visit</p>
                    <p>{r.last_visit ? `${fmtDay(r.last_visit.visit_date)}${r.last_visit.bp_systolic ? ` · BP ${r.last_visit.bp_systolic}/${r.last_visit.bp_diastolic}` : ""}` : "First visit on record"}</p>
                  </div>
                  <RiskBadges risks={r.anc.risk_factors} max={3} />
                </>
              ) : (
                <Badge variant="outline" className="border-amber-400 text-xs text-amber-700">Not booked for ANC yet</Badge>
              )}
              {ended(r) && <Badge variant="secondary" className="gap-1 text-xs"><CheckCircle2 className="h-3 w-3" />Doctor done</Badge>}
              {r.recorded_today && <Badge variant="secondary" className="gap-1 text-xs"><CheckCircle2 className="h-3 w-3" />Seen today</Badge>}
              {r.owed > 0 && <Badge variant="outline" className="border-amber-400 text-xs text-amber-700">₦{Number(r.owed).toLocaleString()} to pay</Badge>}
              <div className="ml-auto flex gap-1.5">
                <VisitServicesButton encounterId={r.encounter_id} patient={r.patient_name ?? "the patient"} payerType={r.payer_type} />
                <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => void openDoctor({ id: r.encounter_id, status: r.status, patient_id: r.patient_id,
                  mrn: r.mrn, patient_name: r.patient_name, queue_number: r.queue_number, doctor_id: r.doctor_id })}>
                  <Stethoscope className="h-3.5 w-3.5" />{ended(r) ? "Open notes" : "Doctor"}
                </Button>
                {r.anc ? (
                  <Button size="sm" className="h-7 text-xs" onClick={() => onOpen(r.anc, r.encounter_id)}>Open ANC record</Button>
                ) : (
                  <Button size="sm" className="h-7 text-xs"
                    onClick={() => onBook({ id: r.patient_id, first_name: first, last_name: rest.join(" "), mrn: r.mrn }, r.encounter_id)}>
                    Book ANC
                  </Button>
                )}
                {r.can_finish && <Button size="sm" variant="outline" className="h-7 text-xs" disabled={finish.isPending || !r.recorded_today}
                  title={!r.recorded_today ? "Record today's ANC visit first" : r.owed > 0 ? "The patient pays at the cashier first" : undefined}
                  onClick={() => finish.mutate(r.encounter_id)}>
                  Finish
                </Button>}
              </div>
            </div>
          );
        })}
      </CardContent>
      {panel}
    </Card>
  );
}

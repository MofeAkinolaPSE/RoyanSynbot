import { PayerTag } from "@/components/shared/PayerTag";
import { AwaitingPayment } from "@/components/wards/AwaitingPayment";
import { useEffect, useState } from "react";
import { useFind } from "@/components/shared/FindBox";
import { AdmissionRequestsCard } from "@/components/nursing/AdmissionRequestsCard";
import { HopeCarryOver } from "@/components/wards/HopeCarryOver";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { BedDouble, Loader2, AlertTriangle, Receipt, LogOut, BellRing, Stethoscope } from "lucide-react";
import { useEmergencyPanel } from "@/components/emergency/EmergencyPanel";
import { PromptDoctorDialog } from "@/components/opd/PromptDoctorDialog";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { NoteEntryButtons } from "@/components/shared/NoteEntryButtons";

/**
 * The IPD queue — everyone currently in a bed.
 *
 * Built to the same shape as the OPD queue so staff can switch between them
 * without relearning the screen, but the columns answer inpatient questions:
 * where the patient is, how long they have been there, and what the stay has
 * cost so far.
 *
 * "an inpatient" means occupying a bed, not encounter_type = 'inpatient'. That
 * field records what was INTENDED at registration and is never corrected, so an
 * outpatient admitted after a bad result would be missing from this list and a
 * patient who went home would still be on it. Bed occupancy is the fact on the
 * ground, and it is the same fact that drives the room charge — so the queue and
 * the bill cannot disagree about who is admitted.
 */
const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString()}`;

export function InpatientQueue({
  onOpen,
  onDoctorNote,
  onNurseNote,
  viewer,
}: {
  onOpen: (row: any) => void;
  /** A doctor's list (My Dashboard): the patients and the ward round only. Admissions, bills, the nurse's buttons and the
   *  quick discharge stay with the nurses (urology head, 22 Dec 2026: "none of their business"). */
  viewer?: "doctor";
  /** Consultation note — SOAP, gated, signs and locks. */
  onDoctorNote?: (row: any) => void;
  /** Nursing note — free text, not gated on a diagnosis. */
  onNurseNote?: (row: any) => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const emergency = useEmergencyPanel();
  const { data, isLoading } = useQuery({
    queryKey: ["inpatient-queue"],
    queryFn: () => api.hospital.queue.listInpatients(),
    refetchInterval: 30_000,
  });

  const rows: any[] = data?.inpatients ?? [];
  const doctor = viewer === "doctor";
  const find = useFind("Find a patient: name, MRN, card, ward or bed");
  const shown = find.only(rows);

  // Front desk admission (5 Dec): patients waiting for a bed sit at the top of the IPD queue. Once the nurse picks a
  // bed, that patient's IPD panel opens as soon as their row arrives.
  const [openAfterAdmit, setOpenAfterAdmit] = useState<number | null>(null);
  const [promptRow, setPromptRow] = useState<any | null>(null);   // item 4.2
  useEffect(() => {
    if (openAfterAdmit == null) return;
    const row = rows.find((r) => Number(r.encounter_id) === openAfterAdmit);
    if (row) { setOpenAfterAdmit(null); onOpen(row); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, openAfterAdmit]);

  // Discharge from the queue: closes the encounter and frees the bed in one step,
  // the same action as the bedside panel. No summary prompt here — the panel is
  // where a full discharge note is written; this is the quick "they've gone home".
  const dischargeMut = useMutation({
    mutationFn: (row: any) =>
      api.hospital.wards.freeBed(String(row.ward_id), String(row.bed_id)),
    onSuccess: (res: any) => {
      toast({ title: "Patient discharged", description: res?.owed > 0 ? `Bed freed. ₦${Number(res.owed).toLocaleString("en-NG", { minimumFractionDigits: 2 })} is still owed: the patient stays on Awaiting payment until they pay at the cashier.` : "Encounter closed and bed freed." });
      void qc.invalidateQueries({ queryKey: ["inpatient-queue"] });
      void qc.invalidateQueries({ queryKey: ["wards-awaiting-payment"] });
      void qc.invalidateQueries({ queryKey: ["beds"] });
      void qc.invalidateQueries({ queryKey: ["wards"] });
    },
    onError: (e: any) => toast({ title: "Discharge failed", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      {!doctor && <AdmissionRequestsCard onAdmitted={(r) => setOpenAfterAdmit(Number(r.encounter_id))} />}
      {/* on the ward since before the switch: they join the list below once confirmed into their bed (client, 16 Dec 2026) */}
      {!doctor && <HopeCarryOver />}
      {/* discharged before paying: their beds are free, they stay here until they pay (client, 28 Dec 2026) */}
      {!doctor && <AwaitingPayment compact />}
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="gap-1.5">
          <BedDouble className="h-3 w-3" /> {rows.length} admitted
        </Badge>
        {!doctor && Number(data?.running_total) > 0 && (
          <Badge variant="outline" className="gap-1.5 tabular-nums">
            <Receipt className="h-3 w-3" /> {naira(data.running_total)} accrued
          </Badge>
        )}
        {!doctor && Number(data?.unpriced) > 0 && (
          <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400">
            {data.unpriced} in an unpriced ward
          </Badge>
        )}
        {!doctor && Number(data?.stale_beds) > 0 && (
          <Badge variant="outline" className="border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400">
            {data.stale_beds} bed{data.stale_beds === 1 ? "" : "s"} held after discharge
          </Badge>
        )}
      </div>

      {find.box}
      <Card className="border-border bg-muted/20">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">Location</TableHead>
                <TableHead className="whitespace-nowrap">Patient</TableHead>
                <TableHead className="whitespace-nowrap">Payer</TableHead>
                <TableHead className="whitespace-nowrap">Admitted</TableHead>
                <TableHead className="whitespace-nowrap">Stay</TableHead>
                {!doctor && <TableHead className="whitespace-nowrap">Running bill</TableHead>}
                <TableHead className="whitespace-nowrap">Status</TableHead>
                <TableHead className="whitespace-nowrap">Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={doctor ? 7 : 8} className="py-8 text-center text-muted-foreground">
                    <Loader2 className="mr-2 inline h-5 w-5 animate-spin" />Loading…
                  </TableCell>
                </TableRow>
              ) : shown.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={doctor ? 7 : 8} className="py-8 text-center text-muted-foreground">
                    {find.term ? "Nobody on the wards matches. " : "Nobody is currently admitted. "} Patients appear here as soon as a nurse
                    places them in a bed.
                  </TableCell>
                </TableRow>
              ) : (
                shown.map((r, i) => (
                  <TableRow
                    key={r.bed_id}
                    data-tour-id={i === 0 ? "ipd-row" : undefined}
                    onClick={() => onOpen(r)}
                    className={cn(
                      "cursor-pointer border-l-2 hover:bg-muted/50",
                      r.encounter_closed ? "border-l-red-500" : "border-l-primary/40",
                    )}
                  >
                    <TableCell className="whitespace-nowrap">
                      <div className="text-sm font-medium">{r.room_name ?? r.ward_name ?? "—"}</div>
                      <div className="text-xs text-muted-foreground">
                        {r.ward_name && r.room_name ? `${r.ward_name} · ` : ""}bed {r.bed_number}
                      </div>
                    </TableCell>

                    <TableCell className="whitespace-nowrap">
                      <div className="text-sm leading-tight">{r.patient_name ?? "—"}</div>
                      {r.emergency_id && <Button size="sm" variant="destructive" className="my-0.5 h-6 px-2 text-xs" onClick={(e) => { e.stopPropagation(); emergency.show(r.emergency_id); }}>Emergency, open now</Button>}
                      <div className="text-xs text-muted-foreground">
                        {[r.mrn, r.age_display, r.gender].filter(Boolean).join(" · ")}
                      </div>
                    </TableCell>

                    <TableCell className="whitespace-nowrap">
                      <PayerTag row={r} member />
                    </TableCell>

                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {r.admitted_at ? new Date(r.hope_admitted_at ?? r.admitted_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—"}
                    </TableCell>

                    <TableCell className="whitespace-nowrap text-xs">
                      {r.stay_nights ?? r.nights} night{(r.stay_nights ?? r.nights) === 1 ? "" : "s"}
                      {r.stay_nights > r.nights && <div className="text-muted-foreground">{r.nights} charged here</div>}
                    </TableCell>

                    {!doctor && <TableCell className="whitespace-nowrap">
                      <div className="text-sm font-medium tabular-nums">{naira(r.running_total)}</div>
                      {r.needs_rate ? (
                        <div className="flex items-center gap-1 text-xs text-amber-600">
                          <AlertTriangle className="h-3 w-3" /> bed not priced
                        </div>
                      ) : (
                        <div className="text-xs text-muted-foreground tabular-nums">
                          {naira(r.daily_rate)}/night
                          {Number(r.other_charges) > 0 && ` + ${naira(r.other_charges)}`}
                        </div>
                      )}
                    </TableCell>}

                    <TableCell className="whitespace-nowrap">
                      {r.encounter_closed ? (
                        <Badge variant="outline" className="border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-400">
                          discharged — bed still held
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-xs capitalize">
                          {String(r.status ?? "admitted").replace(/_/g, " ")}
                        </Badge>
                      )}
                    </TableCell>

                    {/* An admitted patient is written on by both, all day. The
                        two records must never be one button. Discharge sits here
                        too so the stay can be ended straight from the queue. */}
                    <TableCell className="whitespace-nowrap">
                      {doctor ? (
                        <Button size="sm" className="h-8 gap-1.5 bg-blue-600 text-white hover:bg-blue-700" disabled={!r.encounter_id || r.encounter_closed}
                          onClick={(e) => { e.stopPropagation(); onDoctorNote ? onDoctorNote(r) : onOpen(r); }}>
                          <Stethoscope className="h-3.5 w-3.5" /> Ward round note
                        </Button>
                      ) : (
                      <div className="flex items-center gap-1.5">
                        {(onDoctorNote || onNurseNote) && (
                          <NoteEntryButtons
                            compact
                            onDoctorNote={() => onDoctorNote?.(r)}
                            onNurseNote={() => onNurseNote?.(r)}
                          />
                        )}
                        <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs text-amber-700 hover:bg-amber-500/10"
                          disabled={!r.encounter_id || r.encounter_closed} title="Prompt the doctor"
                          onClick={(e) => { e.stopPropagation(); setPromptRow(r); }}>
                          <BellRing className="h-3 w-3" />Prompt
                        </Button>
                        <Button
                          size="sm" variant="ghost"
                          className="h-7 gap-1 px-2 text-xs text-red-500 hover:bg-red-500/10 hover:text-red-600"
                          disabled={dischargeMut.isPending || !r.ward_id || !r.bed_id}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (window.confirm(`Discharge ${r.patient_name ?? "this patient"}? This closes the encounter and frees the bed.`)) {
                              dischargeMut.mutate(r);
                            }
                          }}
                        >
                          {dischargeMut.isPending && dischargeMut.variables?.bed_id === r.bed_id
                            ? <Loader2 className="h-3 w-3 animate-spin" />
                            : <LogOut className="h-3 w-3" />}
                          Discharge
                        </Button>
                      </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
      <PromptDoctorDialog open={!!promptRow} onOpenChange={(o) => { if (!o) setPromptRow(null); }}
        enc={promptRow ? { id: promptRow.encounter_id, patient_name: promptRow.patient_name, doctor_id: promptRow.doctor_id, consulting_doctor: promptRow.consulting_doctor } : null} />
    </div>
  );
}

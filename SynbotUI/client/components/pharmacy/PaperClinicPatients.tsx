/**
 * Physicians write on paper (client, 18 Dec 2026). Their patients of today, for the pharmacy: open the sheet if somebody has
 * photographed it, enter the prescription, then dispense and sign like any other. Nothing shows when there are none.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, CheckCircle2, FilePlus2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { openScannedNote, ScannedNoteDialog } from "@/components/patient/ScannedNotes";
import { Mrn } from "@/components/shared/Mrn";
import { api } from "@/lib/api-client";

export function usePaperClinic() {
  return useQuery({ queryKey: ["paper-clinic"], queryFn: () => api.hospital.queue.paperClinic(), refetchInterval: 30_000 });
}

export function PaperClinicPatients({ onEnter }: { onEnter?: (p: any) => void }) {
  const { data, refetch } = usePaperClinic();
  const [sheet, setSheet] = useState<any | null>(null);
  const rows = data?.patients ?? [];
  if (!rows.length) return null;
  return (
    <Card data-tour-id="paper-clinic">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Physician and specialist patients today ({rows.length})</CardTitle>
        <p className="text-sm text-muted-foreground">Their doctors may write on paper. Enter what the sheet says, then dispense as usual.</p>
      </CardHeader>
      <CardContent className="divide-y p-0">
        {rows.map((p: any) => (
          <div key={p.encounter_id} className="flex flex-wrap items-center gap-2 px-6 py-2.5">
            <div className="min-w-[14rem] flex-1">
              <p className="text-sm font-medium">{p.patient_name} <span className="text-xs font-normal text-muted-foreground"><Mrn v={p.mrn} /></span></p>
              <p className="text-xs text-muted-foreground">{[p.clinic_specialty, p.consulting_doctor, p.queue_number, p.clinic_sent_from && `sent by ${p.clinic_sent_from}`].filter(Boolean).join(" · ")}</p>
            </div>
            {Number(p.paper_drugs) > 0 && (
              <span className="flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-3.5 w-3.5" />
                {p.paper_drugs} entered{Number(p.to_give) > 0 ? `, ${p.to_give} to give` : ""}</span>
            )}
            {(p.sheets ?? []).map((id: number, i: number) => (
              <Button key={id} size="sm" variant="outline" className="h-8" onClick={() => void openScannedNote(id)}>Open the sheet{p.sheets.length > 1 ? ` ${i + 1}` : ""}</Button>
            ))}
            <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => setSheet(p)}><Camera className="h-3.5 w-3.5" /> Add the sheet</Button>
            {onEnter && <Button size="sm" variant={Number(p.paper_drugs) > 0 ? "outline" : "default"} className="h-8 gap-1.5" onClick={() => onEnter(p)}>
              <FilePlus2 className="h-3.5 w-3.5" /> {Number(p.paper_drugs) > 0 ? "Add more drugs" : "Enter prescription"}</Button>}
          </div>
        ))}
      </CardContent>
      {sheet && <ScannedNoteDialog open onOpenChange={(o) => { if (!o) setSheet(null); }} patientId={Number(sheet.patient_id)} patientName={sheet.patient_name}
        encounterId={Number(sheet.encounter_id)} visitLabel={[sheet.clinic_specialty, sheet.queue_number].filter(Boolean).join(", ")} writtenBy={sheet.consulting_doctor}
        offerFinish={["patient_registered", "triaged", "nurse_assessment", "called", "consulting"].includes(sheet.status)} onSaved={() => void refetch()} />}
    </Card>
  );
}

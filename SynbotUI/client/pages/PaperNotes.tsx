/**
 * Doctors' sheets from a phone (client, 18 Dec 2026): open this page on the phone, find the patient, take the picture. It goes
 * on the patient's record and this visit, where the pharmacy reads it. The address can be shared; it needs the usual sign-in.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScannedNoteDialog } from "@/components/patient/ScannedNotes";
import { Mrn, cardOf } from "@/components/shared/Mrn";
import { api } from "@/lib/api-client";

export default function PaperNotes() {
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<any | null>(null);
  const opd = useQuery({ queryKey: ["clinical-queue", "paper-notes"], queryFn: () => api.hospital.queue.list({ within_hours: 24, limit: 200 }), refetchInterval: 30_000 });
  const ipd = useQuery({ queryKey: ["paper-rx-inpatients"], queryFn: () => api.hospital.queue.listInpatients(), staleTime: 30_000 });
  const out: any[] = ((opd.data as any)?.encounters ?? []).map((e: any) => ({ key: e.id, encounter_id: e.id, patient_id: e.patient_id, patient_name: e.patient_name, mrn: e.mrn,
    status: e.status, by: e.consulting_doctor, clinic: e.clinic_specialty, place: [e.clinic_specialty ?? e.department, e.queue_number].filter(Boolean).join(" · ") }));
  const seen = new Set(out.map((p) => Number(p.patient_id)));
  const ward: any[] = ((ipd.data as any)?.inpatients ?? (ipd.data as any)?.encounters ?? []).filter((p: any) => p.patient_id && !seen.has(Number(p.patient_id)))
    .map((p: any) => ({ key: `w${p.patient_id}`, encounter_id: p.encounter_id ?? p.current_encounter_id, patient_id: p.patient_id, patient_name: p.patient_name, mrn: p.mrn,
      place: [p.ward_name, p.bed_number && `bed ${p.bed_number}`].filter(Boolean).join(", ") }));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = [...out.filter((p) => p.clinic), ...out.filter((p) => !p.clinic), ...ward]
    .filter((p) => { const t = `${p.patient_name} ${p.mrn} ${cardOf(p.mrn) ?? ""} ${p.place}`.toLowerCase(); return words.every((w) => t.includes(w)); });
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Doctors' sheets</h1>
        <p className="text-sm text-muted-foreground">Take a picture of what the doctor wrote. It goes on the patient's record, and the pharmacy can read it at once.</p>
      </div>
      <Input className="h-12 text-base" placeholder="Find the patient: name, hospital number or card" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="divide-y rounded-md border bg-card">
        {opd.isLoading && <div className="flex justify-center p-6"><Loader2 className="h-5 w-5 animate-spin" /></div>}
        {!opd.isLoading && rows.length === 0 && <p className="p-4 text-sm text-muted-foreground">{words.length ? "Nobody on today's queue or on admission matches." : "Nobody is on the queue now."}</p>}
        {rows.slice(0, 80).map((p) => (
          <div key={p.key} className="flex items-center gap-3 px-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-medium">{p.patient_name}</p>
              <p className="truncate text-xs text-muted-foreground"><Mrn v={p.mrn} /> · {p.place}</p>
            </div>
            <Button className="h-11 shrink-0 gap-2" onClick={() => setPick(p)}><Camera className="h-5 w-5" /> Add</Button>
          </div>
        ))}
      </div>
      {pick && <ScannedNoteDialog open onOpenChange={(o) => { if (!o) setPick(null); }} patientId={Number(pick.patient_id)} patientName={pick.patient_name}
        encounterId={pick.encounter_id ? Number(pick.encounter_id) : undefined} visitLabel={pick.place} writtenBy={pick.by}
        offerFinish={!!pick.clinic && ["patient_registered", "triaged", "nurse_assessment", "called", "consulting"].includes(pick.status)} />}
    </div>
  );
}

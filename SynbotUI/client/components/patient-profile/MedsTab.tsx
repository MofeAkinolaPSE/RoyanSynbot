/**
 * The patient chart's Meds tab: medicines now, and the patient's medicine history.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { type RecordDetail } from "@/components/patient/RecordDetailPanel";
import { RecordTable } from "@/components/patient/RecordTable";
import { PatientHistoryList } from "@/components/shared/DepartmentHistory";
import { Pill } from "lucide-react";
import { type Dispatch, type SetStateAction } from "react";
import { Insurance, MED_COLUMNS, Patient, isPlaceholderRecord, rxRecordDetail } from "./profile-shared";

export interface MedsTabProps {
  activeMeds: any[];
  setRecordDetail: Dispatch<SetStateAction<RecordDetail>>;
  patient: Patient & { insurance?: Insurance; current_encounter?: any; };
  setStoryEncounterId: Dispatch<SetStateAction<number>>;
}

export function MedsTab({ activeMeds, setRecordDetail, patient, setStoryEncounterId }: MedsTabProps) {
  return (
    <div className="space-y-5">
      {/* Active and past are separate tables rather than one list with a
          status column: "what is this patient on right now" is a
          different question from "what have they had". */}
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Active Medications</h3>
        <RecordTable
          rows={activeMeds}
          rowKey={(rx: any) => rx.id}
          emptyIcon={<Pill className="h-6 w-6" />}
          emptyLabel="No active medications"
          onRowClick={(rx: any) => setRecordDetail(rxRecordDetail(rx, isPlaceholderRecord(rx.drug_name, rx.external_source)))}
          columns={MED_COLUMNS}
        />
      </div>

      {/* every prescription, Hope's ten years included, newest first; each opens the visit around it (17 Dec 2026) */}
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">All prescriptions</h3>
        {patient?.id && <PatientHistoryList dept="pharmacy" patientId={patient.id} patientName={`${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim()}
          onStory={(id) => setStoryEncounterId(id)} />}
      </div>
    </div>
  );
}

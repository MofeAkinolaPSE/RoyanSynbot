import { useState } from "react";
import { Segmented } from "@/components/shared/Segmented";
import { SignedNoteList } from "@/components/soap/SignedNoteList";
import { isInpatientNote, isNursingNote } from "@/lib/note-text";

const newestFirst = (xs: any[]) => [...xs].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));

/**
 * The notes under the one being written: this visit's (or this stay's), or the patient's earlier doctors' notes, the
 * outpatient ones and the inpatient ones apart (urology head, 22 Dec 2026: "a little tab at the top... previous IPD
 * notes... and then even previous OPD notes"). Each is one line until View more.
 */
export function NotesSoFar({ thisVisit, earlier, encounterId, onChanged, signatures, patientMrn, skipId, stay }: {
  thisVisit: any[];
  /** Every note of the patient's earlier visits. */
  earlier: any[];
  encounterId: string | number;
  onChanged?: () => void;
  signatures?: Record<string, string>;
  patientMrn?: string;
  /** Already shown above (the last note). */
  skipId?: string | number | null;
  /** An admitted patient: "this stay" rather than "this visit". */
  stay?: boolean;
}) {
  const [which, setWhich] = useState<"visit" | "opd" | "ipd">("visit");
  const visit = newestFirst(thisVisit.filter((n) => skipId == null || String(n.id) !== String(skipId)));
  const doctors = earlier.filter((n) => !isNursingNote(n));
  const opd = newestFirst(doctors.filter((n) => !isInpatientNote(n)));
  const ipd = newestFirst(doctors.filter(isInpatientNote));
  const list = which === "visit" ? visit : which === "opd" ? opd : ipd;
  const here = stay ? "this stay" : "this visit";
  return (
    <section className="space-y-2" data-tour-id="notes-so-far">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">Notes so far</p>
        <Segmented size="sm" label="Which notes" value={which} onChange={setWhich} options={[
          { value: "visit", label: stay ? "This stay" : "This visit", count: visit.length },
          { value: "opd", label: "Earlier outpatient (OPD)", count: opd.length },
          { value: "ipd", label: "Earlier inpatient (IPD)", count: ipd.length },
        ]} />
      </div>
      {list.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground">
          {which === "visit" ? `No other note on ${here} yet.` : which === "opd" ? "No doctor's note from an earlier outpatient visit." : "No doctor's note from an earlier stay on the ward."}
        </p>
      ) : (
        <SignedNoteList notes={list} encounterId={encounterId} onChanged={onChanged} maxHeight="max-h-[28rem]" signatures={signatures}
          patientMrn={patientMrn} printKind={which === "visit" ? "visit" : "doctor"} readOnly={which !== "visit"} />
      )}
    </section>
  );
}

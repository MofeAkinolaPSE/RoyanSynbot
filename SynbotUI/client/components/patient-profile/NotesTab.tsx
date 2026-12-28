/**
 * The patient chart's Notes tab: doctors' and nurses' notes, by setting and by stay, printable.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { type RecordDetail } from "@/components/patient/RecordDetailPanel";
import { CellStack, RecordTable } from "@/components/patient/RecordTable";
import { Segmented } from "@/components/shared/Segmented";
import { SettingTag } from "@/components/soap/CareSetting";
import { NoteActions, noteState } from "@/components/soap/NoteActions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cleanNoteText, isInpatientNote, isNursingNote, printNotes, stayDates } from "@/lib/note-text";
import { cn } from "@/lib/utils";
import { CheckCircle2, NotebookPen, Printer } from "lucide-react";
import { type Dispatch, type SetStateAction } from "react";
import { Insurance, Patient, fmtDateTime, noteSoap } from "./profile-shared";

export interface NotesTabProps {
  noteSetting: 'all' | 'outpatient' | 'inpatient';
  setNoteSetting: Dispatch<SetStateAction<'all' | 'outpatient' | 'inpatient'>>;
  setNoteStay: Dispatch<SetStateAction<string>>;
  encNotes: any[];
  noteStays: any[];
  noteStay: string;
  notesHere: any[];
  noteKind: 'all' | 'doctor' | 'nursing';
  setNoteKind: Dispatch<SetStateAction<'all' | 'doctor' | 'nursing'>>;
  patient: Patient & { insurance?: Insurance; current_encounter?: any; };
  isDoctor: boolean;
  hasActiveEnc: boolean;
  setNoteOpen: Dispatch<SetStateAction<boolean>>;
  setRecordDetail: Dispatch<SetStateAction<RecordDetail>>;
}

export function NotesTab({ noteSetting, setNoteSetting, setNoteStay, encNotes, noteStays, noteStay, notesHere, noteKind, setNoteKind, patient, isDoctor, hasActiveEnc, setNoteOpen, setRecordDetail }: NotesTabProps) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" data-tour-id="notes-setting">
        <Segmented size="sm" label="Outpatient or inpatient notes" value={noteSetting} onChange={(v) => { setNoteSetting(v); setNoteStay("all"); }}
          options={[{ value: "all", label: `Outpatient and inpatient (${encNotes.length})` },
            { value: "outpatient", label: `Outpatient (${encNotes.filter((n) => !isInpatientNote(n)).length})` },
            { value: "inpatient", label: `Inpatient (${encNotes.filter(isInpatientNote).length})` }]} />
        {noteSetting === "inpatient" && noteStays.length > 0 && (
          <Select value={noteStay} onValueChange={setNoteStay}>
            <SelectTrigger className="h-8 w-auto min-w-[15rem] text-sm" aria-label="Which stay"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Every stay ({noteStays.length})</SelectItem>
              {noteStays.map((s) => <SelectItem key={s.key} value={s.key}>{[stayDates(s), s.ward].filter(Boolean).join(", ")} ({s.n} note{s.n === 1 ? "" : "s"})</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border bg-muted p-0.5" role="tablist">
          {([
            ["all", "All notes", notesHere.length],
            ["doctor", "Doctors' notes", notesHere.filter((n: any) => !isNursingNote(n)).length],
            ["nursing", "Nurses' notes", notesHere.filter((n: any) => isNursingNote(n)).length],
          ] as const).map(([k, label, count]) => (
            <button key={k} type="button" role="tab" aria-selected={noteKind === k} onClick={() => setNoteKind(k)}
              className={cn("rounded px-3 py-1 text-xs font-medium transition-colors",
                noteKind === k ? "bg-primary text-primary-foreground shadow" : "text-foreground hover:bg-primary/10")}>
              {label} <span className="tabular-nums opacity-80">{count}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" disabled={!patient?.mrn}
          onClick={() => patient?.mrn && printNotes(patient.mrn, { kind: noteKind === "all" ? undefined : noteKind, setting: noteSetting === "all" ? undefined : noteSetting,
            stay: noteSetting === "inpatient" && noteStay !== "all" ? noteStay : undefined })}>
          <Printer className="h-3 w-3" /> Print {noteSetting === "all" ? "" : `${noteSetting} `}{noteKind === "nursing" ? "nurses' notes" : noteKind === "doctor" ? "doctors' notes" : "notes"}
        </Button>
        {isDoctor && hasActiveEnc && (
          <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={() => setNoteOpen(true)}>
            <NotebookPen className="h-3 w-3" /> Add Progress Note
          </Button>
        )}
        </div>
      </div>
      {/* One row per note. The soap parse below preserves the old
          JSON-in-content convention for notes written before the
          structured columns existed. */}
      <RecordTable
        rows={notesHere.filter((n: any) => noteKind === "all" || (noteKind === "nursing") === isNursingNote(n))}
        rowKey={(n: any, i: number) => n.id ?? i}
        emptyIcon={<NotebookPen className="h-6 w-6" />}
        emptyLabel={noteSetting === "all" ? "No progress notes yet" : `No ${noteSetting} notes`}
        accent={(n: any) => (noteState(n) === "unsigned" ? "border-l-amber-500" : undefined)}
        onRowClick={(n: any) => {
          const soap = noteSoap(n);
          setRecordDetail({
            title: `${n.care_setting ? (isInpatientNote(n) ? "Inpatient: " : "Outpatient: ") : ""}${isNursingNote(n) ? "nurse's" : "doctor's"} ${(n.note_type ?? "note").replace(/_/g, " ")} note`,
            actions: patient?.mrn ? (
              <div className="flex w-full flex-wrap gap-2">
                <NoteActions strong note={n} onChanged={() => setRecordDetail(null)} />
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => printNotes(patient.mrn, { note: n.id })}>
                  <Printer className="h-3.5 w-3.5" /> Print this note
                </Button>
                {n.encounter_id && (
                  <Button size="sm" variant="outline" className="gap-1.5" onClick={() => printNotes(patient.mrn, { encounter: n.encounter_id })}>
                    <Printer className="h-3.5 w-3.5" /> Print all notes from this visit
                  </Button>
                )}
              </div>
            ) : undefined,
            subtitle: `${fmtDateTime(n.created_at)} · ${n.author_name ?? "—"}`,
            icon: NotebookPen,
            badges: [
              n.signed_at
                ? { label: "Signed", tone: "success" as const }
                : noteState(n) === "hope" ? { label: "From Hope", tone: "info" as const }
                : { label: "Unsigned", tone: "warning" as const },
              ...(n.icd10_codes ?? []).map((c: string) => ({ label: c, tone: "info" as const })),
            ],
            blocks: [...(soap
              ? [
                  { label: "Subjective", text: cleanNoteText(soap.subjective) },
                  { label: "Objective", text: cleanNoteText(soap.objective) },
                  { label: "Assessment", text: cleanNoteText(soap.assessment) },
                  { label: "Plan", text: cleanNoteText(soap.plan) },
                ]
              : [{ label: "Note", text: cleanNoteText(n.content) }]),
              ...(n.addenda ?? []).filter((a: any) => a.kind !== "original").map((a: any) => ({ label: `Addendum, ${fmtDateTime(a.created_at)}${a.author_name ? `, ${a.author_name}` : ""}`, text: cleanNoteText(a.content) }))],
            sections: [{
              label: "Attribution",
              rows: [
                ["Author", n.author_name],
                ["Written", n.created_at ? fmtDateTime(n.created_at) : null],
                ["Stay on the ward", n.stay ? [stayDates(n.stay), n.stay.ward].filter(Boolean).join(", ") : null],
                ["Signed by", n.signed_by ? (n.signed_by_name ?? n.signed_by) : null],
                ["Signed at", n.signed_at ? fmtDateTime(n.signed_at) : null],
              ],
            }],
          });
        }}
        columns={[
          {
            header: "Type",
            width: "w-[140px]",
            cell: (n: any) => (
              <div className="space-y-0.5">
                <Badge variant="outline" className={cn("text-xs",
                  isNursingNote(n) ? "border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-300"
                                   : "border-blue-500/40 bg-blue-500/10 text-blue-800 dark:text-blue-300")}>
                  {isNursingNote(n) ? "Nurse" : "Doctor"}
                </Badge>
                <div><SettingTag note={n} /></div>
                <div className="text-[11px] capitalize text-muted-foreground">{(n.note_type ?? "note").replace(/_/g, " ")}</div>
              </div>
            ),
          },
          {
            header: "Assessment",
            cell: (n: any) => {
              const soap = noteSoap(n);
              const preview = cleanNoteText(soap?.assessment || soap?.subjective || n.content || "");
              return (
                <CellStack
                  primary={<span className="line-clamp-2 font-normal">{preview || "—"}</span>}
                  secondary={n.icd10_codes?.length ? n.icd10_codes.join(" · ") : undefined}
                  mono
                />
              );
            },
          },
          { header: "Author", width: "w-[150px]", className: "text-muted-foreground", cell: (n: any) => n.author_name ?? "—" },
          {
            header: "Signed",
            width: "w-[130px]",
            cell: (n: any) => n.signed_at
              ? <Badge variant="outline" className="gap-1 text-xs border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400"><CheckCircle2 className="h-2.5 w-2.5" />Signed</Badge>
              : noteState(n) === "hope" ? <Badge variant="outline" className="text-xs">From Hope</Badge>
              : <Badge variant="outline" className="text-xs border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400">Unsigned</Badge>,
          },
          { header: "", width: "w-[215px]", cell: (n: any) => <NoteActions note={n} /> },
          { header: "Date", width: "w-[150px]", className: "text-muted-foreground", cell: (n: any) => fmtDateTime(n.created_at) },
        ]}
      />
    </div>
  );
}

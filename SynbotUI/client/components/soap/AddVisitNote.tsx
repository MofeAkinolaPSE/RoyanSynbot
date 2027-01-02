/**
 * A note added later to a visit on a day gone by (client, 2 Jan 2027): the patient was seen, the note was not written that
 * day. It goes on that visit, under the same writer as any note, and says it is a late entry with the day it was written.
 * Only for a doctor, nurse or physiotherapist, and only on an outpatient visit before today (today's visit has its own note
 * button; a ward stay's notes are written on the bed).
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, NotebookPen } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { SoapNoteComposer } from "./SoapNoteComposer";
import { useNotesChanged } from "./NoteActions";

const CLINICIANS = ["doctor", "nurse", "physiotherapist", "admin"];
const day = (v: string | number | Date) => new Date(v).toLocaleDateString("en-CA");      // YYYY-MM-DD, local
const words = (v: string) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** Whether this person may add a late note to this visit. */
export function useCanAddVisitNote(visit: any): boolean {
  const { roles } = useAuth();
  const clinician = (roles ?? []).some((r: string) => CLINICIANS.includes(String(r).toLowerCase()));
  return clinician && !!visit?.main_encounter_id && !!visit?.started_at && day(visit.started_at) < day(Date.now())
    && String(visit.encounter_type ?? "").toLowerCase() !== "inpatient";      // a ward stay's notes are written on the bed
}

export function AddVisitNote({ visit, patientId, patientName, patientSex, className, compact }: {
  visit: any; patientId?: number | string; patientName?: string | null; patientSex?: string | null;
  className?: string; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const refresh = useNotesChanged();
  const can = useCanAddVisitNote(visit);
  // the server says whether a note now is a late entry (not when the visit still goes on, waiting for results)
  const encQ = useQuery({ queryKey: ["late-note-for", visit?.main_encounter_id], queryFn: () => api.hospital.queue.get(String(visit.main_encounter_id)),
    enabled: open && can, staleTime: 30_000 });
  if (!can) return null;
  const when = words(visit.started_at);
  const close = (next: boolean) => {
    if (!next && dirty && !window.confirm("Close? What you typed is kept as a note to finish.")) return;
    setOpen(next);
  };
  return (
    <>
      <Button size="sm" variant={visit.notes?.length ? "outline" : "default"} className={cn(compact ? "h-7 gap-1 px-2 text-xs" : "h-8 gap-1.5", className)}
        title={`Write a note for the visit of ${when}. It is saved as a late entry.`}
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <NotebookPen className="h-3.5 w-3.5" /> {compact ? "Add note" : "Add a note to this visit"}
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><NotebookPen className="h-4 w-4" /> A note for the visit of {when}</DialogTitle>
            <DialogDescription>
              {[patientName, visit.department, visit.consulting_doctor && `Dr ${String(visit.consulting_doctor).replace(/^dr\.?\s*/i, "")}`].filter(Boolean).join(" · ")}
            </DialogDescription>
          </DialogHeader>
          {open && encQ.isLoading && <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>}
          {open && !encQ.isLoading && (
            <SoapNoteComposer encounterId={visit.main_encounter_id} patientId={patientId} patientName={patientName} patientSex={patientSex}
              department={visit.department} lateFor={encQ.isError || encQ.data?.late_note_for ? when : null} onDirtyChange={setDirty}
              onSigned={() => { setDirty(false); setOpen(false); refresh(); }} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

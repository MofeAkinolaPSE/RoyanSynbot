/**
 * A doctor's notes not signed yet, and their visits of the last 14 days with no note (client, 18 Dec 2026). One line on the
 * queue and on the doctor's page; it opens the list, and each row opens the note where it was left, on any computer.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSignature, NotebookPen } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { Mrn } from "@/components/shared/Mrn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";

type Visit = { encounter_id: number; patient_id: number; patient_name: string; mrn: string; visit_at: string; status: string; queue_number?: string; chief_complaint?: string; saved_at?: string; missing?: string[]; about?: string };
const when = (v?: string) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const beforeToday = (v?: string) => !!v && new Date(v).toLocaleDateString("en-CA") < new Date().toLocaleDateString("en-CA");

export function NotesToFinish() {
  const { roles } = useAuth();
  const doctor = (roles ?? []).some((r: string) => ["doctor", "physiotherapist"].includes(String(r).toLowerCase()));
  const qc = useQueryClient();
  const [list, setList] = useState(false);
  const [open, setOpen] = useState<Visit | null>(null);
  const { data } = useQuery({ queryKey: ["notes-to-finish"], queryFn: () => api.hospital.queue.notesToFinish(), enabled: doctor, refetchInterval: 60_000 });
  const drafts: Visit[] = data?.drafts ?? [];
  const none: Visit[] = data?.none ?? [];
  if (!doctor || (!drafts.length && !none.length && !open && !list)) return null;
  const says = [drafts.length && `${drafts.length} note${drafts.length === 1 ? "" : "s"} not signed yet`, none.length && `${none.length} visit${none.length === 1 ? "" : "s"} with no note`].filter(Boolean).join(" and ");
  const row = (v: Visit, draft: boolean) => (
    <li key={v.encounter_id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{v.patient_name} <span className="font-mono text-xs font-normal text-muted-foreground"><Mrn v={v.mrn} /></span></p>
        <p className="text-xs text-muted-foreground">Visit {when(v.visit_at)}{(v.about || v.chief_complaint) && ` · ${v.about || v.chief_complaint}`}</p>
        {draft && (
          <p className="text-xs">
            {v.missing?.length ? <span className="text-amber-800 dark:text-amber-300">Still needs: {v.missing.join(", ")}</span> : <span className="text-green-700 dark:text-green-400">Ready to sign</span>}
            <span className="text-muted-foreground"> · saved {when(v.saved_at)}</span>
          </p>
        )}
      </div>
      <Button size="sm" className="h-8" variant={draft ? "default" : "outline"} onClick={() => { setList(false); setOpen(v); }}
        title={!draft && beforeToday(v.visit_at) ? "Written now for that day: it is saved as a late entry" : undefined}>
        {draft ? "Finish the note" : beforeToday(v.visit_at) ? "Write the note (late entry)" : "Write the note"}
      </Button>
    </li>
  );
  return (
    <>
      {(drafts.length > 0 || none.length > 0) && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-2.5 text-sm" data-tour-id="notes-to-finish">
          <FileSignature className="h-4 w-4 shrink-0 text-amber-700" />
          <span className="min-w-0 flex-1"><b>Notes to finish:</b> {says}.</span>
          <Button size="sm" onClick={() => setList(true)}>Open the list</Button>
        </div>
      )}
      <Dialog open={list} onOpenChange={setList}>
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Notes to finish</DialogTitle>
            <DialogDescription>Your own notes only. Each one opens where you left it, also when the patient has gone home.</DialogDescription>
          </DialogHeader>
          {drafts.length > 0 && (
            <section>
              <h3 className="mb-1 flex items-center gap-1.5 text-sm font-semibold"><FileSignature className="h-4 w-4" /> Not signed yet ({drafts.length})</h3>
              <ul className="divide-y rounded-md border bg-card">{drafts.map((v) => row(v, true))}</ul>
            </section>
          )}
          {none.length > 0 && (
            <section>
              <h3 className="mb-1 flex items-center gap-1.5 text-sm font-semibold"><NotebookPen className="h-4 w-4" /> No note written, last 14 days ({none.length})</h3>
              <p className="mb-1.5 text-xs text-muted-foreground">Patients you saw with no note. A note written now for an earlier day goes on that visit and says it is a late entry. Older visits: the patient's record, Visits, Add note.</p>
              <ul className="divide-y rounded-md border bg-card">{none.map((v) => row(v, false))}</ul>
            </section>
          )}
          {!drafts.length && !none.length && <p className="py-6 text-center text-sm text-muted-foreground">All your notes are signed.</p>}
        </DialogContent>
      </Dialog>
      {open && (
        <OpdEncounterPanel resumeNote initialTab="notes"
          encounter={{ id: open.encounter_id, mrn: open.mrn, patient_id: open.patient_id, patient_name: open.patient_name, queue_number: open.queue_number, status: open.status }}
          onClose={() => { setOpen(null); setTimeout(() => void qc.invalidateQueries({ queryKey: ["notes-to-finish"] }), 800); }} />
      )}
    </>
  );
}

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, ChevronDown, ChevronRight, History, Loader2, Printer, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { Segmented } from "@/components/shared/Segmented";
import { StayActivity } from "@/components/wards/StayActivity";
import { Addenda, NoteActions } from "@/components/soap/NoteActions";
import { AddVisitNote } from "@/components/soap/AddVisitNote";
import { cleanNoteText, isNursingNote, printNotes } from "@/lib/note-text";
import { SettingTag } from "@/components/soap/CareSetting";
import { DATE_SOURCE_HINT, visitDate } from "@/lib/visit-date";

const fmt = (v?: string | null) =>
  v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

function noteBody(n: any): string {
  const soap = (["subjective", "objective", "assessment", "plan"] as const)
    .filter((k) => n[k]).map((k) => `${k[0].toUpperCase()}: ${cleanNoteText(n[k])}`);
  return soap.length ? soap.join("\n") : cleanNoteText(n.content);
}

/**
 * The patient's earlier visits, newest first, each with its notes: read in place, printed per visit.
 *
 * A visit is what the patient lived through on one day. An imported day's OPD,
 * billing, pharmacy and lab records come back as one visit (encounter_ids holds
 * them all; main_encounter_id is the consultation, if there was one).
 */
export function usePastVisits(patientId?: number | string, currentEncounterId?: number | string) {
  const encQ = useQuery({
    queryKey: ["patient-visits", String(patientId)],
    queryFn: () => api.hospital.clinical.listPatientVisits(patientId!, 300),
    enabled: !!patientId, staleTime: 60_000,
  });
  const notesQ = useQuery({
    queryKey: ["past-visits-notes", String(patientId)],
    queryFn: () => api.hospital.clinical.listPatientNotes(patientId!, { limit: 500 }),
    enabled: !!patientId, staleTime: 60_000,
  });
  const visits = useMemo(() => {
    const notes: any[] = notesQ.data?.notes ?? [];
    const byEnc = new Map<string, any[]>();
    for (const n of notes) {
      const k = String(n.encounter_id ?? "none");
      (byEnc.get(k) ?? byEnc.set(k, []).get(k)!).push(n);
    }
    const current = String(currentEncounterId ?? "");
    return ((encQ.data?.visits ?? []) as any[])
      .filter((v) => !(v.encounter_ids ?? []).some((id: any) => String(id) === current))
      .map((v) => ({
        ...v,
        created_at: v.started_at,
        notes: (v.encounter_ids ?? []).flatMap((id: any) => byEnc.get(String(id)) ?? [])
          .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at))),
      }));
  }, [encQ.data, notesQ.data, currentEncounterId]);
  return { visits, loading: encQ.isLoading || notesQ.isLoading };
}

export function PastVisits({ patientId, mrn, currentEncounterId }: {
  patientId?: number | string; mrn?: string; currentEncounterId?: number | string;
}) {
  const { visits, loading } = usePastVisits(patientId, currentEncounterId);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [withNotes, setWithNotes] = useState(true);
  const [find, setFind] = useState("");
  const [limit, setLimit] = useState(15);

  const withNotesCount = visits.filter((v) => v.notes.length).length;
  const needle = find.trim().toLowerCase();
  const shown = visits
    .filter((v) => !withNotes || v.notes.length > 0)
    .filter((v) => !needle || [v.chief_complaint, v.department, v.consulting_doctor, ...v.notes.map(noteBody)]
      .some((t) => String(t ?? "").toLowerCase().includes(needle)));

  if (loading) return <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (visits.length === 0) {
    return <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">This is the patient's first visit: there are no earlier encounters.</p>;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find in earlier visits (e.g. malaria, BP)…" className="h-9 pl-8 text-sm" />
        </div>
        <Segmented size="sm" label="Which visits" value={withNotes ? "notes" : "all"} onChange={(v) => setWithNotes(v === "notes")}
          options={[{ value: "notes", label: `With notes (${withNotesCount})` }, { value: "all", label: `All visits (${visits.length})` }]} />
        {mrn && (
          <Button size="sm" variant="outline" className="h-9 gap-1.5" onClick={() => printNotes(mrn)}>
            <Printer className="h-3.5 w-3.5" /> Print all notes
          </Button>
        )}
      </div>

      {shown.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">No earlier visit matches.</p>}

      {shown.slice(0, limit).map((v, idx) => {
        const isOpen = open[v.id] ?? (idx === 0 && !needle ? true : !!needle);
        return (
          <div key={v.id} className={cn("overflow-hidden rounded-lg border bg-card shadow-sm transition-shadow hover:shadow-md", isOpen && "ring-1 ring-primary/20")}>
            <button type="button" onClick={() => setOpen((o) => ({ ...o, [v.id]: !isOpen }))}
              className="flex w-full items-start gap-2 bg-muted/30 px-3 py-2.5 text-left hover:bg-muted/60">
              {isOpen ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" />}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-foreground">
                  <span title={DATE_SOURCE_HINT[v.date_source] ?? undefined}>{visitDate(v)}</span>
                  <span className="font-normal text-muted-foreground">{(v.departments?.length ? v.departments : [v.department]).filter(Boolean).join(", ")}</span>
                  {v.is_migrated && <Badge variant="outline" className="h-4 px-1 text-[10px]">before go-live</Badge>}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {v.chief_complaint ? `Complaint: ${v.chief_complaint}` : "No complaint recorded"}
                  {v.consulting_doctor ? ` · Dr ${String(v.consulting_doctor).replace(/^dr\.?\s*/i, "")}` : ""}
                </p>
              </div>
              <Badge variant="outline" className={cn("shrink-0 text-xs", v.notes.length ? "border-blue-500/40 bg-blue-500/10 text-blue-800 dark:text-blue-300"
                : v.is_migrated ? "text-muted-foreground" : "border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300")}>
                {v.notes.length ? `${v.notes.length} note${v.notes.length === 1 ? "" : "s"}` : v.is_migrated ? "0 notes" : "No note written"}
              </Badge>
            </button>
            {isOpen && (
              <div className="space-y-2 border-t px-3 py-2.5">
                {v.notes.length === 0 ? (
                  v.is_migrated || v.encounter_type === "inpatient" ? <p className="text-xs italic text-muted-foreground">No notes were written on this visit.</p> : (
                    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-900 dark:text-amber-200">
                      <b>No note was written on this visit.</b> To write it now, press <b>Add a note to this visit</b> below: it is saved as a late entry.
                    </p>
                  )
                ) : v.notes.map((n: any) => (
                  <div key={n.id} className={cn("rounded-md border-l-4 bg-background px-3 py-2", isNursingNote(n) ? "border-l-rose-400" : "border-l-blue-500")}>
                    <p className="mb-1 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                      <span className={cn("font-semibold", isNursingNote(n) ? "text-rose-700 dark:text-rose-300" : "text-blue-700 dark:text-blue-300")}>
                        {isNursingNote(n) ? "Nurse" : "Doctor"}
                      </span>
                      <SettingTag note={n} />
                      <span className="capitalize">{n.note_title || String(n.note_type ?? "note").replace(/_/g, " ")}</span>
                      <span>{fmt(n.created_at)}</span>
                      {n.author_name && <span>{n.author_name}</span>}
                      {n.signed_at && <span className="text-emerald-700">signed</span>}
                    </p>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{noteBody(n) || "—"}</p>
                    <Addenda note={n} />
                    <NoteActions note={n} className="mt-2" />
                  </div>
                ))}
                {/* what was done that day besides the notes: vitals, drugs, tests with their results, scans, charges */}
                <StayActivity encounterId={v.encounter_ids ?? [v.main_encounter_id]} patientMrn={mrn} live={false} withoutNotes />
                <div className="flex flex-wrap gap-2">
                  <AddVisitNote visit={v} patientId={patientId} />
                  {mrn && (
                    <Button size="sm" variant="outline" className="h-8 gap-1.5" title="Everything that happened on this visit, in order (opens in a new tab)"
                      onClick={() => window.open(`#/hospital/patients/${encodeURIComponent(mrn)}?story=${v.main_encounter_id}`, "_blank")}>
                      <BookOpen className="h-3.5 w-3.5" /> Open story
                    </Button>
                  )}
                  {mrn && v.notes.length > 0 && (
                    <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => printNotes(mrn, { encounter: v.encounter_ids.join(",") })}>
                      <Printer className="h-3.5 w-3.5" /> Print this visit's notes
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
      {shown.length > limit && (
        <Button variant="ghost" size="sm" className="w-full gap-1.5" onClick={() => setLimit((l) => l + 20)}>
          <History className="h-3.5 w-3.5" /> Show older visits ({shown.length - limit} more)
        </Button>
      )}
    </div>
  );
}

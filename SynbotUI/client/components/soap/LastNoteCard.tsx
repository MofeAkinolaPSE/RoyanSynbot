import { useState } from "react";
import { ChevronDown, ChevronRight, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cleanNoteText, isNursingNote, printNotes } from "@/lib/note-text";
import { SettingTag } from "@/components/soap/CareSetting";
import { summariseSoap } from "@/lib/soap-format";
import { cn } from "@/lib/utils";
import { Addenda, NoteActions, noteState } from "./NoteActions";

const at = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const newest = (list: any[]) => [...list].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0] ?? null;

/** The note a doctor coming back wants first: their own latest on this visit, else the latest doctor's note on it, else
 *  the latest from an earlier visit. */
export function lastNoteOf(thisVisit: any[], earlier: any[]): any | null {
  const doctors = (thisVisit ?? []).filter((n) => !isNursingNote(n));
  return newest(doctors.filter((n) => n.mine)) ?? newest(doctors) ?? newest((earlier ?? []).filter((n) => !isNursingNote(n)));
}

/** The previous note, open at the top of Notes, to read and to modify (client, 17 Dec 2026). */
export function LastNoteCard({ note, thisVisit, encounterId, signatures, patientMrn, onChanged }: {
  note: any; thisVisit: boolean; encounterId: string | number; signatures?: Record<string, string>; patientMrn?: string; onChanged?: () => void;
}) {
  const text = cleanNoteText(summariseSoap(note)) || cleanNoteText(note.content) || "";
  // Folded to one line, with the fold arrow to open the whole note and its buttons (urology head, 23 Dec 2026: "the
  // previous note should just take one line"). Copy forward in the note below brings all of it over.
  const [whole, setWhole] = useState(false);
  const signature = note.signed_by ? signatures?.[String(note.signed_by)] : undefined;
  const title = `${note.mine ? "Your last note" : "Last note"}${thisVisit ? "" : " (an earlier visit)"}`;
  const meta = [note.author_name, at(note.created_at), { signed: "signed", unsigned: "not signed yet", hope: "from Hope" }[noteState(note)], note.corrected_at && `modified ${at(note.corrected_at)}`].filter(Boolean).join(" · ");
  const Fold = whole ? ChevronDown : ChevronRight;
  return (
    <section className={cn("rounded-lg border-2 border-blue-500/30 bg-blue-500/5", whole ? "p-3" : "px-2 py-1.5")} data-tour-id="last-note">
      {!whole ? (
        <button type="button" onClick={() => setWhole(true)} aria-expanded={false} title="Open the whole note"
          className="flex w-full min-w-0 items-center gap-2 text-left text-sm">
          <Fold className="h-4 w-4 shrink-0 text-primary" />
          <span className="shrink-0 font-semibold">{title}</span>
          <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{[note.author_name, at(note.created_at)].filter(Boolean).join(" · ")}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{text.split("\n").map((l) => l.trim()).find(Boolean) ?? "—"}</span>
        </button>
      ) : (
        <>
          <div className="mb-1.5 flex flex-wrap items-start justify-between gap-2">
            <button type="button" onClick={() => setWhole(false)} aria-expanded title="Fold the note to one line" className="flex items-start gap-2 text-left">
              <Fold className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>
                <span className="block text-sm font-semibold">{title} <SettingTag note={note} /></span>
                <span className="block text-xs text-muted-foreground">{meta}</span>
              </span>
            </button>
            <div className="flex gap-1.5">
              <NoteActions strong note={note} encounterId={encounterId} onChanged={onChanged} />
              {patientMrn && <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => printNotes(patientMrn, { note: note.id })}><Printer className="h-3.5 w-3.5" /> Print</Button>}
            </div>
          </div>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{text || "—"}</p>
          <Addenda note={note} />
          {signature && <img src={signature} alt={`Signature of ${note.author_name ?? "the writer"}`} className="mt-1.5 max-h-10 rounded border bg-white p-0.5" />}
        </>
      )}
    </section>
  );
}

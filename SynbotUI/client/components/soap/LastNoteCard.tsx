import { useState } from "react";
import { PenLine, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cleanNoteText, isNursingNote, printNotes } from "@/lib/note-text";
import { summariseSoap } from "@/lib/soap-format";
import { cn } from "@/lib/utils";
import { AddendumDialog } from "./AddendumDialog";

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
  const long = text.length > 420 || text.split("\n").length > 8;
  const [whole, setWhole] = useState(false);
  const [editing, setEditing] = useState(false);
  const signature = note.signed_by ? signatures?.[String(note.signed_by)] : undefined;
  const added = (note.addenda ?? []).filter((a: any) => a.kind !== "original");
  return (
    <section className="rounded-lg border-2 border-blue-500/30 bg-blue-500/5 p-3" data-tour-id="last-note">
      <div className="mb-1.5 flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">{note.mine ? "Your last note" : "Last note"}{thisVisit ? "" : " (an earlier visit)"}</p>
          <p className="text-xs text-muted-foreground">{[note.author_name, at(note.created_at), note.signed_at ? "signed" : "not signed", note.corrected_at && `modified ${at(note.corrected_at)}`].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex gap-1.5">
          {note.mine && <Button type="button" size="sm" className="h-8 gap-1.5" onClick={() => setEditing(true)}><PenLine className="h-3.5 w-3.5" /> Modify this note</Button>}
          {patientMrn && <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => printNotes(patientMrn, { note: note.id })}><Printer className="h-3.5 w-3.5" /> Print</Button>}
        </div>
      </div>
      <p className={cn("whitespace-pre-wrap text-sm leading-relaxed", long && !whole && "line-clamp-[8]")}>{text || "—"}</p>
      {long && <button type="button" className="mt-1 text-xs font-semibold text-primary hover:underline" onClick={() => setWhole(!whole)}>{whole ? "Show less" : "View the whole note"}</button>}
      {added.map((a: any) => <p key={a.id} className="mt-1.5 whitespace-pre-wrap border-l-2 border-amber-500/60 pl-2 text-sm"><span className="text-xs text-muted-foreground">Added {at(a.created_at)}{a.author_name ? ` by ${a.author_name}` : ""}: </span>{cleanNoteText(a.content)}</p>)}
      {signature && <img src={signature} alt={`Signature of ${note.author_name ?? "the writer"}`} className="mt-1.5 max-h-10 rounded border bg-white p-0.5" />}
      {!note.mine && <p className="mt-1.5 text-xs text-muted-foreground">Only {note.author_name ?? "the person who wrote it"} can modify this note. Write yours below.</p>}
      {editing && <AddendumDialog open onOpenChange={(v) => !v && setEditing(false)} encounterId={note.encounter_id ?? encounterId} note={note} onAdded={onChanged} />}
    </section>
  );
}

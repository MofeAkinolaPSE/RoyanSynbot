import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Addenda, NoteActions } from "@/components/soap/NoteActions";
import { SettingTag } from "@/components/soap/CareSetting";
import { cleanNoteText } from "@/lib/note-text";
import { cn } from "@/lib/utils";

/** A note's words for reading: its own text, or the S/O/A/P parts one under the other. */
export function notePreview(n: any): string {
  if (n?.content && String(n.content).trim()) return String(n.content).trim();
  const parts = [
    n?.subjective && `S: ${n.subjective}`,
    n?.objective && `O: ${n.objective}`,
    n?.assessment && `A: ${n.assessment}`,
    n?.plan && `P: ${n.plan}`,
  ].filter(Boolean) as string[];
  if (parts.length) return parts.join("\n");
  return String(n?.summary ?? n?.text ?? n?.note ?? "").trim() || "—";
}

const when = (v?: string) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const KINDS: Record<string, string> = { soap: "SOAP note", progress: "Progress note", general: "Note", nursing: "Nursing note", handover: "Handover" };
const kindOf = (n: any) => n?.note_title || KINDS[String(n?.note_type ?? "")] || String(n?.note_type ?? "note").replace(/_/g, " ");

/**
 * One note in one line: what it is, who wrote it and when, and its first words. View more opens the whole of it, with
 * its addenda and what can be done to it (urology head, 22 Dec 2026: "just show a one-line summary... and a button that
 * says view more").
 */
export function NoteLine({ note, encounterId, onChanged, readOnly = false, open: startOpen = false, className }: {
  note: any;
  encounterId?: string | number;
  onChanged?: () => void;
  /** Reading only (a doctor reading the nurses' notes): no modify or addendum. */
  readOnly?: boolean;
  open?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(startOpen);
  const text = cleanNoteText(notePreview(note));
  const first = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "—";
  return (
    <div className={cn("rounded-md border bg-muted/20 px-3 py-2", open && "bg-card ring-1 ring-primary/20", className)}>
      <div className="flex items-start gap-2">
        <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-foreground/75">
            <span className="inline-block font-semibold text-foreground first-letter:uppercase">{kindOf(note)}</span>
            {note.author_name && <span>· {note.author_name}</span>}
            {note.created_at && <span>· {when(note.created_at)}</span>}
            <SettingTag note={note} />
          </p>
          {!open && <p className="truncate text-sm">{first}</p>}
        </button>
        {!open && !readOnly && encounterId != null && <NoteActions only="modify" note={note} encounterId={encounterId} onChanged={onChanged} className="shrink-0" />}
        <Button type="button" variant="link" size="sm" className="h-6 shrink-0 px-0 text-xs font-semibold" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "View more"}
        </Button>
      </div>
      {open && (
        <>
          <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{text}</p>
          <Addenda note={note} />
          {!readOnly && encounterId != null && <NoteActions note={note} encounterId={encounterId} onChanged={onChanged} className="mt-2" />}
        </>
      )}
    </div>
  );
}

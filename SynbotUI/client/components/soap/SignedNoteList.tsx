import { SettingTag } from "@/components/soap/CareSetting";
import { useState } from "react";
import { FilePlus2, Lock, Printer } from "lucide-react";
import { cleanNoteText, printNotes } from "@/lib/note-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { summariseSoap } from "@/lib/soap-format";
import { NoteActions, noteState } from "./NoteActions";
import { HelpHint } from "@/components/help/HelpHint";

/**
 * Existing notes for an encounter, with their addenda.
 *
 * Addenda always render immediately beneath the note they correct — a reader
 * must never encounter the original text without the correction attached, or
 * the amendment trail is worse than useless.
 *
 * The writer modifies or completes a note; any clinician adds an addendum (NoteActions).
 * Signed notes show a lock; unsigned ones say so plainly
 * (the backend only signs when the acting user maps to a royan_staff row, so
 * an unsigned note is a real state a clinician can hit).
 */
export function SignedNoteList({
  notes,
  encounterId,
  onChanged,
  className,
  maxHeight = "max-h-48",
  signatures,
  patientMrn,
  printKind,
  folded = true,
  readOnly = false,
}: {
  notes: any[];
  encounterId: string | number;
  onChanged?: () => void;
  className?: string;
  maxHeight?: string;
  /** {staff_id -> signature data URL}, from the notes listing; renders the signer's signature. */
  signatures?: Record<string, string>;
  /** With the patient's MRN the list offers printing: each note, and all of them. */
  patientMrn?: string;
  /** What "Print all" prints: this visit's notes, or the patient's nursing / doctors' notes. */
  printKind?: "visit" | "doctor" | "nursing";
  /** Each note one line until View more (urology head, 22 Dec 2026: "too much information at once"). */
  folded?: boolean;
  /** Reading only (notes of an earlier visit): nothing to modify or add from here. */
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!notes?.length) return null;

  return (
    <>
      {patientMrn && (
        <div className="mb-1.5 flex justify-end">
          <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 text-xs"
            onClick={() => printNotes(patientMrn, printKind === "visit" || !printKind ? { encounter: encounterId } : { kind: printKind })}>
            <Printer className="h-3 w-3" /> Print {printKind === "nursing" ? "nursing notes" : printKind === "doctor" ? "doctors' notes" : "this visit's notes"}
          </Button>
        </div>
      )}
      <ScrollArea className={cn("rounded-md border", maxHeight, className)}>
        <div className="divide-y">
          {notes.map((n) => {
            const signed = !!n.signed_at;
            const addenda: any[] = n.addenda ?? [];
            const isOpen = !folded || !!open[n.id];
            const body = cleanNoteText(summariseSoap(n));
            const firstLine = body.split("\n").map((l) => l.trim()).find(Boolean) ?? "—";
            const toggle = () => setOpen((o) => ({ ...o, [n.id]: !o[n.id] }));
            return (
              <div key={n.id} className="p-2.5 text-xs">
                <div className="mb-1 flex items-start gap-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">
                        {n.note_title || (n.note_type ? String(n.note_type).replace(/_/g, " ") : "Clinical note")} <SettingTag note={n} className="normal-case" />
                      </span>
                      {signed ? (
                        <Badge variant="outline" className="gap-0.5 border-green-500/30 bg-green-500/15 text-xs text-green-700 dark:text-green-400">
                          <Lock className="h-2.5 w-2.5" /> signed
                        </Badge>
                      ) : noteState(n) === "hope" ? (
                        <Badge variant="outline" className="text-xs">from Hope</Badge>
                      ) : (
                        <Badge variant="outline" className="border-amber-500/30 bg-amber-500/15 text-xs text-amber-700 dark:text-amber-400">
                          unsigned
                        </Badge>
                      )}
                      {noteState(n) === "unsigned" && (
                        <HelpHint id="note-unsigned" />
                      )}
                      {n.corrected_at && (
                        <Badge variant="outline" className="border-blue-500/30 bg-blue-500/10 text-xs text-blue-700 dark:text-blue-400"
                               title={`Modified by ${n.corrected_by ?? "—"} on ${new Date(n.corrected_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}${n.correction_reason ? ` - ${n.correction_reason}` : ""}`}>
                          modified
                        </Badge>
                      )}
                      {addenda.filter((a) => a.kind !== "original").length > 0 && (
                        <Badge variant="outline" className="text-xs">
                          {addenda.filter((a) => a.kind !== "original").length} addend{addenda.filter((a) => a.kind !== "original").length === 1 ? "um" : "a"}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {n.author_name ? `${n.author_name} · ` : ""}
                      {n.created_at ? new Date(n.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : ""}
                    </p>
                  </div>
                  {!readOnly && <NoteActions note={n} encounterId={encounterId} onChanged={onChanged} className="shrink-0" />}
                  {patientMrn && (
                    <Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 gap-1 px-1.5 text-xs"
                      title="Print this note" onClick={() => printNotes(patientMrn, { note: n.id })}>
                      <Printer className="h-3 w-3" /> Print
                    </Button>
                  )}
                </div>

                {!isOpen ? (
                  <button type="button" className="flex w-full items-baseline gap-2 text-left" onClick={toggle} aria-expanded={false}>
                    <span className="min-w-0 flex-1 truncate text-sm text-foreground">{firstLine}</span>
                    <span className="shrink-0 text-xs font-semibold text-primary hover:underline">View more</span>
                  </button>
                ) : (
                <>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{body}</p>
                {folded && <button type="button" className="mt-0.5 text-xs font-semibold text-primary hover:underline" onClick={toggle} aria-expanded>Show less</button>}
                {n.corrected_at && (
                  <p className="mt-0.5 text-xs text-blue-700 dark:text-blue-400">
                    Modified by {n.corrected_by ?? "—"} · {new Date(n.corrected_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}{n.correction_reason ? ` · ${n.correction_reason}` : ""}
                  </p>
                )}

                {signed && n.signed_by && signatures?.[String(n.signed_by)] && (
                  <div className="mt-1.5 flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Signed:</span>
                    <img
                      src={signatures[String(n.signed_by)]}
                      alt="Signature"
                      className="max-h-10 rounded border bg-white p-0.5"
                    />
                  </div>
                )}

                {addenda.filter((a) => a.kind === "original").length > 0 && (
                  <details className="mt-1.5 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">Show the wording before it was modified</summary>
                    {addenda.filter((a) => a.kind === "original").map((a) => {
                      let before: Record<string, string> = {};
                      try { before = JSON.parse(a.content); } catch { before = { content: a.content }; }
                      return (
                        <div key={a.id} className="mt-1 border-l-2 border-muted-foreground/40 pl-2 text-muted-foreground">
                          <p className="text-[11px]">Before the change of {new Date(a.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} ({a.author_name ?? "—"}):</p>
                          <p className="whitespace-pre-wrap">{summariseSoap(before as any) || Object.values(before).join("\n")}</p>
                        </div>
                      );
                    })}
                  </details>
                )}
                {addenda.filter((a) => a.kind !== "original").map((a) => (
                  <div key={a.id} className="mt-1.5 border-l-2 border-amber-500/60 pl-2">
                    <div className="flex items-center gap-1 text-xs text-muted-foreground">
                      <FilePlus2 className="h-2.5 w-2.5" />
                      <span className="font-medium">Addendum</span>
                      {a.author_name && <span>· {a.author_name}</span>}
                      {a.created_at && <span>· {new Date(a.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</span>}
                    </div>
                    {a.reason && <p className="text-xs italic text-muted-foreground">Reason: {a.reason}</p>}
                    <p className="whitespace-pre-wrap text-sm text-foreground">{cleanNoteText(a.content)}</p>
                  </div>
                ))}
                </>
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </>
  );
}

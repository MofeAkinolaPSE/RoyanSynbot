import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FileText, Loader2, PenLine, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PanelHeaderIdentity, WorkspaceSheet } from "@/components/shared/panel-shared";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cleanNoteText, isNursingNote } from "@/lib/note-text";
import { SoapTemplateButton } from "./pickers/SoapTemplateButton";
import { SmartPhraseTextarea } from "./SmartPhraseTextarea";
import { FieldLabel, SOAP_SECTIONS, SoapLetterBadge } from "./soap-shared";

const CONTEXT: Record<string, string[]> = {
  subjective: ["subjective", "chief_complaint", "review_of_systems"], objective: ["objective"], assessment: ["assessment"], plan: ["plan"],
};
/** Lines the text takes at the panel's width, so the whole of it is on the screen and nothing scrolls inside a box. */
const lines = (s: string) => s.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 100)), 0);

/**
 * Modify or complete a note in a full panel, laid out as the consultation note is (client, 18 Dec 2026: the small window
 * showed three lines at a time). Every section is open and as tall as its text; S O A P at the top jump to one; a changed
 * section says so and can be put back. What the note said before is kept by the server, with who changed it and when.
 */
export function AddendumDialog({
  open,
  onOpenChange,
  encounterId,
  note,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  encounterId: string | number;
  note: any;
  onAdded?: () => void;
}) {
  // Client walkthrough (8 Dec 2026): Amend corrects the note itself and marks it Corrected. The wording before the
  // correction is kept in the note's history (server side), so the record still shows what was first written.
  const { toast } = useToast();
  const soap = ["subjective", "objective", "assessment", "plan"].some((k) => note?.[k]);
  const keys = soap ? (["subjective", "objective", "assessment", "plan"] as const) : (["content"] as const);
  const was = (k: string) => (note?.external_source ? cleanNoteText(note?.[k]) : String(note?.[k] ?? ""));      // Hope's text carries <br /> marks
  const LABEL: Record<string, string> = { subjective: "Subjective", objective: "Objective", assessment: "Assessment", plan: "Plan", content: "Note" };
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(keys.map((k) => [k, was(k)])));
  const [reason, setReason] = useState("");
  const unsigned = !note?.signed_at && !note?.external_source;      // saving completes it
  const boxes = useRef<Record<string, HTMLElement | null>>({});
  const changed = keys.filter((k) => (text[k] ?? "") !== was(k));

  const mut = useMutation({
    mutationFn: (sign: boolean) =>
      api.hospital.clinical.correctNote(encounterId, note.id, {
        ...Object.fromEntries(changed.map((k) => [k, text[k]])),
        reason: reason.trim() || undefined,
        sign,
      }),
    onSuccess: (r: any, sign) => {
      if (!sign) toast({ title: "Note saved", description: "It is not signed yet." });
      else if ((unsigned || note?.external_source) && !r?.signed) toast({ title: "Saved, but not signed", description: "Your login is not linked to a staff record. Ask an administrator to link it, then save the note again.", variant: "destructive" });
      else toast(unsigned ? { title: "Note signed" } : { title: "Note modified", description: "It is marked as modified; what it said before is kept in its history." });
      setReason("");
      onAdded?.();
      onOpenChange(false);
    },
    onError: (e: any) =>
      toast({ title: "Could not save the note", description: e?.message ?? "Please try again.", variant: "destructive" }),
  });

  const title = unsigned ? "Edit the note" : "Modify note";
  const close = () => {
    if (mut.isPending || (changed.length > 0 && !window.confirm("Close without saving? Your changes to this note will be lost."))) return;
    onOpenChange(false);
  };
  const jump = (k: string) => {
    boxes.current[k]?.scrollIntoView({ behavior: "smooth", block: "start" });
    boxes.current[k]?.querySelector("textarea")?.focus({ preventScroll: true });
  };
  const when = note?.created_at ? new Date(note.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <WorkspaceSheet
        open={open}
        onClose={close}
        width="wide"
        header={
          <div className="space-y-3">
            <PanelHeaderIdentity
              icon={<PenLine className="h-5 w-5 text-primary" />}
              title={title}
              badges={note?.external_source && !note?.signed_at ? <Badge variant="outline">From Hope</Badge> : undefined}
              subline={[note?.author_name && `Written by ${note.author_name}`, when].filter(Boolean).join(" · ")}
            />
            {soap && (
              <div className="flex flex-wrap gap-2" role="navigation" aria-label="Sections of the note">
                {SOAP_SECTIONS.map((s) => {
                  const k = s.title.toLowerCase();
                  return (
                    <Button key={k} type="button" size="sm" variant="outline" className="h-9 gap-2 bg-card pl-1" onClick={() => jump(k)}>
                      <SoapLetterBadge letter={s.letter} status={text[k]?.trim() ? "complete" : "locked"} /> {s.title}
                      {changed.includes(k as never) && <span className="h-2 w-2 rounded-full bg-amber-500" title="Changed" />}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        }
        footer={
          <div className="flex w-full flex-wrap items-center gap-2">
            <p className="mr-auto text-sm text-muted-foreground">
              {changed.length ? `Changed: ${changed.map((k) => LABEL[k]).join(", ")}` : "Nothing changed yet"}
            </p>
            <Button variant="outline" onClick={close}>Cancel</Button>
            {unsigned && (
              <Button variant="outline" disabled={mut.isPending} onClick={() => changed.length ? mut.mutate(false) : toast({ title: "Nothing has been changed yet" })}>Save</Button>
            )}
            {/* never greyed out: a button that cannot be pressed does not say why (client, 18 Dec 2026) */}
            <Button disabled={mut.isPending} onClick={() => changed.length || unsigned ? mut.mutate(true) : toast({ title: "Nothing has been changed yet", description: "Edit any part of the note, then press Save and sign." })}>
              {mut.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save and sign
            </Button>
          </div>
        }
      >
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <p className="text-sm text-muted-foreground">
            {unsigned ? "Save keeps the note to finish later. Save and sign puts your name on it." : "Saving puts your name on the note as its signer. What it said before is kept."}
          </p>
          {keys.map((k) => {
            const s = SOAP_SECTIONS.find((x) => x.title.toLowerCase() === k);
            const edited = changed.includes(k as never);
            const set = (v: string) => setText((t) => ({ ...t, [k]: v }));
            return (
              <section key={k} ref={(el) => { boxes.current[k] = el; }} className="scroll-mt-4 rounded-lg border bg-card">
                <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
                  {s ? <SoapLetterBadge letter={s.letter} status={text[k]?.trim() ? "complete" : "active"} /> : <FileText className="h-5 w-5 text-primary" />}
                  <span className="text-sm font-semibold">{LABEL[k]}</span>
                  {s && <span className="text-xs text-muted-foreground">{s.hint}</span>}
                  <span className="ml-auto flex items-center gap-2">
                    {edited && (
                      <>
                        <Badge variant="outline" className="border-amber-500/50 text-amber-700 dark:text-amber-400">Changed</Badge>
                        <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={() => set(was(k))}><RotateCcw className="h-3.5 w-3.5" /> Put back</Button>
                      </>
                    )}
                    {s && <SoapTemplateButton sources={["note"]} contextTypes={CONTEXT[k]} currentText={text[k]}
                      onInsert={(v) => setText((t) => ({ ...t, [k]: t[k]?.trim() ? `${t[k]}\n${v}` : v }))} />}
                  </span>
                </div>
                <div className="p-3">
                  <SmartPhraseTextarea aria-label={LABEL[k]} isNursing={isNursingNote(note)} value={text[k] ?? ""} onChange={set}
                    rows={Math.max(soap ? 4 : 14, lines(text[k] ?? "") + 1)} className="resize-y text-base leading-relaxed [field-sizing:content]"
                    style={{ minHeight: soap ? "7rem" : "20rem" }} />
                </div>
              </section>
            );
          })}
          <div>
            <FieldLabel>Why you are changing it (optional)</FieldLabel>
            <Input data-tour-id="addendum-reason" value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. transcription error, result received after signing" />
          </div>
        </div>
      </WorkspaceSheet>
    </div>
  );
}

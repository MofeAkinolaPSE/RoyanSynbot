import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, ShieldAlert } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cleanNoteText } from "@/lib/note-text";
import { summariseSoap } from "@/lib/soap-format";
import { FieldLabel } from "./soap-shared";

/**
 * Add a correction to a signed clinical note.
 *
 * This is the ONLY way to change what a note says. The original is never
 * rewritten — there is deliberately no PATCH/PUT/DELETE for
 * royan_encounter_notes anywhere in the stack.
 *
 *   "don't alter, no alteration... this is what they are requesting in court.
 *    You can't be changing what you have written four, five years ago."
 *
 * The dialog shows the original above the input so the clinician is amending
 * something they can see, and states plainly that both versions persist.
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
  const changed = keys.filter((k) => (text[k] ?? "") !== was(k));

  const mut = useMutation({
    mutationFn: () =>
      api.hospital.clinical.correctNote(encounterId, note.id, {
        ...Object.fromEntries(changed.map((k) => [k, text[k]])),
        reason: reason.trim() || undefined,
      }),
    onSuccess: (r: any) => {
      if ((unsigned || note?.external_source) && !r?.signed) toast({ title: "Saved, but not signed", description: "Your login is not linked to a staff record. Ask an administrator to link it, then save the note again.", variant: "destructive" });
      else toast(unsigned ? { title: "Note signed" } : { title: "Note modified", description: "It is marked as modified; what it said before is kept in its history." });
      setReason("");
      onAdded?.();
      onOpenChange(false);
    },
    onError: (e: any) =>
      toast({ title: "Could not save the note", description: e?.message ?? "Please try again.", variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{unsigned ? "Complete the note" : "Modify note"}</DialogTitle>
          <DialogDescription>
            {unsigned ? "Finish the note below, then save and sign it." : "Edit the note below. Change as much or as little as you need. It will show as modified, with your name and the time."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <p className="text-amber-800 dark:text-amber-300">
            This note is part of the medical record. What it said before is kept, and can be read from the note.
          </p>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-3 pr-2">
            {keys.map((k) => (
              <div key={k}>
                <FieldLabel>{LABEL[k]}</FieldLabel>
                <Textarea rows={k === "content" ? 8 : 4} value={text[k] ?? ""} className="text-xs"
                  onChange={(e) => setText((t) => ({ ...t, [k]: e.target.value }))} />
              </div>
            ))}
            <div>
              <FieldLabel>Why you are changing it (optional)</FieldLabel>
              <Input
                data-tour-id="addendum-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. transcription error, result received after signing"
                className="h-8 text-xs"
              />
            </div>
          </div>
        </ScrollArea>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          {/* never greyed out: a button that cannot be pressed does not say why (client, 18 Dec 2026) */}
          <Button size="sm" disabled={mut.isPending} onClick={() => changed.length || unsigned ? mut.mutate() : toast({ title: "Nothing has been changed yet", description: "Edit any part of the note, then press Save and sign." })}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Save and sign
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

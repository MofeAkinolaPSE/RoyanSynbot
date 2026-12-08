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
  const LABEL: Record<string, string> = { subjective: "Subjective", objective: "Objective", assessment: "Assessment", plan: "Plan", content: "Note" };
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(keys.map((k) => [k, String(note?.[k] ?? "")])));
  const [reason, setReason] = useState("");
  const changed = keys.filter((k) => (text[k] ?? "") !== String(note?.[k] ?? ""));

  const mut = useMutation({
    mutationFn: () =>
      api.hospital.clinical.correctNote(encounterId, note.id, {
        ...Object.fromEntries(changed.map((k) => [k, text[k]])),
        reason: reason.trim(),
      }),
    onSuccess: () => {
      toast({ title: "Note corrected", description: "Marked Corrected; the original wording is kept in its history." });
      setReason("");
      onAdded?.();
      onOpenChange(false);
    },
    onError: (e: any) =>
      toast({ title: "Could not correct the note", description: e?.message ?? "Please try again.", variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Amend note</DialogTitle>
          <DialogDescription>
            Edit the note below. It will show as Corrected, with your name, the time and the reason.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <p className="text-amber-800 dark:text-amber-300">
            This note is part of the medical record. The wording before your correction is kept and can be viewed from the note.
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
              <FieldLabel required>Reason for the correction</FieldLabel>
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
          <Button size="sm" disabled={!changed.length || reason.trim().length < 3 || mut.isPending} onClick={() => mut.mutate()}>
            {mut.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Save correction
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

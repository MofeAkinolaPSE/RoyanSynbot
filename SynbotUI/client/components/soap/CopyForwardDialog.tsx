import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CornerUpRight, Loader2, Lock } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { draftToSections, parseNoteToSections, summariseSoap, type AppliedSections } from "@/lib/soap-format";

/**
 * Copy a previous note forward into this encounter's note — the client's second
 * headline ask: "a patient comes Monday... another appointment Wednesday...
 * instead of writing the entire note again, copy forward that Monday note...
 * then just input any new information."
 *
 * Shows the patient's prior notes (the current encounter excluded), newest
 * first, each with a one-line synopsis so the right one is found without
 * opening it. Applying carries the full S/O/A/P and the diagnoses forward; it
 * does NOT re-issue the previous visit's orders (those belong to that visit).
 */
export function CopyForwardDialog({
  open,
  onOpenChange,
  patientId,
  currentEncounterId,
  onApply,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  patientId?: string | number;
  currentEncounterId: string | number;
  onApply: (sections: AppliedSections) => void;
}) {
  const { toast } = useToast();
  const [selected, setSelected] = useState<any | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["copy-forward-notes", patientId],
    queryFn: () => api.hospital.clinical.listPatientNotes(patientId!, { limit: 50 }),
    enabled: open && patientId != null,
    staleTime: 60_000,
  });

  // notes not signed yet, the doctor's own and colleagues', on any visit (client, 24 Dec 2026)
  const { data: drafts } = useQuery({
    queryKey: ["copy-forward-drafts", patientId, currentEncounterId],
    queryFn: () => api.hospital.queue.patientNoteDrafts(patientId!, currentEncounterId),
    enabled: open && patientId != null,
    staleTime: 30_000,
  });

  const notes: any[] = useMemo(() => {
    const rows: any[] = data?.notes ?? [];
    // Exclude the note(s) from the encounter being written right now.
    const signed = rows.filter((n) => String(n.encounter_id) !== String(currentEncounterId));
    const unsigned = (drafts?.drafts ?? []).map((d: any) => {
      const s = draftToSections(d.draft);
      return { id: `draft-${d.encounter_id}-${d.user_id}`, unsigned: true, draft: d.draft, author_name: d.mine ? "You" : d.user_name,
        created_at: d.saved_at, here: String(d.encounter_id) === String(currentEncounterId),
        note_title: s.chief_complaint ? `Note not signed yet: ${s.chief_complaint}` : "Note not signed yet",
        summary: [s.assessment, s.plan].filter(Boolean).join(" · ") || s.hpc || "" };
    });
    return [...unsigned, ...signed];
  }, [data, drafts, currentEncounterId]);

  const copy = () => {
    if (!selected) return;
    const sections = selected.unsigned ? draftToSections(selected.draft) : parseNoteToSections(selected);
    onApply(sections);
    const dx = sections.diagnoses?.length ?? 0;
    toast({
      title: "Note copied forward",
      description: `Carried the previous note${dx ? ` and ${dx} diagnosis${dx === 1 ? "" : "es"}` : ""} into this encounter. Orders are not carried — re-order as needed.`,
    });
    onOpenChange(false);
    setSelected(null);
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) setSelected(null); }}>
      <DialogContent className="flex max-h-[90vh] max-w-2xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Copy a previous note forward</DialogTitle>
          <DialogDescription>
            Pick an earlier note, signed or not yet signed. Its subjective, objective, assessment, plan and diagnoses are
            copied into this encounter's note for you to adjust. Orders and signatures are not carried forward.
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="min-h-0 flex-1 rounded-md border">
          {patientId == null ? (
            <p className="p-4 text-sm text-muted-foreground">No patient is linked to this note.</p>
          ) : isLoading ? (
            <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading previous notes…
            </div>
          ) : notes.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              This patient has no earlier notes to copy forward.
            </p>
          ) : (
            <ul className="divide-y">
              {notes.map((n) => {
                const isSel = selected && String(selected.id) === String(n.id);
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(n)}
                      className={cn("flex w-full flex-col gap-1 px-3 py-2 text-left hover:bg-muted", isSel && "bg-muted")}
                    >
                      <span className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-medium">
                          {n.note_title || (n.note_type ? String(n.note_type).replace(/_/g, " ") : "Clinical note")}
                        </span>
                        {n.unsigned && (
                          <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300">
                            not signed{n.here ? " · this visit" : ""}
                          </Badge>
                        )}
                        {!!n.signed_at && (
                          <Badge variant="outline" className="gap-0.5 border-green-500/30 bg-green-500/15 text-xs text-green-700 dark:text-green-400">
                            <Lock className="h-2.5 w-2.5" /> signed
                          </Badge>
                        )}
                        <span className="text-muted-foreground">
                          {n.author_name ? `${n.author_name} · ` : ""}
                          {n.created_at ? new Date(n.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : ""}
                        </span>
                      </span>
                      <span className="line-clamp-2 whitespace-pre-wrap text-xs text-foreground">
                        {(n.unsigned ? n.summary : summariseSoap(n)) || "—"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </ScrollArea>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" className="gap-1.5" disabled={!selected} onClick={copy}>
            <CornerUpRight className="h-4 w-4" /> Copy forward
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

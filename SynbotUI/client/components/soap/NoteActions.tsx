/**
 * What a person can do with a note, the same on every screen that shows one (client, 18 Dec 2026): the writer completes it
 * or modifies it, and so can any doctor (a nurse: a nurses' note). Whoever modifies it signs it; any doctor, nurse or physiotherapist adds an addendum, also to an earlier visit's note or one from Hope.
 * The addendum is dated and signed by whoever adds it, and stands under the note, whose own words do not change.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FilePlus2, FileSignature, Loader2, PenLine } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cleanNoteText } from "@/lib/note-text";
import { summariseSoap } from "@/lib/soap-format";
import { cn } from "@/lib/utils";
import { AddendumDialog } from "./AddendumDialog";

const CLINICIANS = ["doctor", "nurse", "physiotherapist", "admin"];
const at = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

/** Signed, waiting for its writer, or a note that came from Hope (which kept no signatures). */
export const noteState = (n: any): "signed" | "unsigned" | "hope" => (n?.signed_at ? "signed" : n?.external_source ? "hope" : "unsigned");

/** Everything that shows notes reads them again after one changes. */
export function useNotesChanged() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ predicate: (q) => /note|story|profile|activity|encounter|visit/.test(String(q.queryKey[0] ?? "")) });
}

export function NoteActions({ note, encounterId, onChanged, className, strong, only }: {
  note: any; encounterId?: string | number; onChanged?: () => void; className?: string; strong?: boolean;
  /** Only the Edit / Modify button, on a folded line or a short list, so a nurse sees it without opening the note (28 Dec 2026). */
  only?: "modify";
}) {
  const { roles } = useAuth();
  const refresh = useNotesChanged();
  const [open, setOpen] = useState<"modify" | "add" | null>(null);
  const visit = note?.encounter_id ?? encounterId;
  const { toast } = useToast();
  // the writer's own note, saved and not signed yet: signed as it stands, in one press (client, 21 Dec 2026)
  const sign = useMutation({
    mutationFn: () => api.hospital.clinical.correctNote(visit!, note.id, { sign: true }),
    onSuccess: (r: any) => {
      toast(r?.signed ? { title: "Note signed" } : { title: "Not signed", description: "Your login is not linked to a staff record. Ask an administrator to link it.", variant: "destructive" });
      refresh(); onChanged?.();
    },
    onError: (e: any) => toast({ title: "Not signed", description: e?.message ?? "Please try again.", variant: "destructive" }),
  });
  if (!note?.id || !visit) return null;
  const clinician = (roles ?? []).some((r: string) => CLINICIANS.includes(String(r).toLowerCase()));
  if (!note.mine && !clinician) return null;
  const done = () => { refresh(); onChanged?.(); };
  const unsigned = noteState(note) === "unsigned";
  const size = strong ? "h-8 gap-1.5" : "h-7 gap-1 px-2 text-xs";
  return (
    <span className={cn("inline-flex flex-wrap gap-1.5", className)} onClick={(e) => e.stopPropagation()}>
      {(note.can_modify ?? note.mine) && (
        <Button type="button" size="sm" variant={strong && !unsigned ? "default" : "outline"} className={size} data-tour-id="note-amend-button" onClick={() => setOpen("modify")}>
          <PenLine className="h-3.5 w-3.5" /> {unsigned ? "Edit" : strong ? "Modify this note" : "Modify"}
        </Button>
      )}
      {!only && unsigned && note.mine && (
        <Button type="button" size="sm" className={size} disabled={sign.isPending} onClick={() => sign.mutate()}>
          {sign.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSignature className="h-3.5 w-3.5" />} Sign
        </Button>
      )}
      {!only && clinician && !(unsigned && note.mine) && (
        <Button type="button" size="sm" variant="outline" className={cn(size, "bg-card")} data-tour-id="note-addendum-button" onClick={() => setOpen("add")}>
          <FilePlus2 className="h-3.5 w-3.5" /> Add addendum
        </Button>
      )}
      {open === "modify" && <AddendumDialog open onOpenChange={(v) => !v && setOpen(null)} encounterId={visit} note={note} onAdded={done} />}
      {open === "add" && <AddToNote encounterId={visit} note={note} onClose={() => setOpen(null)} onAdded={done} />}
    </span>
  );
}

function AddToNote({ encounterId, note, onClose, onAdded }: { encounterId: string | number; note: any; onClose: () => void; onAdded: () => void }) {
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const add = useMutation({
    mutationFn: () => api.hospital.clinical.addNoteAddendum(encounterId, note.id, { content: text.trim(), reason: reason.trim() || undefined }),
    onSuccess: () => { toast({ title: "Addendum added", description: "It is under the note, with your name and the time." }); onAdded(); onClose(); },
    onError: (e: any) => toast({ title: "Not added", description: e?.message ?? "Please try again.", variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Add an addendum</DialogTitle>
          <DialogDescription>The note stays as it is. What you write goes under it with your name and the time.</DialogDescription>
        </DialogHeader>
        <div className="max-h-48 overflow-y-auto rounded-md border bg-muted/30 px-3 py-2">
          <p className="text-xs text-muted-foreground">{[note.author_name, at(note.created_at)].filter(Boolean).join(" · ")}</p>
          <p className="whitespace-pre-wrap text-sm">{cleanNoteText(summariseSoap(note)) || cleanNoteText(note.content) || "—"}</p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="add-text">What to add</Label>
          <Textarea id="add-text" autoFocus rows={6} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="add-why">Why (optional)</Label>
          <Input id="add-why" placeholder="e.g. result received after the visit" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={add.isPending} onClick={() => text.trim() ? add.mutate() : toast({ title: "Write what to add first" })}>
            {add.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save and sign</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What was added to a note, under it. */
export function Addenda({ note }: { note: any }) {
  const list: any[] = (note?.addenda ?? []).filter((a: any) => a.kind !== "original");
  if (!list.length) return null;
  return (
    <>
      {list.map((a) => (
        <p key={a.id} className="mt-1.5 whitespace-pre-wrap border-l-2 border-amber-500/60 pl-2 text-sm">
          <span className="text-xs text-muted-foreground">Addendum {at(a.created_at)}{a.author_name ? ` by ${a.author_name}` : ""}{a.reason ? ` (${a.reason})` : ""}: </span>{cleanNoteText(a.content)}
        </p>
      ))}
    </>
  );
}

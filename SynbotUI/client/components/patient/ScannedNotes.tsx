/**
 * Scanned physician notes (client, 17 Dec 2026): doctors still write on paper. The page is scanned or photographed,
 * chosen here, and kept on the patient's record and the visit. Photos are made smaller first; 5 MB is the limit.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Camera, FileImage, Loader2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StaffNameInput } from "@/components/shared/StaffNameInput";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { shrinkImage } from "@/lib/shrink-image";
import { cn } from "@/lib/utils";

const KINDS = [["physician_note", "Physician note"], ["nursing_note", "Nursing note"], ["consent_form", "Signed consent form"],
  ["outside_result", "Result from outside"], ["referral", "Referral letter"], ["other", "Other document"]] as const;
const LIMIT = 5 * 1024 * 1024;
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });

export function ScannedNoteDialog({ open, onOpenChange, patientId, patientName, encounterId, visitLabel, writtenBy, offerFinish, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; patientId: number; patientName?: string; encounterId?: number | null;
  /** "17 Dec 2026, OPD": which visit the page is put on. */
  visitLabel?: string; onSaved?: () => void;
  /** The doctor whose sheet it is, when known. */
  writtenBy?: string | null;
  /** A doctor who writes on paper never ends the visit in Roy: offer to, when there is nothing for the pharmacy. */
  offerFinish?: boolean;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [kind, setKind] = useState<string>("physician_note");
  const [by, setBy] = useState("");
  const [on, setOn] = useState(today());
  const [comment, setComment] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [finish, setFinish] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setKind("physician_note"); setBy(writtenBy ?? ""); setFinish(false); setOn(today()); setComment(""); setFiles([]); } }, [open]);      // eslint-disable-line react-hooks/exhaustive-deps

  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    const ready: File[] = [], refused: string[] = [];
    for (const f of Array.from(list)) {
      const small = await shrinkImage(f);
      if (small.size > LIMIT) refused.push(`${f.name} (${size(small.size)})`); else ready.push(small);
    }
    setFiles((x) => [...x, ...ready]);
    setBusy(false);
    if (refused.length) toast({ title: "Too large, 5 MB is the limit", description: `${refused.join(", ")}. Scan it at 150 dpi, or one page at a time.`, variant: "destructive" });
  };

  const save = useMutation({
    mutationFn: async () => {
      const left: File[] = [], why: string[] = [];
      for (const f of files) {
        try {
          await api.hospital.clinical.addScannedNote({ patient_id: patientId, encounter_id: encounterId ?? undefined, kind, written_by: by, written_on: on, comment }, f);
        } catch (e: any) { left.push(f); why.push(e?.message ?? "Not saved"); }
      }
      if (finish && !left.length && encounterId) {
        try { await api.hospital.queue.endConsultation(encounterId, { on_paper: true }); }
        catch (e: any) { toast({ title: "The sheet is saved, but the visit was not ended", description: e?.message, variant: "destructive" }); }
      }
      return { left, why };
    },
    onSuccess: ({ left, why }) => {
      const done = files.length - left.length;
      if (done) {
        toast({ title: done === 1 ? "Added to the record" : `${done} pages added to the record` });
        for (const k of ["encounter-story", "stay-activity", "patient-documents-index", "paper-clinic", "clinical-queue"]) void qc.invalidateQueries({ queryKey: [k] });
        onSaved?.();
      }
      setFiles(left);
      if (left.length) toast({ title: `${left.length} not added`, description: Array.from(new Set(why)).join("; "), variant: "destructive" });
      else onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a scanned note</DialogTitle>
          <DialogDescription>{[patientName, visitLabel].filter(Boolean).join(" · ") || "Kept on the patient's record."}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <button type="button" disabled={busy} onClick={() => pick.current?.click()}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void add(e.dataTransfer.files); }}
            className="flex w-full flex-col items-center gap-1 rounded-md border-2 border-dashed p-6 text-sm hover:border-primary hover:bg-primary/5">
            {busy ? <Loader2 className="h-6 w-6 animate-spin" /> : <Upload className="h-6 w-6 text-primary" />}
            <span className="font-medium">Choose the scanned page, or drop it here</span>
            <span className="text-xs text-muted-foreground">Pictures or PDF, up to 5 MB each. Photos are made smaller for you.</span>
          </button>
          <Button type="button" variant="outline" className="h-11 w-full gap-2" disabled={busy} onClick={() => camera.current?.click()}><Camera className="h-5 w-5" /> Take a picture with this phone</Button>
          <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" aria-label="Camera"
            onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
          <input ref={pick} type="file" multiple accept="image/*,application/pdf" className="hidden" aria-label="Scanned pages"
            onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
          {files.length > 0 && (
            <ul className="space-y-1">
              {files.map((f, i) => (
                <li key={`${f.name}${i}`} className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
                  <FileImage className="h-4 w-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{size(f.size)}</span>
                  <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((_, n) => n !== i))} className="rounded p-1 hover:bg-muted"><X className="h-3.5 w-3.5" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="scan-kind">What it is</Label>
              <select id="scan-kind" value={kind} onChange={(e) => setKind(e.target.value)} className="h-9 w-full rounded-md border bg-background px-3 text-sm">
                {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div className="space-y-1"><Label htmlFor="scan-date">Date on the page</Label>
              <Input id="scan-date" type="date" className="h-9" max={today()} value={on} onChange={(e) => setOn(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="scan-by">Written by</Label>
              <StaffNameInput id="scan-by" kind={kind === "nursing_note" ? "nurse" : "doctor"} value={by} onChange={(v) => setBy(v)} /></div>
            <div className="space-y-1"><Label htmlFor="scan-comment">Remark</Label>
              <Input id="scan-comment" className="h-9" maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Optional" /></div>
          </div>
          {offerFinish && kind === "physician_note" && (
            <label className="flex items-start gap-2 rounded-md border p-3 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={finish} onChange={(e) => setFinish(e.target.checked)} />
              <span>The doctor has finished and prescribed no medicine: end the visit
                <span className="block text-xs text-muted-foreground">Leave it unticked when the pharmacy still has to enter a prescription from this sheet.</span></span>
            </label>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!files.length || busy || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{files.length > 1 ? `Save ${files.length} pages` : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Opens the page in a new tab (the file needs the sign-in, so it is fetched and shown from memory). */
export async function openScannedNote(id: number) {
  const tab = window.open("", "_blank");
  try {
    const url = URL.createObjectURL(await api.hospital.clinical.scannedNoteFile(id));
    if (tab) tab.location.href = url; else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 600_000);
  } catch (e: any) {
    tab?.close();
    window.alert(e?.message ?? "The page could not be opened");
  }
}

export function OpenScannedNote({ id, className }: { id: number; className?: string }) {
  return (
    <Button size="sm" variant="outline" className={cn("h-7 gap-1.5 text-xs", className)} onClick={() => void openScannedNote(id)}>
      <FileImage className="h-3.5 w-3.5" /> Open the page
    </Button>
  );
}

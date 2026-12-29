import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeOff, Loader2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

/** Taking a study off Recent studies (client, 29 Dec 2026), for admin and management: test images, a study sent twice,
 *  images of the wrong patient. The images stay on the image server untouched; the row is hidden with who and why,
 *  and Hidden studies shows it again. The scan order and its report are taken off with Remove scan. */

const REASONS = ["Test images", "Sent twice", "Wrong patient", "Not ours"];
const day = (v?: string | null) => (v && v.length >= 8 ? `${v.slice(6, 8)}/${v.slice(4, 6)}/${v.slice(0, 4)}` : "");

export function HideStudyDialog({ study, hasOrder, onClose }: { study: { id: string; patient_name?: string | null; description?: string | null }; hasOrder: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => api.hospital.radiology.hideStudy(study.id, reason.trim()),
    onSuccess: () => {
      toast({ title: "Taken off the list", description: "The images are still on the image server. Hidden studies shows it again." });
      void qc.invalidateQueries({ queryKey: ["pacs-recent"] });
      void qc.invalidateQueries({ queryKey: ["pacs-hidden"] });
      onClose();
    },
    onError: (e: any) => toast({ title: "Could not take it off", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Take this study off the list?</DialogTitle>
          <DialogDescription>{study.patient_name || "Unknown patient"}{study.description ? ` · ${study.description}` : ""}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p>It leaves Recent studies. The images stay on the image server, and it can be shown again from <b>Hidden studies</b>.</p>
          {hasOrder && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950 dark:bg-amber-950/30 dark:text-amber-100">
            It has a scan order. To take the order, its report and its charge off the patient's record too, use <b>Remove scan</b> in the same menu.</p>}
          <div className="flex flex-wrap gap-1.5">{REASONS.map((r) => (
            <button key={r} type="button" onClick={() => setReason(r)} aria-pressed={reason === r}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${reason === r ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary"}`}>{r}</button>))}</div>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="Why it is being taken off" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Keep it</Button>
          <Button variant="destructive" disabled={reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>
            {m.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Take it off the list</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HiddenStudiesButton() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ["pacs-hidden"], queryFn: () => api.hospital.radiology.hiddenStudies(), staleTime: 60_000, retry: false });
  const show = useMutation({
    mutationFn: (id: string) => api.hospital.radiology.showStudy(id),
    onSuccess: () => { toast({ title: "Back on the list" }); void qc.invalidateQueries({ queryKey: ["pacs-recent"] }); void qc.invalidateQueries({ queryKey: ["pacs-hidden"] }); },
    onError: (e: any) => toast({ title: "Could not show it again", description: e?.message, variant: "destructive" }),
  });
  const rows: any[] = data?.studies ?? [];
  if (!rows.length) return null;
  return (
    <>
      <Button size="sm" variant="outline" className="h-9 gap-1.5" onClick={() => setOpen(true)}><EyeOff className="h-4 w-4" /> Hidden studies ({rows.length})</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>Hidden studies</DialogTitle>
            <DialogDescription>Taken off Recent studies by admin. The images are still on the image server.</DialogDescription></DialogHeader>
          <div className="divide-y text-sm">{rows.map((r) => (
            <div key={r.study_id} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-medium">{r.patient_name || "Unknown"} <span className="font-mono text-xs text-muted-foreground">{r.patient_id}</span></p>
                <p className="text-xs text-muted-foreground">{[r.description, day(r.study_date)].filter(Boolean).join(" · ")}</p>
                <p className="text-xs">"{r.reason}" · {r.hidden_by_name || "admin"}, {new Date(r.hidden_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</p>
              </div>
              <Button size="sm" variant="outline" className="h-8 shrink-0 gap-1" disabled={show.isPending} onClick={() => show.mutate(r.study_id)}><Undo2 className="h-3.5 w-3.5" /> Show again</Button>
            </div>))}</div>
        </DialogContent>
      </Dialog>
    </>
  );
}

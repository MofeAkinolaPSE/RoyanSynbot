/**
 * Correct vitals after they are saved, the same on every screen that shows them (client, 23 Dec 2026: "inability to edit
 * vital signs once saved"). The reading keeps its time and who took it; it is marked corrected, and what it said before
 * is kept in the audit log. Vitals brought over from Hope are not changed.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, PenLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const FIELDS: [string, string, string][] = [
  ["bp_systolic", "BP upper (mmHg)", "120"], ["bp_diastolic", "BP lower (mmHg)", "80"], ["temperature", "Temperature (°C)", "36.8"],
  ["pulse", "Pulse (bpm)", "80"], ["respiratory_rate", "Resp. rate (/min)", "16"], ["spo2", "SpO₂ (%)", "98"],
  ["weight", "Weight (kg)", "70"], ["height", "Height (cm)", "170"], ["pain_score", "Pain (0-10)", "0"],
  ["gcs", "GCS (3-15)", "15"], ["blood_glucose", "Blood glucose (mmol/L)", "5.5"],
];
const text = (v: any) => (v === null || v === undefined ? "" : String(Number.isFinite(Number(v)) ? Number(v) : v));
const at = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** "corrected by X, 23 Dec 15:02" under a reading that was corrected. */
export function VitalsCorrected({ v, className }: { v: any; className?: string }) {
  if (!v?.corrected_at) return null;
  return <span className={cn("text-xs text-blue-700 dark:text-blue-400", className)} title={v.correction_reason ?? undefined}>corrected{v.corrected_by ? ` by ${v.corrected_by}` : ""}, {at(v.corrected_at)}</span>;
}

export function EditVitals({ vitals, onSaved, className, label = "Edit" }: { vitals: any; onSaved?: () => void; className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  if (!vitals?.id || vitals.external_source) return null;
  return (
    <>
      <Button type="button" size="sm" variant="outline" className={cn("h-7 gap-1 px-2 text-xs", className)} title="Correct these vitals"
        data-tour-id="vitals-edit" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <PenLine className="h-3.5 w-3.5" /> {label}
      </Button>
      {open && <EditVitalsDialog vitals={vitals} onClose={() => setOpen(false)} onSaved={onSaved} />}
    </>
  );
}

function EditVitalsDialog({ vitals, onClose, onSaved }: { vitals: any; onClose: () => void; onSaved?: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const start = Object.fromEntries([...FIELDS.map(([k]) => [k, text(vitals[k])]), ["notes", vitals.notes ?? ""]]);
  const [form, setForm] = useState<Record<string, string>>(start);
  const [reason, setReason] = useState("");
  const changed = Object.keys(form).filter((k) => form[k].trim() !== String(start[k]).trim());
  const save = useMutation({
    mutationFn: () => api.hospital.nursing.correctVitals(vitals.id, {
      ...Object.fromEntries(changed.map((k) => [k, k === "notes" ? form[k].trim() || null : form[k].trim() === "" ? null : Number(form[k])])),
      reason: reason.trim() || undefined,
    }),
    onSuccess: () => {
      toast({ title: "Vitals corrected", description: "The reading keeps its time; what it said before is kept." });
      // every screen that shows vitals reads them again
      void qc.invalidateQueries({ predicate: (q) => /vital|encounter|nurs|bed|ward|patient|profile|queue|stay|emergency|opd|chart|flowsheet|anc|clinic|story|doctor/i.test(JSON.stringify(q.queryKey)) });
      onSaved?.();
      onClose();
    },
    onError: (e: any) => toast({ title: "Not corrected", description: e?.message ?? "Please try again.", variant: "destructive" }),
  });
  const bad = changed.some((k) => k !== "notes" && form[k].trim() !== "" && !Number.isFinite(Number(form[k])));
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Correct vitals</DialogTitle>
          <DialogDescription>
            Taken {at(vitals.recorded_at)}{vitals.recorded_by_name ? ` by ${vitals.recorded_by_name}` : ""}. Change what was wrong; empty a box to clear it.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {FIELDS.map(([k, l, ph]) => (
            <div key={k} className="space-y-1">
              <Label htmlFor={`cv-${k}`} className={cn("text-xs", changed.includes(k) && "font-semibold text-amber-700 dark:text-amber-400")}>{l}</Label>
              <Input id={`cv-${k}`} type="number" inputMode="decimal" step="any" placeholder={ph} value={form[k]} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />
            </div>
          ))}
        </div>
        <div className="space-y-1">
          <Label htmlFor="cv-notes" className="text-xs">Remark</Label>
          <Input id="cv-notes" value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cv-why" className="text-xs">Why (optional)</Label>
          <Input id="cv-why" placeholder="e.g. typed 164 for 146" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={save.isPending} onClick={() => !changed.length ? toast({ title: "Nothing has been changed yet" }) : bad ? toast({ title: "Type numbers only in the readings" }) : save.mutate()}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save the correction
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

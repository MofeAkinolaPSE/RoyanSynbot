/**
 * Taking a test / filler entry off a patient's record (walkthrough, 9 Dec 2026). Admin and management only.
 *
 * A real patient was used for training and filler tests landed on their record. Remove takes the entry (and its
 * results) out of every list and report; it is kept whole with who removed it and why, and can be put back.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";

export type RemovableKind = "lab" | "scan" | "note" | "prescription";
const ROLES = ["admin", "management"];
const WHAT: Record<RemovableKind, string> = { lab: "lab test and its results", scan: "scan and its report", note: "note", prescription: "prescription" };

export function useCanRemoveRecords() {
  const { roles } = useAuth();
  return roles.some((r) => ROLES.includes(r));
}

export function RemoveFromRecordButton({ kind, id, label, onRemoved, className }: {
  kind: RemovableKind; id: number | string; label: string; onRemoved?: () => void; className?: string;
}) {
  const allowed = useCanRemoveRecords();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("Test entry made during staff training - not this patient's");
  const m = useMutation({
    mutationFn: () => api.hospital.billing.removeRecordEntry(kind, id, reason.trim()),
    onSuccess: () => {
      toast.success(`Removed from the record: ${label}`);
      setOpen(false);
      void qc.invalidateQueries();
      onRemoved?.();
    },
    onError: (e: any) => toast.error(e?.message || "Could not remove it"),
  });
  if (!allowed) return null;
  return (
    <>
      <Button size="sm" variant="ghost" className={className ?? "h-7 gap-1 px-2 text-xs text-red-600 hover:bg-red-50 hover:text-red-700"}
              onClick={(e) => { e.stopPropagation(); setOpen(true); }} title="Admin: take this test / filler entry off the patient's record">
        <Trash2 className="h-3 w-3" /> Remove (test entry)
      </Button>
      {open && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-w-md" onClick={(e) => e.stopPropagation()}>
            <DialogHeader><DialogTitle>Remove from the patient's record?</DialogTitle></DialogHeader>
            <div className="space-y-2 text-sm">
              <p><span className="font-medium">{label}</span>: the {WHAT[kind]} will no longer show in the patient's history, queues or reports.</p>
              <p className="text-xs text-muted-foreground">Only for entries that are not the patient's (training, filler, wrong patient). It is kept, with your name and the reason, and an admin can put it back. A bill that charged it is not changed: revise the bill if needed.</p>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Why it is being removed" />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>Keep it</Button>
              <Button variant="destructive" disabled={reason.trim().length < 5 || m.isPending} onClick={() => m.mutate()}>Remove from record</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/**
 * Admin only: take a mistaken or test visit off the queue and out of the patient's record, with everything in it
 * (walkthrough, 10 Dec 2026). Unpaid bills are voided so the books reverse them; refused when money was taken or a drug
 * was dispensed. Kept whole, and can be put back from the patient's record (Removed entries).
 */
export function RemoveVisitButton({ encounterId, label, onRemoved, className, compact }: {
  encounterId: number | string; label: string; onRemoved?: () => void; className?: string; compact?: boolean;
}) {
  const { roles } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("Test visit made during staff training - not a real visit");
  const m = useMutation({
    mutationFn: () => api.hospital.billing.removeVisit(encounterId, reason.trim()),
    onSuccess: (r) => {
      toast.success(`Visit removed: ${label}`, { description: r.voided_bills ? `${r.voided_bills} unpaid bill(s) voided.` : undefined });
      setOpen(false);
      void qc.invalidateQueries();
      onRemoved?.();
    },
    onError: (e: any) => toast.error("Could not remove the visit", { description: e?.message }),
  });
  if (!roles.includes("admin")) return null;
  return (
    <>
      <Button size="sm" variant="outline" title="Admin: remove this visit - a mistake or a test"
              className={className ?? "h-8 gap-1 border-red-300 px-2 text-xs text-red-700 hover:bg-red-50 hover:text-red-800"}
              onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <Trash2 className="h-3.5 w-3.5" />{compact ? "" : " Remove"}
      </Button>
      {open && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-w-md" onClick={(e) => e.stopPropagation()}>
            <DialogHeader><DialogTitle>Remove this visit?</DialogTitle></DialogHeader>
            <div className="space-y-2 text-sm">
              <p><span className="font-medium">{label}</span> leaves the queue and the patient's record, with everything recorded on it:
                vitals, notes, orders and results, prescriptions, and its bills (unpaid bills are voided, so the books reverse them).</p>
              <p className="text-xs text-muted-foreground">Only for a visit opened by mistake or for testing. It is kept with your name and the reason,
                and can be put back from the patient's record. Not possible once money was received (void the receipt first) or a drug was dispensed (return it first).</p>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Why the visit is being removed" />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>Keep it</Button>
              <Button variant="destructive" disabled={reason.trim().length < 5 || m.isPending} onClick={() => m.mutate()}>Remove the visit</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/** What was removed from this patient's record, with Put back. Shows nothing for other roles or when empty. */
export function RemovedEntries({ patientId }: { patientId?: number | string }) {
  const allowed = useCanRemoveRecords();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["removed-entries", String(patientId)], queryFn: () => api.hospital.billing.removedRecordEntries(patientId),
    enabled: allowed && !!patientId });
  const back = useMutation({
    mutationFn: (id: number) => api.hospital.billing.restoreRecordEntry(id),
    onSuccess: () => { toast.success("Put back on the record"); void qc.invalidateQueries(); },
    onError: (e: any) => toast.error(e?.message || "Could not put it back"),
  });
  const rows = (q.data?.removed ?? []).filter((r: any) => !r.restored_at);
  if (!allowed || !rows.length) return null;
  return (
    <div className="space-y-1 rounded-md border border-dashed border-red-300 p-2 text-xs">
      <div className="font-medium text-red-700">Removed from this record ({rows.length}) - admin only</div>
      {rows.map((r: any) => (
        <div key={r.id} className="flex flex-wrap items-center gap-2">
          <span className="capitalize">{r.kind}:</span><span className="font-medium">{r.label}</span>
          <span className="text-muted-foreground">by {r.removed_by} · {new Date(r.removed_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · {r.reason}</span>
          <Button size="sm" variant="ghost" className="ml-auto h-6 gap-1 px-2 text-xs" disabled={back.isPending} onClick={() => back.mutate(r.id)}>
            <Undo2 className="h-3 w-3" /> Put back
          </Button>
        </div>
      ))}
    </div>
  );
}

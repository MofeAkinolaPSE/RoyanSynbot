/**
 * Taking an entry off a patient's record (walkthrough, 9 Dec 2026): admin and management, and the laboratory for a lab test
 * (client, 19 Dec 2026; a verified result only the Senior Lab Attendant), which also comes off its unpaid bill.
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

export function useCanRemoveRecords(kind?: RemovableKind) {
  const { roles } = useAuth();
  return roles.some((r) => ROLES.includes(r) || (kind === "lab" && (r === "lab" || r === "lab_senior" || r === "nurse")));
}
const LAB_REASONS = ["Ordered by mistake", "Ordered twice", "Wrong patient", "Wrong test"];

export function RemoveFromRecordButton({ kind, id, label, onRemoved, className, short }: {
  kind: RemovableKind; id: number | string; label: string; onRemoved?: () => void; className?: string;
  short?: boolean;      // in a table: the word Remove alone
}) {
  const allowed = useCanRemoveRecords(kind);
  const [open, setOpen] = useState(false);
  const lab = kind === "lab" || kind === "scan";
  const thing = kind === "scan" ? "scan" : "test";
  if (!allowed) return null;
  return (
    <>
      <Button size="sm" variant="ghost" className={className ?? "h-7 gap-1 px-2 text-xs text-red-600 hover:bg-red-50 hover:text-red-700"}
              onClick={(e) => { e.stopPropagation(); setOpen(true); }} title={lab ? `Take this ${thing} and its results off the patient's record` : "Admin: take this test / filler entry off the patient's record"}>
        <Trash2 className="h-3 w-3" /> {short ? "Remove" : kind === "scan" ? "Remove scan" : lab ? "Remove test" : "Remove (test entry)"}
      </Button>
      {open && <RemoveFromRecordDialog kind={kind} id={id} label={label} onClose={() => setOpen(false)} onRemoved={onRemoved} />}
    </>
  );
}

/** The question itself, for a page that opens it from its own button or menu (the Scancare worklist's More, 29 Dec 2026). */
export function RemoveFromRecordDialog({ kind, id, label, onClose, onRemoved }: {
  kind: RemovableKind; id: number | string; label: string; onClose: () => void; onRemoved?: () => void;
}) {
  const open = true;
  const setOpen = (v: boolean) => { if (!v) onClose(); };
  const boss = useCanRemoveRecords();
  const lab = kind === "lab" || kind === "scan";      // both are on a bill, which follows (scans: Scancare, 21 Dec 2026)
  const thing = kind === "scan" ? "scan" : "test";
  const qc = useQueryClient();
  const [reason, setReason] = useState(lab ? "" : "Test entry made during staff training - not this patient's");
  const [keepCharge, setKeepCharge] = useState(false);
  const bill = useQuery({ queryKey: ["removal-charge", kind, String(id)], queryFn: () => api.hospital.billing.removalCharge(id, kind === "scan" ? "scan" : "lab"), enabled: open && lab, staleTime: 0 });
  const c = bill.data;
  const blocked = lab && (!c || c.state === "verified" || (c.state === "settled" && !keepCharge));
  const m = useMutation({
    mutationFn: () => api.hospital.billing.removeRecordEntry(kind, id, reason.trim(), keepCharge),
    onSuccess: (r) => {
      toast.success(`Removed: ${label}`, { description: r.off_bill ? `Its charge is off bill ${r.off_bill}.` : undefined });
      setOpen(false);
      void qc.invalidateQueries();
      onRemoved?.();
    },
    onError: (e: any) => toast.error(e?.message || "Could not remove it"),
  });
  return (
    <>
      {open && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-w-md" onClick={(e) => e.stopPropagation()}>
            <DialogHeader><DialogTitle>{lab ? `Remove this ${thing}?` : "Remove from the patient's record?"}</DialogTitle></DialogHeader>
            {lab ? (
              <div className="space-y-3 text-sm">
                <p><span className="font-medium">{label}</span> {kind === "scan" ? "and its report leave the patient's record, the scan lists, Patients referred and the reports." : "and its results leave the patient's record, the lab's lists and the reports."}</p>
                {bill.isError ? <p className="text-red-700">{(bill.error as any)?.message || "Could not check the bill."}</p>
                  : !c ? <p className="text-muted-foreground">Checking the bill…</p>
                  : c.state === "open" ? <p className="rounded-md border px-3 py-2">₦{Number(c.amount ?? 0).toLocaleString()} comes off bill {c.bill_number}{c.other_lines ? "; the other charges stay." : ", which is then void."}</p>
                  : c.state === "settled" || c.state === "verified" ? (
                    <div className="space-y-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-amber-950 dark:bg-amber-950/30 dark:text-amber-100">
                      <p>{c.message}</p>
                      {boss && c.state === "settled" && <label className="flex items-center gap-2"><input type="checkbox" checked={keepCharge} onChange={(e) => setKeepCharge(e.target.checked)} />Remove the {thing} and leave the bill as it is</label>}
                    </div>
                  ) : <p className="text-muted-foreground">It is not on any bill.</p>}
                <div className="flex flex-wrap gap-1.5">{LAB_REASONS.map((r) => r.replace("Wrong test", `Wrong ${thing}`)).map((r) => (
                  <button key={r} type="button" onClick={() => setReason(r)} aria-pressed={reason === r}
                          className={`rounded-full border px-3 py-1 text-xs font-medium ${reason === r ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary"}`}>{r}</button>))}</div>
                <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder={`Why the ${thing} is being removed`} />
                <p className="text-xs text-muted-foreground">Your name and the reason are kept, and an admin can put it back.{kind === "lab" && " A wrong value is corrected with Amend Result instead."}</p>
              </div>
            ) : <div className="space-y-2 text-sm">
              <p><span className="font-medium">{label}</span>: the {WHAT[kind]} will no longer show in the patient's history, queues or reports.</p>
              <p className="text-xs text-muted-foreground">Only for entries that are not the patient's (training, filler, wrong patient). It is kept, with your name and the reason, and an admin can put it back. A bill that charged it is not changed: revise the bill if needed.</p>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="Why it is being removed" />
            </div>}
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)}>Keep it</Button>
              <Button variant="destructive" disabled={reason.trim().length < 5 || m.isPending || blocked} onClick={() => m.mutate()}>{kind === "scan" ? "Remove scan" : lab ? "Remove test" : "Remove from record"}</Button>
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

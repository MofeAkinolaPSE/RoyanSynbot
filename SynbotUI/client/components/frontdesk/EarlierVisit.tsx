/**
 * The patient still has a visit open from before (client, 21 Dec 2026): a test was not out yet, or the doctor had not read the
 * result. The desk goes on with it, or closes it and opens a new one. Nothing is opened until one of the two is pressed.
 */
import { FolderClock, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useResultsReturn } from "@/components/frontdesk/ResultsReturns";
import { cn } from "@/lib/utils";

export type EarlierVisit = { id: number; queue_number?: string | null; created_at: string; consulting_doctor?: string | null; clinic_specialty?: string | null; still_out?: string | null; ready?: boolean; owed?: number };

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

export function EarlierVisitChoice({ visit, closing, busy, onNew, onContinued, className }: {
  visit: EarlierVisit;
  /** "Close it" was pressed, and the new visit is still being filled in */
  closing?: boolean; busy?: boolean; onNew: () => void; onContinued?: () => void; className?: string;
}) {
  const back = useResultsReturn(onContinued);
  const wait = busy || back.isPending;
  return (
    <div className={cn("space-y-2 rounded-md border border-teal-500/50 bg-teal-500/10 px-3 py-2.5 text-sm", className)} role="status" data-tour-id="earlier-visit">
      <p className="flex items-start gap-1.5 font-semibold">
        <FolderClock className="mt-0.5 h-4 w-4 shrink-0 text-teal-700 dark:text-teal-300" />
        <span>A visit is still open from {new Date(visit.created_at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long" })}{visit.queue_number ? ` (${visit.queue_number})` : ""}</span>
      </p>
      <p>
        {[visit.clinic_specialty, visit.consulting_doctor].filter(Boolean).join(", ")}{(visit.clinic_specialty || visit.consulting_doctor) && ". "}
        {visit.still_out ? `Not out yet: ${visit.still_out}.` : visit.ready ? "The results are ready for the doctor." : "It was not finished."}
        {Number(visit.owed) > 0 && <b> {naira(visit.owed)} is still to pay.</b>}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={wait} onClick={() => back.mutate(visit.id)}>{back.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Continue that visit</Button>
        <Button size="sm" variant={closing ? "default" : "outline"} className={cn(!closing && "bg-card")} aria-pressed={!!closing} disabled={wait} onClick={onNew}>Close it and start a new visit</Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {closing ? "It closes when you register the new visit below. " : ""}Tests still out go on either way, and what is owed stays with the cashier.
      </p>
    </div>
  );
}

/** The same question, where a visit is opened from the queue or from the patient's page. */
export function EarlierVisitDialog({ visit, busy, onNew, onClose }: { visit: EarlierVisit | null; busy?: boolean; onNew: () => void; onClose: () => void }) {
  return (
    <Dialog open={!!visit} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Continue the earlier visit?</DialogTitle>
          <DialogDescription>This patient has a visit that was not finished. No new one has been opened.</DialogDescription>
        </DialogHeader>
        {visit && <EarlierVisitChoice visit={visit} busy={busy} onNew={onNew} onContinued={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

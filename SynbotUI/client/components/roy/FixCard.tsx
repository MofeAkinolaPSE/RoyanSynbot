/**
 * A fix Roy prepared (client, 2 Jan 2027): what it is for, exactly what will change, and Confirm / Not now. Nothing changes
 * until Confirm; if the record changed since the preview the server stops it and the card says so. Shown under Roy's answer
 * in the chat and on the Roy fixes page (backend services/roy_fixes.py).
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Undo2, Wand2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";

export type RoyFix = {
  id: number;
  fix_key: string;
  title: string;
  about?: string;
  target?: string | null;
  changes: string[];
  status: "proposed" | "running" | "done" | "failed" | "rejected" | "expired" | "undone";
  undoable?: boolean;
  can_undo_kind?: boolean;
  reason?: string | null;
  proposed_by?: string | null;
  decided_by?: string | null;
  proposed_at?: string | null;
  decided_at?: string | null;
  result?: { done?: string; undone?: string } | null;
  error?: string | null;
  via?: string;
};

const STATUS: Record<RoyFix["status"], string> = {
  proposed: "Waiting for your decision", running: "Running", done: "Done", failed: "Did not go through",
  rejected: "Not done", expired: "No longer needed", undone: "Undone",
};

export function FixCard({ fix, compact = false, onChange }: { fix: RoyFix; compact?: boolean; onChange?: (f: RoyFix) => void }) {
  const qc = useQueryClient();
  const [card, setCard] = useState<RoyFix>(fix);
  const [error, setError] = useState<string | null>(null);
  const after = (f: RoyFix) => { setCard(f); setError(null); onChange?.(f); void qc.invalidateQueries({ queryKey: ["roy-fixes"] }); };
  const fail = (e: any) => setError(e?.message || "It did not go through");
  const confirm = useMutation({ mutationFn: () => api.admin.royFixes.confirm(card.id), onSuccess: after, onError: (e: any) => {
    fail(e);
    void qc.invalidateQueries({ queryKey: ["roy-fixes"] });
  } });
  const reject = useMutation({ mutationFn: () => api.admin.royFixes.reject(card.id), onSuccess: after, onError: fail });
  const undo = useMutation({
    mutationFn: () => {
      const reason = window.prompt(`Undo "${card.title}"? Why (for the record)?`, "");
      if (!reason || reason.trim().length < 3) throw new Error("Undo needs a reason of a few words");
      return api.admin.royFixes.undo(card.id, reason.trim());
    },
    onSuccess: after, onError: fail,
  });
  const busy = confirm.isPending || reject.isPending || undo.isPending;
  const open = card.status === "proposed";

  return (
    <div className="mt-2 rounded-lg border border-violet-300 bg-background p-3 text-sm dark:border-violet-800" data-tour-id="roy-fix-card">
      <div className="flex items-start gap-2">
        <Wand2 className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{card.title}</p>
          {card.target && <p className="text-xs text-muted-foreground">{card.target}</p>}
        </div>
        <span className={`shrink-0 rounded px-1.5 text-xs font-medium ${card.status === "done" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
          : card.status === "failed" ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200" : "bg-muted text-muted-foreground"}`}>{STATUS[card.status]}</span>
      </div>
      {(open || !compact) && card.changes.length > 0 && (
        <div className="mt-2">
          {open && <p className="text-xs font-medium text-muted-foreground">What will change</p>}
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
            {card.changes.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
        </div>
      )}
      {card.result?.done && <p className="mt-2 flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" />{card.result.done}</p>}
      {card.result?.undone && <p className="mt-1 text-xs text-muted-foreground">Undone: {card.result.undone}</p>}
      {(error || card.error) && <p className="mt-2 flex items-center gap-1 text-xs text-red-700 dark:text-red-300"><XCircle className="h-3.5 w-3.5" />{error || card.error}</p>}
      {open && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" className="h-7 gap-1 text-xs" disabled={busy} onClick={() => confirm.mutate()}>
            {confirm.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />} Confirm
          </Button>
          <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => reject.mutate()}>Not now</Button>
        </div>
      )}
      {card.status === "done" && card.undoable && (
        <Button size="sm" variant="outline" className="mt-2 h-7 gap-1 text-xs" disabled={busy} onClick={() => undo.mutate()}>
          <Undo2 className="h-3 w-3" /> Undo
        </Button>
      )}
    </div>
  );
}

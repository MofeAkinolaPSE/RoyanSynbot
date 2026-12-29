import { useState } from "react";
import {
  Pencil, FlaskConical, Pill, Scan, ShieldAlert, Syringe, Stethoscope, X, AlertTriangle, Loader2, Send,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { DraftOrder } from "@/lib/soap-gate";
import { OrderDialog, type OrderKind } from "./OrderDialog";
import { brand } from "@/lib/identity";

const ORDER_BUTTONS: { kind: OrderKind; label: string; icon: typeof Pill }[] = [
  { kind: "medication", label: "Medication", icon: Pill },
  { kind: "allergy", label: "Allergy", icon: ShieldAlert },
  { kind: "immunization", label: "Immunisation", icon: Syringe },
  { kind: "lab", label: "Lab Orders", icon: FlaskConical },
  { kind: "radiology", label: "Radiology Orders", icon: Scan },
  { kind: "procedure", label: "Procedure", icon: Stethoscope },
];

/** Alt + this letter opens the form from anywhere in the note. */
export const ORDER_KEYS: Partial<Record<OrderKind, string>> = { medication: "M", lab: "L", radiology: "R" };

const KIND_COLORS: Record<OrderKind, string> = {
  medication: "bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30",
  allergy: "bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/30",
  immunization: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
  lab: "bg-purple-500/15 text-purple-700 dark:text-purple-400 border-purple-500/30",
  radiology: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-400 border-cyan-500/30",
  procedure: "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30",
};

/**
 * The six Plan buttons from Royan's legacy SOAP screen, in the same 2x3
 * arrangement: Medication / Allergy / Add Immunization on the first row,
 * Lab Orders / Radiology Orders / Procedure on the second.
 *
 * Orders are STAGED, not fired on click. "Send now" sends them at once, before the
 * note is signed (client, 17 Dec 2026); whatever is left goes when it is signed,
 * and then the note POSTs first — it is the legal record, and a failed lab
 * POST must never cost the clinician their documentation. Staged orders are
 * also serialised into the plan text (lib/soap-format.ts) because
 * royan_encounter_notes has no order-linkage column and the note has to stand
 * alone as a readable record.
 */
export function PlanOrderBar({
  orders,
  onAdd,
  onRemove,
  patientSex,
  allergies,
  disabled,
  onSend,
  sending,
  openKind,
  onOpenKind: setOpenKind,
}: {
  orders: DraftOrder[];
  onAdd: (order: DraftOrder) => void;
  onRemove: (tempId: string) => void;
  patientSex?: string | null;
  allergies?: string[] | null;
  disabled?: boolean;
  /** Send what is on the list now, without signing the note first. */
  onSend?: () => void;
  sending?: boolean;
  /** Which order form is open: held by the note, so its shortcuts can open one. */
  openKind: OrderKind | null;
  onOpenKind: (kind: OrderKind | null) => void;
}) {
  const [editing, setEditing] = useState<DraftOrder | null>(null);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-1.5">
        {ORDER_BUTTONS.map(({ kind, label, icon: Icon }) => (
          <Button
            key={kind}
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => setOpenKind(kind)}
            className="h-7 justify-start gap-1.5 px-2 text-xs"
            title={ORDER_KEYS[kind] ? `Alt+${ORDER_KEYS[kind]}` : undefined}
          >
            <Icon className="h-3 w-3 shrink-0" />
            <span className="truncate">{label}</span>
          </Button>
        ))}
      </div>

      {orders.length > 0 && (
        <div className="space-y-1 rounded-md border bg-muted/20 p-1.5">
          <div className="px-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            On the plan ({orders.length})
          </div>
          {orders.map((o) => (
            <div key={o.tempId} className="flex items-center gap-1.5 rounded border bg-background px-1.5 py-1 text-xs">
              <Badge variant="outline" className={cn("shrink-0 text-xs capitalize", KIND_COLORS[o.kind])}>
                {o.kind}
              </Badge>
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {o.sent ? <span className="shrink-0 font-semibold text-green-700 dark:text-green-400">Sent</span> : <>
              {o.edit && <button type="button" aria-label={`Edit ${o.label}`} title="Edit" onClick={() => setEditing(o)} className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"><Pencil className="h-3.5 w-3.5" /></button>}
              <button
                type="button"
                aria-label={`Remove ${o.label}`}
                onClick={() => onRemove(o.tempId)}
                className="shrink-0 text-muted-foreground hover:text-destructive"
              >
                <X className="h-3.5 w-3.5" />
              </button></>}
            </div>
          ))}
          {onSend && orders.some((o) => !o.sent) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="button" size="sm" className="h-8 gap-1.5 bg-teal-700 text-white hover:bg-teal-800" disabled={sending} onClick={onSend}>
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send now ({orders.filter((o) => !o.sent).length})
              </Button>
              <span className="text-xs text-muted-foreground">{brand("Goes to the pharmacy, lab or Scancare straight away. You can sign the note later.")}</span>
            </div>
          )}
        </div>
      )}

      {allergies && allergies.length > 0 && openKind === "medication" && (
        <p className="flex items-center gap-1 text-xs text-red-600">
          <AlertTriangle className="h-3 w-3" /> Allergies: {allergies.join(" · ")}
        </p>
      )}

      {openKind && (
        <OrderDialog
          kind={openKind}
          open
          onOpenChange={(v) => !v && setOpenKind(null)}
          patientSex={patientSex}
          allergies={allergies}
          // the dialog stays open so several items go in one after another (walkthrough, 8 Dec 2026)
          onStage={(o) => onAdd(o)}
          onUnstage={onRemove}
        />
      )}
      {editing && (
        <OrderDialog key={editing.tempId} kind={editing.kind} open initial={editing} patientSex={patientSex} allergies={allergies}
          onOpenChange={(v) => !v && setEditing(null)}
          onStage={(o) => { onRemove(editing.tempId); onAdd(o); }} />
      )}
    </div>
  );
}

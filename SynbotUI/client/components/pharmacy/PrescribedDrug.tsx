/** One prescribed drug as the doctors read it: the order, who wrote it and any change since, with Edit, and Remove
 *  (none given yet) or Stop (some of it still to come), for a doctor or the medical director. The first order is kept, the pharmacy is told, and the bill follows. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Pill, Square, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthProvider";
import { useEmergencies } from "@/components/emergency/EmergencyAlert";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { StatusBadge } from "./pharmacy-shared";
import { changedFields, RxChangeDialog } from "./RxChangeDialog";

export function PrescribedDrug({ rx, canDirect, onDone }: { rx: Record<string, any>; canDirect: boolean;
  /** What was done, for a page that also wrote it somewhere (the note's plan). */ onDone: (did?: "removed" | "edited", after?: any) => void }) {
  const { toast } = useToast();
  const [edit, setEdit] = useState(false);
  const live = ["pending", "partially_dispensed"].includes(rx.status) && rx.external_source !== "hope";
  const untouched = rx.status === "pending" && !(Number(rx.given) > 0);   // written by mistake: it can simply go
  // the bill and the price come with the full prescription: needed only once Change is pressed
  const full = useQuery({ queryKey: ["rx-full", rx.id], queryFn: () => api.hospital.pharmacy.getRx(rx.id), enabled: edit, staleTime: 0 });
  const stop = useMutation({
    mutationFn: (reason: string) => api.hospital.pharmacy.discontinue(rx.id, reason, untouched),
    onSuccess: (r: any) => { toast({ title: `${rx.drug_name} ${untouched ? "removed" : "stopped"}`, description: ["The pharmacy is told; nothing more goes out.", r?.bill_note].filter(Boolean).join(" ") }); onDone(untouched ? "removed" : undefined); },
    onError: (e: any) => toast({ title: untouched ? "Could not remove it" : "Could not stop it", description: e.message, variant: "destructive" }),
  });
  const changes = rx.original_order ? changedFields(rx.original_order, { ...rx, quantity: rx.quantity == null ? null : Number(rx.quantity) }) : [];
  const at = rx.prescribed_at ? new Date(rx.prescribed_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <div className="min-w-48 flex-1">
        <p className="font-medium">{rx.drug_name}</p>
        <p>{[rx.dosage, rx.frequency, rx.duration, rx.route, rx.quantity != null && `${Number(rx.quantity)} ${rx.unit ?? ""}`.trim(), rx.special_instructions].filter(Boolean).join(" · ")}</p>
        <p className="text-xs text-muted-foreground">{[at, rx.prescribed_by_name && `by ${rx.prescribed_by_name}`].filter(Boolean).join(" ")}</p>
        {changes.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">Changed{rx.modified_by_name ? ` by ${rx.modified_by_name}` : ""}: {changes.join("; ")}{rx.modification_reason ? `. ${rx.modification_reason}` : ""}</p>}
        {rx.status === "discontinued" && <p className="text-xs text-red-700 dark:text-red-400">Stopped{rx.discontinued_by_name ? ` by ${rx.discontinued_by_name}` : ""}: {rx.discontinue_reason}</p>}
      </div>
      {rx.status === "discontinued" ? <Badge variant="secondary">Stopped</Badge>
        : rx.is_open && live ? <Badge className="bg-sky-600 text-white hover:bg-sky-600">Running{Number(rx.given) > 0 ? ` · ${Number(rx.given)} of ${Number(rx.quantity ?? 0)} issued` : ""}</Badge>
        : <StatusBadge status={rx.status} given={rx.given} of={rx.quantity} ward={rx.is_open} />}
      {/* issued in full: nothing is left to stop. More of it, or another drug, is a new prescription (client, 19 Dec 2026) */}
      {canDirect && live && (
        <>
          <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => setEdit(true)}><Pencil className="h-3 w-3" />Edit</Button>
          <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs text-red-600" disabled={stop.isPending} onClick={() => {
            const reason = (untouched ? window.prompt(`Remove ${rx.drug_name}? The pharmacy sees the reason.`, "Written by mistake")
              : window.prompt(`Stop ${rx.drug_name}? Why (the pharmacy and nurses see this)`))?.trim();
            if (reason && reason.length >= 3) stop.mutate(reason);
            else if (reason !== undefined) toast({ title: `Say why it is ${untouched ? "removed" : "stopped"}`, variant: "destructive" });
          }}>{untouched ? <><Trash2 className="h-3 w-3" />Remove</> : <><Square className="h-3 w-3" />Stop</>}</Button>
        </>
      )}
      {edit && full.data && (
        <RxChangeDialog rx={full.data.prescription} open onOpenChange={setEdit} onDone={(r) => onDone("edited", r?.after)} usualReason="Corrected by the doctor" partlyGiven={rx.status === "partially_dispensed"}
          bill={full.data.bill} currentPrice={full.data.unit_price} />
      )}
    </div>
  );
}

/** What is prescribed already, under every place a doctor prescribes: each medicine can be edited or removed there
 *  (client, 19 Dec 2026). Give the visit, or the medicines themselves. */
export function VisitDrugs({ encounterId, rxs, title = "Prescribed on this visit", ward, onChanged, className }: {
  encounterId?: number | string; rxs?: any[]; title?: string;
  /** An admitted patient: any nurse may change the medicines too. */ ward?: boolean;
  onChanged?: (rx: any, did: "removed" | "edited", after?: any) => void; className?: string;
}) {
  const { roles } = useAuth();
  const direct = !!useEmergencies().data?.can_direct;
  const canDirect = direct || roles.includes("doctor") || roles.includes("admin") || (!!ward && roles.includes("nurse"));
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["stay-drugs", String(encounterId)],
    queryFn: () => api.hospital.pharmacy.listRx({ encounter_id: encounterId }),
    enabled: !rxs && !!Number(encounterId), staleTime: 15_000,
  });
  const list: any[] = (rxs ?? data?.prescriptions ?? []).filter((r: any) => !["cancelled", "returned"].includes(r.status));
  if (!list.length) return null;
  return (
    <div className={className} data-tour-id="visit-drugs">
      <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Pill className="h-3.5 w-3.5" /> {title} ({list.length})</p>
      <ul className="divide-y rounded-md border bg-background">
        {list.map((r) => (
          <li key={r.id} className="px-2.5 py-1.5">
            <PrescribedDrug rx={r} canDirect={canDirect} onDone={(did, after) => { void qc.invalidateQueries(); if (did) onChanged?.(r, did, after); }} />
          </li>
        ))}
      </ul>
    </div>
  );
}

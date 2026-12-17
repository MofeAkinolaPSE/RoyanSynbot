/** One prescribed drug as the doctors read it: the order, who wrote it and any change since, with Change and Stop for a
 *  doctor or the medical director. The first order is kept, the pharmacy is told, and the bill follows. */
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil, Square } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { StatusBadge } from "./pharmacy-shared";
import { changedFields, RxChangeDialog } from "./RxChangeDialog";

export function PrescribedDrug({ rx, canDirect, onDone }: { rx: Record<string, any>; canDirect: boolean; onDone: () => void }) {
  const { toast } = useToast();
  const [edit, setEdit] = useState(false);
  const live = ["pending", "partially_dispensed"].includes(rx.status);
  // the bill and the price come with the full prescription: needed only once Change is pressed
  const full = useQuery({ queryKey: ["rx-full", rx.id], queryFn: () => api.hospital.pharmacy.getRx(rx.id), enabled: edit, staleTime: 0 });
  const stop = useMutation({
    mutationFn: (reason: string) => api.hospital.pharmacy.discontinue(rx.id, reason),
    onSuccess: (r: any) => { toast({ title: `${rx.drug_name} stopped`, description: ["The pharmacy is told; nothing more goes out.", r?.bill_note].filter(Boolean).join(" ") }); onDone(); },
    onError: (e: any) => toast({ title: "Could not stop it", description: e.message, variant: "destructive" }),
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
      {canDirect && (live || (rx.is_open && rx.status === "dispensed")) && (
        <>
          {live && <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => setEdit(true)}><Pencil className="h-3 w-3" />Change</Button>}
          <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs text-red-600" disabled={stop.isPending} onClick={() => {
            const reason = window.prompt(`Stop ${rx.drug_name}? Why (the pharmacy and nurses see this)`)?.trim();
            if (reason && reason.length >= 3) stop.mutate(reason);
            else if (reason !== undefined) toast({ title: "Say why it is stopped", variant: "destructive" });
          }}><Square className="h-3 w-3" />Stop</Button>
        </>
      )}
      {edit && full.data && (
        <RxChangeDialog rx={full.data.prescription} open onOpenChange={setEdit} onDone={onDone} partlyGiven={rx.status === "partially_dispensed"}
          bill={full.data.bill} currentPrice={full.data.unit_price} />
      )}
    </div>
  );
}

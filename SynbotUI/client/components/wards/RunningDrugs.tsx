import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pill, Square } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";

/** The drugs of this stay (pharmacy meeting, Dec 2026). A ward drug is "open": the nurse collects it from the pharmacy
 *  shift by shift, each issue billed to the visit, until the doctor stops it here - the pharmacy cannot stop it. */
export function RunningDrugs({ encounterId }: { encounterId: number | string }) {
  const { roles } = useAuth();
  const canStop = (roles ?? []).some((r: string) => r === "doctor" || r === "admin");
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useQuery({
    queryKey: ["stay-drugs", String(encounterId)],
    queryFn: () => api.hospital.pharmacy.listRx({ encounter_id: encounterId }),
    staleTime: 30_000,
  });
  const rxs: any[] = (data?.prescriptions ?? []).filter((r: any) => !["cancelled", "returned"].includes(r.status));
  const stopMut = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) => api.hospital.pharmacy.discontinue(id, reason),
    onSuccess: () => {
      toast({ title: "Stopped", description: "The pharmacy is told; nothing more goes out." });
      void qc.invalidateQueries({ queryKey: ["stay-drugs"] });
      void qc.invalidateQueries({ queryKey: ["pharmacy-prescriptions"] });
    },
    onError: (e: any) => toast({ title: "Could not stop it", description: e.message, variant: "destructive" }),
  });
  if (!rxs.length) return null;

  const running = (r: any) => ["pending", "partially_dispensed"].includes(r.status);
  return (
    <div className="mt-3 space-y-1.5">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Pill className="h-3.5 w-3.5" /> Drugs on this stay
      </p>
      <ul className="divide-y rounded-md border text-sm">
        {rxs.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
            <div className="min-w-0">
              <p className="truncate font-medium">{r.drug_name}</p>
              <p className="text-xs text-muted-foreground">
                {[r.dosage, r.frequency, r.route].filter(Boolean).join(" · ")}
                {r.status === "discontinued" && ` · stopped: ${r.discontinue_reason ?? ""}`}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {r.status === "discontinued" ? <Badge variant="secondary">Stopped</Badge>
                : r.is_open && running(r) ? <Badge className="bg-sky-600 text-white hover:bg-sky-600">Running</Badge>
                : <Badge variant="outline" className="capitalize">{String(r.status).replace(/_/g, " ")}</Badge>}
              {canStop && r.is_open && running(r) && (
                <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs text-red-600" disabled={stopMut.isPending}
                  onClick={() => {
                    const reason = window.prompt(`Stop ${r.drug_name}? Why (the pharmacy and nurses see this)`);
                    if (reason && reason.trim().length >= 3) stopMut.mutate({ id: r.id, reason: reason.trim() });
                  }}>
                  <Square className="h-3 w-3" /> Stop
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { BedDouble, Loader2, Check, X, AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api-client";
import { useEmergencyPanel } from "@/components/emergency/EmergencyPanel";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { NotAdmitted } from "@/components/nursing/NotAdmitted";

/**
 * Patients a doctor has asked to admit, waiting on a nurse.
 *
 * "when a doctor requests admission for a particular patient, the nurse
 * dashboard needs to have a card that pops up that says one patient waiting
 * admission... the nurse then clicks on that admission ticket and it moves them
 * to the wards."
 *
 * Accepting assigns the bed in the same action rather than sending the nurse to
 * another screen to do it — the bed is the decision, so splitting it in two just
 * creates a window where the patient is "admitted" to nowhere.
 */

// "First Floor · Room104 · bed 2": a bed number alone is ambiguous (several rooms have a bed 1).
const bedLabel = (b: any) => [b.ward_name, b.room_name, b.bed_number ? `bed ${b.bed_number}` : null].filter(Boolean).join(" · ");

const URGENCY_STYLE: Record<string, string> = {
  immediate: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400",
  urgent: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  routine: "border-border text-muted-foreground",
};

export function AdmissionRequestsCard({
  onOpenPatient,
  onAdmitted,
}: {
  onOpenPatient?: (request: any) => void;
  /** Called once a bed is chosen - the IPD queue uses it to open the patient's panel straight away. */
  onAdmitted?: (request: any) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const emergency = useEmergencyPanel();
  const [choosingBedFor, setChoosingBedFor] = useState<number | null>(null);
  // Ward first, then a bed in it (5 Dec, user: "attach that patient to a particular ward").
  const [wardFor, setWardFor] = useState<Record<number, string>>({});

  const { data, isLoading } = useQuery({
    queryKey: ["admission-requests"],
    queryFn: () => api.hospital.queue.listAdmissionRequests("pending"),
    refetchInterval: 30_000,
  });
  const requests: any[] = data?.requests ?? [];

  // Item 3.5: a new request "pops up" - a notice when one arrives, not just a quiet refresh of the list.
  const seen = useRef<Set<number> | null>(null);
  useEffect(() => {
    if (!data) return;
    const ids = new Set<number>(requests.map((r) => Number(r.id)));
    if (seen.current) {
      const fresh = requests.filter((r) => !seen.current!.has(Number(r.id)));
      for (const r of fresh) {
        toast({ title: `New admission request: ${r.patient_name ?? "patient"}`,
                 description: [r.urgency !== "routine" ? r.urgency.toUpperCase() : null, r.reason, r.department].filter(Boolean).join(" · ") });
      }
    }
    seen.current = ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // Only fetched once a nurse is actually placing someone.
  const { data: bedsData } = useQuery({
    queryKey: ["available-beds"],
    queryFn: () => api.hospital.wards.availableBeds(),
    enabled: choosingBedFor !== null,
  });
  const beds: any[] = (bedsData?.beds ?? []).filter(
    (b: any) => !b.current_patient_id && b.status !== "maintenance",
  );

  const decide = useMutation({
    mutationFn: (p: { id: number; accept: boolean; bed_id?: number }) =>
      api.hospital.queue.decideAdmission(p.id, { accept: p.accept, bed_id: p.bed_id }),
    onSuccess: (_r, v) => {
      setChoosingBedFor(null);
      void qc.invalidateQueries({ queryKey: ["admission-requests"] });
      void qc.invalidateQueries({ queryKey: ["nurse-wards"] });
      void qc.invalidateQueries({ queryKey: ["available-beds"] });
      void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
      void qc.invalidateQueries({ queryKey: ["inpatient-queue"] });
      if (v.accept) { const req = requests.find((x) => x.id === v.id); if (req) onAdmitted?.(req); }
      const bed = beds.find((b: any) => b.id === v.bed_id);
      toast(v.accept
        ? { title: "Patient admitted", description: `${bed ? bedLabel(bed) + " - " : ""}now on the IPD queue and the ward` }
        : { title: "Admission declined", description: "The patient stays on the OPD queue" });
    },
    onError: (e: any) =>
      toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });

  const empty = !isLoading && requests.length === 0;

  return (
    <Card className={cn(empty ? "border-border" : "border-teal-500/40")} data-tour-id="admission-requests">
      <CardHeader className="flex-row items-center gap-2 space-y-0 pb-2">
        <BedDouble className={cn("h-4 w-4", empty ? "text-muted-foreground" : "text-teal-600 dark:text-teal-400")} />
        {/* Kept visible when empty, unlike the approvals queues. This is a
            workflow entry point: a nurse who has never seen a request arrive
            needs to know where they land, and an always-present slot teaches
            that. A hidden card teaches nothing. */}
        <CardTitle className="text-sm">
          {empty
            ? "Admission requests"
            : requests.length === 1
              ? "1 patient waiting admission"
              : `${requests.length} patients waiting admission`}
        </CardTitle>
      </CardHeader>

      <CardContent className="space-y-2 pt-0">
        <NotAdmitted />
        {isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : empty ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            No patients waiting for a bed. When a doctor requests admission, the
            patient appears here for you to place.
          </p>
        ) : (
          requests.map((r) => (
            <div key={r.id} className={cn("rounded-md border bg-muted/30 p-3", r.emergency_id && "border-2 border-red-600")}>
              <div className="flex items-start justify-between gap-2">
                <button
                  className="min-w-0 flex-1 text-left"
                  onClick={() => (r.emergency_id ? emergency.show(r.emergency_id) : onOpenPatient?.(r))}
                  disabled={!onOpenPatient && !r.emergency_id}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium">{r.patient_name ?? "Patient"}</span>
                    {r.patient_mrn && (
                      <span className="font-mono text-xs text-muted-foreground"><Mrn v={r.patient_mrn} /></span>
                    )}
                    <Badge variant="outline" className={cn("text-xs capitalize", URGENCY_STYLE[r.urgency] ?? "")}>
                      {r.urgency === "immediate" && <AlertTriangle className="mr-1 h-3 w-3" />}
                      {r.emergency_id ? "Emergency, open now" : r.urgency}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {[r.age_display, r.gender, r.department].filter(Boolean).join(" · ")}
                  </p>
                  {r.reason && <p className="mt-1 text-xs">{r.reason}</p>}
                  {r.ward_preference && (
                    <p className="text-xs text-muted-foreground">Preferred ward: {r.ward_preference}</p>
                  )}
                </button>

                <div className="flex shrink-0 gap-1">
                  <Button
                    size="sm" variant="outline"
                    className="h-7 gap-1 border-green-500/40 px-2 text-xs text-green-700 hover:bg-green-500/10 dark:text-green-400"
                    onClick={() => setChoosingBedFor(choosingBedFor === r.id ? null : r.id)}
                    disabled={decide.isPending}
                  >
                    <Check className="h-3.5 w-3.5" /> Choose ward &amp; bed
                  </Button>
                  <Button
                    size="icon" variant="outline"
                    className="h-7 w-7 border-red-500/40 text-red-700 hover:bg-red-500/10 dark:text-red-400"
                    aria-label="Decline"
                    onClick={() => decide.mutate({ id: r.id, accept: false })}
                    disabled={decide.isPending}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              {choosingBedFor === r.id && (
                <div className="mt-2 border-t pt-2">
                  {beds.length === 0 ? (
                    <p className="py-2 text-center text-xs text-muted-foreground">
                      No free bed right now. The request stays here until one is free.
                    </p>
                  ) : (() => {
                    const wards = Array.from(new Set(beds.map((b: any) => b.ward_name ?? "Other ward"))) as string[];
                    const ward = wardFor[r.id] ?? (r.ward_preference && wards.includes(r.ward_preference) ? r.ward_preference : "");
                    const inWard = beds.filter((b: any) => (b.ward_name ?? "Other ward") === ward);
                    return (
                      <div className="grid gap-2 sm:grid-cols-2">
                        <Select value={ward} onValueChange={(v) => setWardFor((m) => ({ ...m, [r.id]: v }))} disabled={decide.isPending}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="1. Choose the ward…" /></SelectTrigger>
                          <SelectContent>
                            {wards.map((w) => (
                              <SelectItem key={w} value={w}>
                                {w} · {beds.filter((b: any) => (b.ward_name ?? "Other ward") === w).length} free
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Select onValueChange={(v) => decide.mutate({ id: r.id, accept: true, bed_id: Number(v) })}
                                disabled={decide.isPending || !ward}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue placeholder={ward ? "2. Choose the bed…" : "2. Then the bed"} /></SelectTrigger>
                          <SelectContent>
                            {inWard.map((b: any) => (
                              <SelectItem key={b.id} value={String(b.id)}>
                                {[b.room_name, b.bed_number ? `bed ${b.bed_number}` : null].filter(Boolean).join(" · ")}
                                {b.room_daily_rate ? ` · ₦${Number(b.room_daily_rate).toLocaleString()}/night` : " · no price"}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    );
                  })()}
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    Choosing a bed admits the patient: they move to the IPD queue and the room charge starts.
                  </p>
                </div>
              )}
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

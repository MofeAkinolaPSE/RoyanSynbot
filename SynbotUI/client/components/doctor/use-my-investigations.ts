import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";

/**
 * The labs and scans the signed-in clinician ordered, split three ways:
 *  - back:  results in that this clinician has not opened yet (opening one, or "Seen", takes it off);
 *  - out:   ordered and not back yet, oldest first (anything over CHASE_DAYS is to be chased);
 *  - today: everything they requested today, whatever its state. It starts empty each morning.
 * The Workstation card and My Dashboard both read this, so their counts always agree.
 */

export const CHASE_DAYS = 7;
const LAB_DONE = new Set(["resulted", "verified", "completed"]);
const SCAN_DONE = new Set(["reported", "verified", "completed"]);

export type Investigation = {
  key: string;              // "lab:12" / "scan:4"
  id: number;
  kind: "lab" | "scan";
  label: string;
  patient: string;
  patientId?: number;
  encounterId?: number;
  mrn?: string;
  status: string;
  orderedAt?: string;
  backAt?: string;
  age: number;              // whole days since ordered
  summary?: string;
  urgent: boolean;
};

const ageDays = (iso?: string) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)) : 0);
const isToday = (iso?: string) => !!iso && new Date(iso).toDateString() === new Date().toDateString();

export function useMyInvestigations() {
  const qc = useQueryClient();
  const sub = authClient.getSubject() ?? "";

  const labQ = useQuery({
    queryKey: ["my-investigations-lab", sub],
    queryFn: () => api.hospital.lab.listOrders({ ordered_by: sub, limit: 200 }),
    enabled: !!sub, staleTime: 20_000, refetchInterval: 45_000,
  });
  const radQ = useQuery({
    queryKey: ["my-investigations-rad", sub],
    queryFn: () => api.hospital.radiology.listOrders({ ordered_by: sub, limit: 200 }),
    enabled: !!sub, staleTime: 20_000, refetchInterval: 45_000,
  });
  // A result coming back moves the encounter: refresh then, not only on the poll.
  useRealtimeChannel("encounter_updates", () => { void labQ.refetch(); void radQ.refetch(); });

  const rows: Investigation[] = useMemo(() => {
    const labs: any[] = Array.isArray((labQ.data as any)?.orders) ? (labQ.data as any).orders : [];
    const scans: any[] = Array.isArray((radQ.data as any)?.orders) ? (radQ.data as any).orders : [];
    return [
      ...labs.filter((o) => o.status !== "cancelled").map((o): Investigation => ({
        key: `lab:${o.id}`, id: o.id, kind: "lab", encounterId: o.encounter_id, label: o.test_name || "Lab test",
        patient: o.patient_name ?? `Patient #${o.patient_id}`, patientId: o.patient_id, mrn: o.patient_mrn ?? o.mrn,
        status: String(o.status ?? ""), orderedAt: o.ordered_at ?? o.created_at,
        backAt: o.resulted_at ?? o.updated_at, age: ageDays(o.ordered_at ?? o.created_at),
        summary: o.result_summary ?? undefined, urgent: ["urgent", "stat"].includes(String(o.urgency ?? "")),
      })),
      ...scans.filter((o) => o.status !== "cancelled").map((o): Investigation => ({
        key: `scan:${o.id}`, id: o.id, kind: "scan", encounterId: o.encounter_id,
        label: o.test_name || `${(o.modality ?? "").toUpperCase()}${o.body_part ? ` — ${o.body_part}` : ""}` || "Imaging",
        patient: o.patient_name ?? `Patient #${o.patient_id}`, patientId: o.patient_id, mrn: o.patient_mrn ?? o.mrn,
        status: String(o.status ?? ""), orderedAt: o.ordered_at ?? o.created_at ?? o.order_date,
        backAt: o.reported_at ?? o.updated_at, age: ageDays(o.ordered_at ?? o.created_at ?? o.order_date),
        summary: o.impression ?? undefined, urgent: ["urgent", "stat"].includes(String(o.urgency ?? "")),
      })),
    ];
  }, [labQ.data, radQ.data]);

  const isBack = (r: Investigation) => (r.kind === "lab" ? LAB_DONE : SCAN_DONE).has(r.status);
  const backKeys = rows.filter(isBack).map((r) => r.key).sort();

  // Which of the results that are back I have already opened.
  const seenQ = useQuery({
    queryKey: ["results-seen", backKeys.join(",")],
    queryFn: () => api.hospital.queue.resultsSeen(backKeys),
    enabled: backKeys.length > 0,
    staleTime: 10_000,
  });
  const seen = seenQ.data?.seen ?? {};

  const markSeen = useMutation({
    mutationFn: (items: Investigation[]) =>
      api.hospital.queue.markResultsSeen(items.map((i) => ({ kind: i.kind, order_id: i.id })), "marked"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["results-seen"] }),
  });

  const back = rows.filter((r) => isBack(r) && !seen[r.key])
    .sort((a, b) => String(b.backAt ?? "").localeCompare(String(a.backAt ?? "")));
  const out = rows.filter((r) => !isBack(r)).sort((a, b) => b.age - a.age);
  const today = rows.filter((r) => isToday(r.orderedAt))
    .sort((a, b) => String(b.orderedAt ?? "").localeCompare(String(a.orderedAt ?? "")));

  return {
    back, out, today, seen, isBack,
    chase: out.filter((r) => r.age >= CHASE_DAYS).length,
    loading: labQ.isLoading || radQ.isLoading || (backKeys.length > 0 && seenQ.isLoading),
    markSeen,
  };
}

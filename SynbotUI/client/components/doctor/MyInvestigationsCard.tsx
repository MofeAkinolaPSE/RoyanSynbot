/**
 * "My investigations" — the labs and scans the signed-in clinician ordered: results back, and what is still out.
 *
 * Training, 2 Dec 2026: the doctors looked for the card that shows "the CT scans currently out, lab tests currently
 * out" on their Workstation and could not find it — it only lived on My Dashboard → My patients. This puts the same
 * picture on the Workstation. Orders store ordered_by as the orderer's JWT sub, so it filters on that.
 */
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, FlaskConical, Hourglass, ScanLine } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { cn } from "@/lib/utils";

const CHASE_DAYS = 7;
const ageDays = (iso?: string) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : 0);

type Row = { id: number; kind: "lab" | "scan"; label: string; patient: string; status: string; age: number };

/** `hideWhenEmpty`: for staff who only sometimes order (admin, management) — no card unless they have orders. */
export function MyInvestigationsCard({ hideWhenEmpty = false }: { hideWhenEmpty?: boolean }) {
  const navigate = useNavigate();
  const sub = authClient.getSubject() ?? "";

  const labQ = useQuery({
    queryKey: ["my-investigations-lab", sub],
    queryFn: () => api.hospital.lab.listOrders({ ordered_by: sub }),
    enabled: !!sub, staleTime: 30_000, refetchInterval: 60_000,
  });
  const radQ = useQuery({
    queryKey: ["my-investigations-rad", sub],
    queryFn: () => api.hospital.radiology.listOrders({ ordered_by: sub }),
    enabled: !!sub, staleTime: 30_000, refetchInterval: 60_000,
  });
  // the encounter moves when a result comes back; refresh then as well as on the poll
  useRealtimeChannel("encounter_updates", () => { void labQ.refetch(); void radQ.refetch(); });

  const { back, out } = useMemo(() => {
    const labs: any[] = Array.isArray((labQ.data as any)?.orders) ? (labQ.data as any).orders : [];
    const scans: any[] = Array.isArray((radQ.data as any)?.orders) ? (radQ.data as any).orders : [];
    const rows: Row[] = [
      ...labs.filter((o) => o.status !== "cancelled").map((o) => ({
        id: o.id, kind: "lab" as const, label: o.test_name || "Lab test", patient: o.patient_name ?? `Patient #${o.patient_id}`,
        status: o.status, age: ageDays(o.created_at ?? o.ordered_at),
      })),
      ...scans.filter((o) => o.status !== "cancelled").map((o) => ({
        id: o.id, kind: "scan" as const,
        label: `${(o.modality ?? "").toUpperCase()}${o.body_part ? ` — ${o.body_part}` : o.test_name ? ` — ${o.test_name}` : ""}` || "Imaging",
        patient: o.patient_name ?? `Patient #${o.patient_id}`, status: o.status, age: ageDays(o.created_at ?? o.ordered_at),
      })),
    ];
    const isBack = (r: Row) => (r.kind === "lab" ? r.status === "resulted" : ["reported", "completed"].includes(r.status));
    return {
      back: rows.filter(isBack).sort((a, b) => a.age - b.age),
      out: rows.filter((r) => !isBack(r)).sort((a, b) => b.age - a.age),
    };
  }, [labQ.data, radQ.data]);

  const chase = out.filter((r) => r.age >= CHASE_DAYS).length;
  const loading = labQ.isLoading || radQ.isLoading;
  if (hideWhenEmpty && !loading && back.length === 0 && out.length === 0) return null;

  const open = () => navigate("/hospital/doctor?tab=patients");
  const list = (rows: Row[], empty: string, isOut: boolean) =>
    rows.length === 0 ? (
      <p className="px-4 py-4 text-center text-xs text-muted-foreground">{loading ? "Loading…" : empty}</p>
    ) : (
      <ul className="divide-y divide-border">
        {rows.slice(0, 6).map((r) => {
          const overdue = isOut && r.age >= CHASE_DAYS;
          return (
            <li key={`${r.kind}-${r.id}`} onClick={open}
              className="flex cursor-pointer items-center justify-between gap-2 px-4 py-2 hover:bg-muted/40">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium">
                  {r.kind === "lab"
                    ? <FlaskConical className="mr-1 inline h-3 w-3 text-muted-foreground" />
                    : <ScanLine className="mr-1 inline h-3 w-3 text-muted-foreground" />}
                  {r.label}
                </p>
                <p className="truncate text-xs text-muted-foreground">{r.patient} · {r.status.replace(/_/g, " ")}</p>
              </div>
              <span className={cn("flex shrink-0 items-center gap-1 text-xs tabular-nums",
                overdue ? "font-semibold text-red-600" : "text-muted-foreground")}>
                {overdue && <AlertTriangle className="h-3 w-3" />}
                {r.age === 0 ? "today" : `${r.age}d`}
              </span>
            </li>
          );
        })}
      </ul>
    );

  return (
    <Card className={chase > 0 ? "border-red-500/40" : undefined}>
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-base font-semibold">My investigations</CardTitle>
        <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={open}>
          Open My Dashboard <ArrowRight className="h-3 w-3" />
        </Button>
      </CardHeader>
      <CardContent className="grid gap-0 p-0 md:grid-cols-2 md:divide-x">
        <div>
          <p className="flex items-center gap-1.5 border-b px-4 py-2 text-xs font-semibold">
            <CheckCircle2 className={cn("h-3.5 w-3.5", back.length ? "text-emerald-600" : "text-muted-foreground")} />
            Results back <span className="font-normal text-muted-foreground">({back.length})</span>
          </p>
          {list(back, "No results back yet.", false)}
        </div>
        <div>
          <p className="flex items-center gap-1.5 border-b px-4 py-2 text-xs font-semibold">
            <Hourglass className={cn("h-3.5 w-3.5", chase ? "text-red-500" : "text-muted-foreground")} />
            Still out <span className="font-normal text-muted-foreground">({out.length})</span>
            {chase > 0 && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">{chase} to chase</span>}
          </p>
          {list(out, "Nothing you ordered is still out.", true)}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * On every page: a red bar while an emergency is open, and a card with a sound for the people called - "On my way" - and
 * for the team something is asked of ("Medicine needed" to the pharmacy). It arrives at once over the live channel, and
 * every 20 seconds if that is down. Cards sit in the corner: nobody is stopped in the middle of what they are typing.
 */
import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { Siren } from "lucide-react";
import { chime } from "@/components/lab/CriticalResultAlert";
import { Button } from "@/components/ui/button";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { useEmergencyPanel } from "./EmergencyPanel";
import { api } from "@/lib/api-client";

const title = (e: any) => [e.type_code && e.type_code !== "unknown" ? e.type_label : null, e.complaint, e.place && `at ${e.place}`].filter(Boolean).join(" · ");
const mins = (at: string) => Math.max(0, Math.floor((Date.now() - new Date(at).getTime()) / 60_000));

export function useEmergencies(enabled = true) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["emergency-live"], queryFn: () => api.hospital.emergency.live(), refetchInterval: 20_000, enabled });
  useRealtimeChannel("workspace_updates", (msg: any) => {
    if (!String(msg?.event ?? "").startsWith("emergency")) return;
    void qc.invalidateQueries({ queryKey: ["emergency-live"] });
    void qc.invalidateQueries({ queryKey: ["emergency", String(msg.emergency_id)] });
    for (const k of ["admission-requests", "inpatient-queue"]) void qc.invalidateQueries({ queryKey: [k] });   // where the patient waits
  }, enabled);
  return q;
}

export function EmergencyAlert({ enabled }: { enabled: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data } = useEmergencies(enabled);
  // the board itself shows all of this: nothing over it for the emergency being looked at
  const { pathname } = useLocation();
  const panel = useEmergencyPanel();
  const here = Number(panel.id ?? pathname.match(/^\/hospital\/emergency\/(\d+)/)?.[1]);
  const open: any[] = (data?.emergencies ?? []).filter((e) => e.id !== here);
  const ring = open.filter((e) => data?.ring.includes(e.id));
  const asks: any[] = (data?.asks ?? []).filter((a) => a.emergency_id !== here);

  const heard = useRef<Set<string>>(new Set());
  const keys = [...ring.map((e) => `e${e.id}`), ...asks.map((a) => `a${a.id}`)];
  useEffect(() => {
    if (keys.some((k) => !heard.current.has(k))) chime();
    keys.forEach((k) => heard.current.add(k));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.join(",")]);

  const done = { onSettled: () => { void qc.invalidateQueries({ queryKey: ["emergency-live"] }); void qc.invalidateQueries({ queryKey: ["emergency"] }); },
    onError: (e: any) => toast({ title: "Not sent", description: e.message, variant: "destructive" as const }) };
  const answer = useMutation({ mutationFn: (p: { id: number; answer: "coming" | "cannot" }) => api.hospital.emergency.answer(p.id, p.answer), ...done });
  const seen = useMutation({ mutationFn: (p: { eid: number; id: number }) => api.hospital.emergency.adviceDone(p.eid, p.id), ...done });
  const take = useMutation({ mutationFn: (p: { eid: number; id: number; state: "on_it" | "cannot" }) => api.hospital.emergency.askState(p.eid, p.id, p.state), ...done });

  if (!enabled || (!open.length && !asks.length)) return null;
  return (
    <>
      <div className="mx-4 mt-3 space-y-1.5 sm:mx-6" role="status">
        {open.slice(0, 3).map((e) => (
          <button type="button" key={e.id} onClick={() => panel.show(e.id)} className="flex w-full text-left flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg bg-red-700 px-4 py-2 text-sm text-white hover:bg-red-800">
            <Siren className="h-4 w-4 shrink-0 animate-pulse" />
            <b>Emergency: {e.patient_name}</b>
            <span className="min-w-0 flex-1 truncate">{title(e)}</span>
            <span className="tabular-nums">{mins(e.opened_at)} min</span>
            <span className="underline">Open</span>
          </button>
        ))}
        {open.length > 3 && <Link to="/hospital/emergency" className="block text-sm font-medium text-red-700 underline">{open.length - 3} more open</Link>}
      </div>
      {(ring.length > 0 || asks.length > 0) && (
        <div className="fixed right-4 top-32 z-50 w-[min(22rem,calc(100vw-2rem))] space-y-2">
          {ring.slice(0, 2).map((e) => (
            <div key={e.id} role="alert" className="rounded-lg border-2 border-red-600 bg-background p-3 shadow-xl">
              <p className="flex items-center gap-2 font-semibold text-red-700 dark:text-red-400"><Siren className="h-4 w-4 animate-pulse" />Emergency</p>
              <p className="mt-1 text-sm font-medium">{e.patient_name}</p>
              <p className="text-sm text-muted-foreground">{title(e) || "Nothing known yet"}. Called by {e.opened_by_name}.</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" className="bg-green-700 text-white hover:bg-green-800" disabled={answer.isPending} onClick={() => answer.mutate({ id: e.id, answer: "coming" })}>On my way</Button>
                <Button size="sm" variant="outline" disabled={answer.isPending} onClick={() => answer.mutate({ id: e.id, answer: "cannot" })}>I can't</Button>
                <Button size="sm" variant="ghost" onClick={() => panel.show(e.id)}>Open</Button>
              </div>
            </div>
          ))}
          {asks.slice(0, 3).map((a) => (
            <div key={a.id} role="alert" className={cn("rounded-lg border-2 bg-background p-3 shadow-xl", a.kind === "advice" ? "border-sky-600" : "border-amber-500")}>
              <p className="font-semibold">{a.kind === "advice" ? `Advice from ${a.by_name}` : `${a.label} needed`}</p>
              {a.text && <p className="text-sm">{a.text}</p>}
              <p className="text-sm text-muted-foreground">{a.patient_name}{a.place ? `, ${a.place}` : ""}.{a.kind === "advice" ? "" : ` Asked by ${a.by_name}.`}</p>
              <div className="mt-2 flex gap-2">
                {a.kind === "advice" ? <Button size="sm" disabled={seen.isPending} onClick={() => seen.mutate({ eid: a.emergency_id, id: a.id })}>Done</Button> : <>
                  <Button size="sm" disabled={take.isPending} onClick={() => take.mutate({ eid: a.emergency_id, id: a.id, state: "on_it" })}>On it</Button>
                  <Button size="sm" variant="outline" disabled={take.isPending} onClick={() => take.mutate({ eid: a.emergency_id, id: a.id, state: "cannot" })}>We can't</Button>
                </>}
                <Button size="sm" variant="ghost" onClick={() => panel.show(a.emergency_id)}>Open</Button>
              </div>
            </div>
          ))}
          {ring.length + asks.length > Math.min(ring.length, 2) + Math.min(asks.length, 3) && (
            <p className="rounded-md bg-background px-3 py-1 text-sm shadow">{ring.length + asks.length - Math.min(ring.length, 2) - Math.min(asks.length, 3)} more waiting for an answer</p>
          )}
        </div>
      )}
    </>
  );
}

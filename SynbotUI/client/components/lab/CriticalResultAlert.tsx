import { Mrn } from "@/components/shared/Mrn";
/**
 * Item 4.1: a critical lab result pops up for the doctor and the nurse, whatever page they are on.
 *
 * "Once there's any critical level of a patient's level, there should be a pop-up... we notify you in our workspace...
 *  immediately that this needs your attention." (meeting recording 156)
 *
 * The alerts come from /lab/critical-alerts/mine: critical results sent to me that I have not acknowledged. They arrive
 * at once over the workspace live channel (and every 30 seconds as a fallback). The pop-up stays until I acknowledge
 * it; "Remind me in 5 minutes" hides it for five minutes only. The lab sees who has and has not acknowledged.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BedDouble, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ViewReportButton } from "@/components/reports/ResultReport";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { myId } from "@/components/staff/ws-kit";

const SNOOZE_MS = 5 * 60_000;

/** Two short tones, so an alert is heard as well as seen. Browsers allow sound only after the page has been used. */
export function chime() {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [0, 0.35].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.15, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.3);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.3);
    });
    setTimeout(() => ctx.close?.(), 1200);
  } catch { /* no sound is fine */ }
}

const ago = (m: number) => (m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`);

export function CriticalResultAlert({ enabled }: { enabled: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = myId();
  const q = useQuery({
    queryKey: ["lab-critical-mine"],
    queryFn: () => api.hospital.lab.myCriticalAlerts(),
    refetchInterval: 30_000,
    enabled,
  });
  useRealtimeChannel("workspace_updates", (msg: any) => {
    if (msg?.event === "lab_critical" && me && (msg.users ?? []).includes(me)) void q.refetch();
  }, enabled);

  const [snoozed, setSnoozed] = useState<Record<number, number>>({});
  const [note, setNote] = useState("");
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);

  const alerts: any[] = (q.data?.alerts ?? []).filter((a) => !(snoozed[a.id] && snoozed[a.id] > Date.now()));
  const current = alerts[0];

  // sound once for each alert the first time it shows
  const heard = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (current && !heard.current.has(current.id)) { heard.current.add(current.id); chime(); }
  }, [current?.id]);

  const ack = useMutation({
    mutationFn: (id: number) => api.hospital.lab.ackCriticalAlert(id, note.trim() || undefined),
    onSuccess: () => {
      setNote("");
      void qc.invalidateQueries({ queryKey: ["lab-critical-mine"] });
      void qc.invalidateQueries({ queryKey: ["ws"] });
      void qc.invalidateQueries({ queryKey: ["lab-critical-alerts"] });
    },
    onError: (e: any) => toast({ title: "Not acknowledged", description: e?.message, variant: "destructive" }),
  });

  if (!enabled || !current) return null;
  const others = current.sent_to?.filter((s: any) => s.user_id !== me) ?? [];
  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent className="border-2 border-red-500 sm:max-w-lg [&>button]:hidden" onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-700 dark:text-red-400">
            <AlertTriangle className="h-5 w-5 animate-pulse" />Critical lab result
            {alerts.length > 1 && <span className="ml-auto text-xs font-normal text-muted-foreground">1 of {alerts.length}</span>}
          </DialogTitle>
          <DialogDescription>Needs your attention now.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="rounded-md border border-red-300 bg-red-50 p-3 dark:bg-red-950/30">
            <p className="text-base font-semibold">{current.patient_name}</p>
            <p className="text-xs text-muted-foreground">
              <Mrn v={current.patient_mrn} />
              {current.ward && <span className="ml-2 inline-flex items-center gap-1"><BedDouble className="h-3 w-3" />{current.ward}</span>}
            </p>
            <p className="mt-2 text-sm font-medium">{current.test_name}</p>
            <p className="text-sm font-semibold text-red-700 dark:text-red-400">{current.summary}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {current.source === "lab" ? "Flagged by" : "Entered by"} {current.raised_by_name ?? "the lab"} · {ago(current.minutes_ago ?? 0)}
            </p>
          </div>
          {others.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Also sent to {others.map((s: any) => `${s.name}${s.seen ? " (seen)" : ""}`).join(", ")}.
            </p>
          )}
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder="What are you doing about it? (optional) e.g. Reviewing now, transfusion ordered" />
        </div>
        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <div className="flex gap-2">
            <ViewReportButton kind="lab" orderIds={[current.lab_order_id]} label="View result" />
            <Button size="sm" variant="ghost" onClick={() => setSnoozed((s) => ({ ...s, [current.id]: Date.now() + SNOOZE_MS }))}>
              Remind me in 5 min
            </Button>
          </div>
          <Button size="sm" className="bg-red-600 hover:bg-red-700" disabled={ack.isPending} onClick={() => ack.mutate(current.id)}>
            {ack.isPending && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}I have seen this
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

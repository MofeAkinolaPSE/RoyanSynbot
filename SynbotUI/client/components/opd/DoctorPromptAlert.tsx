/**
 * Item 4.2, the doctor's side of "Prompt doctor": a card in the corner of whatever page they are on (with a chime),
 * one per unanswered prompt. One tap answers: coming now, in 10 minutes, seen, can't come. The answer goes back to
 * whoever sent the prompt, who sees it as a toast here too.
 *
 * It is a card, not a blocking pop-up, so a doctor in the middle of a consultation is not interrupted mid-typing.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BedDouble, BellRing, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { myId } from "@/components/staff/ws-kit";
import { chime } from "@/components/lab/CriticalResultAlert";

const ANSWERS = [
  { key: "coming", label: "Coming now", tone: "bg-green-600 hover:bg-green-700 text-white" },
  { key: "ten_minutes", label: "In 10 min", tone: "" },
  { key: "seen", label: "Seen", tone: "" },
  { key: "cannot", label: "Can't come", tone: "text-red-700" },
];

export function DoctorPromptAlert({ enabled }: { enabled: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = myId();
  const q = useQuery({ queryKey: ["doctor-prompts-mine"], queryFn: () => api.hospital.queue.myDoctorPrompts(), refetchInterval: 30_000, enabled });
  useRealtimeChannel("workspace_updates", (msg: any) => {
    if (!me || !(msg?.users ?? []).includes(me)) return;
    if (msg.event === "doctor_prompt") void q.refetch();
    if (msg.event === "doctor_prompt_reply") {
      toast({
        title: `${msg.doctor}: ${msg.response_label}`,
        description: msg.patient,
        variant: msg.response === "cannot" ? "destructive" : undefined,
      });
      void qc.invalidateQueries({ queryKey: ["doctor-prompts"] });
    }
  }, enabled);

  const prompts: any[] = q.data?.prompts ?? [];
  const heard = useRef<Set<number>>(new Set());
  useEffect(() => {
    const fresh = prompts.filter((p) => !heard.current.has(p.id));
    fresh.forEach((p) => heard.current.add(p.id));
    if (fresh.length) chime();
  }, [prompts.map((p) => p.id).join(",")]);

  const answer = useMutation({
    mutationFn: ({ id, response }: { id: number; response: string }) => api.hospital.queue.respondDoctorPrompt(id, response),
    onSuccess: () => { void q.refetch(); void qc.invalidateQueries({ queryKey: ["ws"] }); },
    onError: (e: any) => toast({ title: "Answer not sent", description: e?.message, variant: "destructive" }),
  });

  if (!enabled || prompts.length === 0) return null;
  return (
    <div className="fixed bottom-24 right-6 z-50 w-80 space-y-2">
      {prompts.slice(0, 3).map((p) => (
        <div key={p.id} className={cn("rounded-lg border-2 bg-background p-3 shadow-xl",
          p.reason === "urgent_result" || p.reason === "attention" ? "border-red-500" : "border-amber-500")}>
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            <BellRing className={cn("h-4 w-4", p.reason === "urgent_result" || p.reason === "attention" ? "text-red-600" : "text-amber-600")} />
            {p.reason_label}
            <span className="ml-auto text-xs font-normal text-muted-foreground">{p.minutes_ago < 1 ? "now" : `${p.minutes_ago} min`}</span>
          </p>
          <p className="mt-1 text-sm font-medium">{p.patient_name}</p>
          <p className="text-xs text-muted-foreground">
            <Mrn v={p.patient_mrn} />
            {p.ward
              ? <span className="ml-1.5 inline-flex items-center gap-1"><BedDouble className="h-3 w-3" />{p.ward}</span>
              : [p.department, p.consulting_room, p.queue_number].filter(Boolean).length > 0 && ` · ${[p.department, p.consulting_room, p.queue_number].filter(Boolean).join(" · ")}`}
          </p>
          {p.message && <p className="mt-1 rounded bg-muted/50 px-2 py-1 text-xs">{p.message}</p>}
          <p className="mt-1 text-xs text-muted-foreground">From {p.sent_by_name}</p>
          <div className="mt-2 grid grid-cols-2 gap-1">
            {ANSWERS.map((a) => (
              <Button key={a.key} size="sm" variant={a.key === "coming" ? "default" : "outline"} className={cn("h-7 text-xs", a.tone)}
                disabled={answer.isPending} onClick={() => answer.mutate({ id: p.id, response: a.key })}>
                {answer.isPending && answer.variables?.id === p.id && answer.variables?.response === a.key && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                {a.label}
              </Button>
            ))}
          </div>
        </div>
      ))}
      {prompts.length > 3 && <p className="rounded bg-background/90 px-2 py-1 text-right text-xs shadow">+{prompts.length - 3} more prompts</p>}
    </div>
  );
}

/**
 * Item 4.2: "Prompt doctor". The front desk or a nurse tells a doctor that a patient needs them.
 *
 * Pick why (waiting, urgent result, needs attention, other), the doctor (the patient's doctor by default, or anyone
 * on seat today) and how: in the app (a pop-up on the doctor's screen), SMS, email. Channels the doctor cannot be
 * reached on (no login, no phone or email on their staff record) are greyed out. Earlier prompts on this visit and the
 * doctors' answers are listed underneath, so nobody prompts twice without knowing.
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Loader2, Mail, MessageSquare, MonitorSmartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

const REASONS = [
  { key: "waiting", label: "Patient waiting" },
  { key: "urgent_result", label: "Urgent result" },
  { key: "attention", label: "Needs attention" },
  { key: "other", label: "Other" },
];
const CHANNELS = [
  { key: "app", label: "In the app", icon: MonitorSmartphone },
  { key: "sms", label: "SMS", icon: MessageSquare },
  { key: "email", label: "Email", icon: Mail },
] as const;
/** "Whoever is assigned to this visit" - the server looks the doctor up (used where the screen does not know them). */
const ASSIGNED = "__assigned__";
const DELIVERY: Record<string, string> = { sent: "sent", skipped: "not sent", failed: "failed", not_set_up: "not set up yet" };

export type PromptTarget = {
  id: number | string;
  patient_name?: string | null;
  doctor_id?: string | null;            // royan_staff id of the patient's doctor
  consulting_doctor?: string | null;
};

export function PromptDoctorDialog({ enc, open, onOpenChange, defaultReason = "waiting" }: {
  enc: PromptTarget | null; open: boolean; onOpenChange: (o: boolean) => void; defaultReason?: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [reason, setReason] = useState(defaultReason);
  const [message, setMessage] = useState("");
  const [doctor, setDoctor] = useState<string>("");
  const [channels, setChannels] = useState<string[]>(["app", "sms"]);

  useEffect(() => {
    if (!open) return;
    setReason(defaultReason); setMessage(""); setDoctor(enc?.doctor_id ?? ASSIGNED); setChannels(["app", "sms"]);
  }, [open, enc?.id]);

  const doctorsQ = useQuery({ queryKey: ["doctors-today"], queryFn: () => api.hospital.queue.doctorsToday(), enabled: open, staleTime: 60_000 });
  const doctors: any[] = doctorsQ.data?.doctors ?? [];
  const contactQ = useQuery({
    queryKey: ["doctor-contact", doctor],
    queryFn: () => api.hospital.queue.doctorContact({ staff_id: doctor }),
    enabled: open && !!doctor && doctor !== ASSIGNED,
  });
  const contact = contactQ.data;
  const historyQ = useQuery({
    queryKey: ["doctor-prompts", enc?.id],
    queryFn: () => api.hospital.queue.doctorPrompts(enc!.id),
    enabled: open && !!enc,
  });
  const history: any[] = historyQ.data?.prompts ?? [];

  // drop channels the doctor cannot be reached on; if none is left, pick the ones that work
  useEffect(() => {
    if (!contact?.found) return;
    setChannels((cs) => {
      const ok = cs.filter((c) => contact[c]);
      return ok.length ? ok : (["app", "sms", "email"] as string[]).filter((c) => contact[c]);
    });
  }, [contact?.found, contact?.app, contact?.sms, contact?.email]);

  const doctorOptions = useMemo(() => {
    const list = doctors.map((d) => ({ id: d.id, label: `${d.full_name}${d.room ? ` · ${d.room}` : ""}${d.on_seat ? "" : " (not in today)"}` }));
    if (enc?.doctor_id && !list.some((d) => d.id === enc.doctor_id)) list.unshift({ id: enc.doctor_id, label: enc.consulting_doctor ?? "The patient's doctor" });
    if (!enc?.doctor_id) list.unshift({ id: ASSIGNED, label: "The patient's own doctor" });
    return list;
  }, [doctors, enc?.doctor_id, enc?.consulting_doctor]);

  const send = useMutation({
    mutationFn: () => api.hospital.queue.promptDoctor(enc!.id, {
      reason, message: message.trim() || undefined, channels, doctor_staff_id: doctor && doctor !== ASSIGNED ? doctor : undefined,
    }),
    onSuccess: (r: any) => {
      const parts = Object.entries(r.delivery ?? {}).map(([k, v]: [string, any]) =>
        `${k === "app" ? "App" : k.toUpperCase()}: ${DELIVERY[v.status] ?? v.status}${v.why && v.status !== "sent" ? ` (${v.why})` : ""}`);
      const anySent = Object.values(r.delivery ?? {}).some((v: any) => v.status === "sent");
      toast({ title: anySent ? `${r.doctor} prompted` : `${r.doctor} was not reached`, description: parts.join(" · "),
              variant: anySent ? undefined : "destructive" });
      void qc.invalidateQueries({ queryKey: ["doctor-prompts", enc?.id] });
      if (anySent) onOpenChange(false);
    },
    onError: (e: any) => toast({ title: "Prompt not sent", description: e?.message, variant: "destructive" }),
  });

  const toggle = (c: string) => setChannels((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]));
  const canSend = !!enc && !!doctor && channels.length > 0 && (reason !== "other" || message.trim().length > 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><BellRing className="h-4 w-4 text-amber-600" />Prompt doctor</DialogTitle>
          <DialogDescription>{enc?.patient_name ?? "Patient"}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-1.5">
            {REASONS.map((r) => (
              <Button key={r.key} type="button" size="sm" variant={reason === r.key ? "default" : "outline"}
                className={cn("h-8 text-xs", reason === r.key && r.key === "urgent_result" && "bg-red-600 hover:bg-red-700")}
                onClick={() => setReason(r.key)}>{r.label}</Button>
            ))}
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Doctor</Label>
            <Select value={doctor} onValueChange={setDoctor}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder={doctorsQ.isLoading ? "Loading…" : "Choose the doctor"} /></SelectTrigger>
              <SelectContent>
                {doctorOptions.map((d) => <SelectItem key={d.id} value={d.id} className="text-xs">{d.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Send by</Label>
            <div className="flex flex-wrap gap-1.5">
              {CHANNELS.map(({ key, label, icon: Icon }) => {
                const reachable = !contact?.found || !!contact[key];
                const why = key === "app" ? "No login" : key === "sms" ? "No phone on file" : "No email on file";
                return (
                  <Button key={key} type="button" size="sm" variant={channels.includes(key) ? "default" : "outline"}
                    className="h-7 gap-1 text-xs" disabled={!reachable} title={reachable ? undefined : why} onClick={() => toggle(key)}>
                    <Icon className="h-3 w-3" />{label}{!reachable && <span className="font-normal opacity-70"> - {why.toLowerCase()}</span>}
                  </Button>
                );
              })}
            </div>
          </div>
          <Textarea rows={2} value={message} onChange={(e) => setMessage(e.target.value)}
            placeholder={reason === "other" ? "What is the doctor needed for? (required)" : "Note for the doctor (optional), e.g. waiting since 9am, BP 190/110"} />
          {history.length > 0 && (
            <div className="space-y-1 rounded-md border bg-muted/30 p-2 text-xs">
              <p className="font-medium text-muted-foreground">Earlier prompts on this visit</p>
              {history.slice(0, 5).map((p) => (
                <p key={p.id}>
                  {p.doctor_name}: {p.reason_label} · {p.minutes_ago < 1 ? "just now" : `${p.minutes_ago} min ago`} by {p.sent_by_name} -{" "}
                  {p.response_label
                    ? <span className={p.response === "cannot" ? "text-red-700" : "text-green-700"}>{p.response_label}</span>
                    : <span className="text-amber-700">no answer yet</span>}
                </p>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!canSend || send.isPending} onClick={() => send.mutate()} className="gap-1.5">
            {send.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BellRing className="h-3.5 w-3.5" />}Send prompt
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

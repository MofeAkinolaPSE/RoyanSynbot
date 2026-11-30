import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, Send } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

/**
 * Send a patient a message — the client's "text/email them that their
 * investigation is ready". SMS and WhatsApp go out over Termii, email over SMTP;
 * the server uses the phone/email on the patient record and skips any channel
 * with nothing on file (reported back per channel). WhatsApp is off by default
 * (parked for now); SMS + email are the standard channels.
 */
const ALL_CHANNELS: { key: string; label: string }[] = [
  { key: "sms", label: "SMS (text)" },
  { key: "email", label: "Email" },
  { key: "whatsapp", label: "WhatsApp" },
];

function defaultMessage(name: string, testName?: string): string {
  const t = testName ? ` (${testName})` : "";
  return `Dear ${name || "patient"}, your investigation result${t} at Royan Hospital is ready. Please visit the hospital or call us to collect it. — Royan Hospital`;
}

export function NotifyPatientDialog({
  open,
  onOpenChange,
  patientId,
  patientName,
  testName,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  patientId: number | string;
  patientName?: string;
  /** When notifying about a specific result, woven into the default message. */
  testName?: string;
}) {
  const { toast } = useToast();
  const [channels, setChannels] = useState<Record<string, boolean>>({ sms: true, email: true, whatsapp: false });
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (open) setMessage(defaultMessage(patientName ?? "", testName));
  }, [open, patientName, testName]);

  const toggle = (k: string) => setChannels((c) => ({ ...c, [k]: !c[k] }));
  const chosen = ALL_CHANNELS.filter((c) => channels[c.key]).map((c) => c.key);

  const send = useMutation({
    mutationFn: () => api.notifications.notifyPatient(patientId, { channels: chosen, message: message.trim() }),
    onSuccess: (res) => {
      const parts = (res.results ?? []).map((r) =>
        `${r.channel}: ${r.status}${r.reason ? ` (${r.reason})` : ""}${r.stub ? " [test mode]" : ""}`);
      toast({
        title: res.ok ? "Patient notified" : "Nothing was sent",
        description: parts.join(" · ") || "No channels selected",
        variant: res.ok ? undefined : "destructive",
      });
      if (res.ok) onOpenChange(false);
    },
    onError: (e: any) => toast({ title: "Could not notify patient", description: e?.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Notify patient</DialogTitle>
          <DialogDescription>
            {patientName ? <>Message <span className="font-medium">{patientName}</span>. </> : null}
            Sent to the phone / email on their record. A channel with nothing on file is skipped.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <Label className="text-xs">Channels</Label>
            <div className="mt-1.5 flex flex-wrap gap-4">
              {ALL_CHANNELS.map((c) => (
                <label key={c.key} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={!!channels[c.key]} onCheckedChange={() => toggle(c.key)} />
                  {c.label}
                </label>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Message</Label>
            <Textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={1600} />
            <p className="text-[10px] text-muted-foreground">{message.length}/1600</p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button className="gap-1.5" disabled={chosen.length === 0 || !message.trim() || send.isPending} onClick={() => send.mutate()}>
            {send.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

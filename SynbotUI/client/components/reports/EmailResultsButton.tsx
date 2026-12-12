/**
 * Item 4.3: "Email to patient" from the report viewer.
 *
 * "When the results are ready, just forward to email... if it's not straightforward, they won't do it."
 * One click: the email on the patient's record is filled in, so it is usually just Send. If there is none, type it and
 * it is saved to the record for next time. The report goes as a PDF on the letterhead chosen on screen. Only verified
 * results can be sent. Earlier sends are listed, so nobody sends twice without knowing.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { useAuth } from "@/components/AuthProvider";

// Who may send results out of the hospital - the same list as the server (notifications.RESULT_EMAIL_ROLES).
const SENDERS = ["doctor", "nurse", "lab", "radiology", "physiotherapist", "receptionist", "ops", "management", "admin"];

const when = (s: string) => new Date(s).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function EmailResultsButton({ kind, orderIds, company, showNames, disabledReason, others = [] }: {
  kind: "lab" | "scan"; orderIds: Array<number | string>; company?: string; showNames?: boolean; disabledReason?: string | null;
  /** the visit's other verified tests: tick to send them in the same email, each as its own report */
  others?: Array<{ id: number | string; test_name?: string | null }>;
}) {
  const [extra, setExtra] = useState<string[]>([]);
  const allIds = [...orderIds, ...extra];
  const qc = useQueryClient();
  const { toast } = useToast();
  const { roles } = useAuth();
  const blocked = disabledReason || (roles.some((r) => SENDERS.includes(r)) ? null : "Only clinical, lab, radiology and front-desk staff send results to patients");
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [save, setSave] = useState(true);
  const key = ["result-email", kind, orderIds.join(",")];
  const q = useQuery({ queryKey: key, queryFn: () => api.notifications.resultEmailStatus(kind, orderIds), enabled: open });
  useEffect(() => { if (open && q.data) setTo(q.data.patient_email ?? ""); }, [open, q.data?.patient_email]);

  const send = useMutation({
    mutationFn: () => api.notifications.emailResults({ kind, order_ids: allIds, to_email: to.trim() || undefined, save_email: save,
                                                       note: note.trim() || undefined, company, show_names: showNames || undefined }),
    onSuccess: (r: any) => {
      toast({ title: "Results sent", description: `Emailed to ${r.to} as ${r.filename}` });
      setOpen(false); setNote("");
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e: any) => { toast({ title: "Not sent", description: e?.message, variant: "destructive" }); void q.refetch(); },
  });

  const sent: any[] = q.data?.sent ?? [];
  const changed = !!q.data?.patient_email && to.trim().toLowerCase() !== q.data.patient_email.toLowerCase();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className="gap-1.5" disabled={!!blocked} title={blocked ?? "Email this report to the patient as a PDF"}>
          <Mail className="h-3.5 w-3.5" /> Email to patient
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-2.5">
        <p className="text-sm font-medium">Email to {q.data?.patient_name ?? "the patient"}</p>
        {q.isLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : (
          <>
            <Input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="patient@example.com" autoFocus={!q.data?.patient_email} />
            {!q.data?.patient_email && <p className="text-xs text-amber-700">No email on the patient's record - type it in.</p>}
            {(!q.data?.patient_email || changed) && (
              <label className="flex items-center gap-2 text-xs">
                <Checkbox checked={save} onCheckedChange={(v) => setSave(!!v)} />Save this email to the patient's record
              </label>
            )}
            {others.length > 0 && (
              <div className="space-y-1 rounded border p-2 text-xs">
                <p className="font-medium">Also send (each as its own report):</p>
                {others.map((o) => (
                  <label key={o.id} className="flex items-center gap-2">
                    <Checkbox checked={extra.includes(String(o.id))}
                      onCheckedChange={(v) => setExtra((x) => (v ? [...x, String(o.id)] : x.filter((i) => i !== String(o.id))))} />
                    {o.test_name ?? `Test #${o.id}`}
                  </label>
                ))}
              </div>
            )}
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Message to the patient (optional)" className="text-xs" />
            {sent.length > 0 && (
              <div className="space-y-0.5 rounded bg-muted/50 p-2 text-xs">
                {sent.slice(0, 3).map((s, i) => (
                  <p key={i} className={s.status === "sent" ? "text-green-700 dark:text-green-400" : "text-red-700"}>
                    {s.status === "sent" ? "Sent" : "Failed"} to {s.to_email} · {when(s.sent_at)} · {s.sent_by_name}
                  </p>
                ))}
              </div>
            )}
            <Button size="sm" className="w-full gap-1.5" disabled={!to.trim() || send.isPending} onClick={() => send.mutate()}>
              {send.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
              {sent.some((s) => s.status === "sent") ? "Send again" : "Send"}
            </Button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

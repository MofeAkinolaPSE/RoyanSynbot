/**
 * Replies inbox (client, 5 Dec: "Nobody wants to have to go to the email to pick their feedback").
 *
 * Emails patients send back to the hospital's address are read by the server every couple of minutes and shown here,
 * matched to the patient by their email on file. Staff read the conversation, see what was sent to that person before,
 * and answer from here; the answer goes out from the hospital address as a normal reply. Bounces (addresses that do
 * not exist) are kept apart so the patient's email can be corrected, and automatic mail (newsletters, Google notices) is
 * filed away under "Other".
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Archive, CheckCircle2, Inbox, Loader2, Mail, RefreshCw, RotateCcw, Search, Send, User } from "lucide-react";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const VIEWS = [
  { id: "open", label: "To answer" },
  { id: "done", label: "Answered" },
  { id: "bounces", label: "Bounces" },
  { id: "other", label: "Other" },
] as const;

const when = (s?: string | null) => {
  if (!s) return "";
  const d = new Date(s);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};
const full = (s?: string | null) => (s ? new Date(s).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");

/** Unread count for the tab badge. */
export function useInboxUnread() {
  return useQuery({ queryKey: ["inbox-unread"], queryFn: () => api.notifications.inboxUnread(), refetchInterval: 60_000 }).data?.unread ?? 0;
}

export function RepliesInbox() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [view, setView] = useState<string>("open");
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [sel, setSel] = useState<number | null>(null);
  const [answer, setAnswer] = useState("");
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 400); return () => clearTimeout(t); }, [q]);

  const list = useQuery({ queryKey: ["inbox", view, dq], queryFn: () => api.notifications.inbox(view, dq || undefined), refetchInterval: 60_000 });
  const th = useQuery({ queryKey: ["inbox-thread", sel], queryFn: () => api.notifications.inboxThread(sel!), enabled: sel != null });
  useEffect(() => { setAnswer(""); }, [sel]);
  useEffect(() => { if (th.data) void qc.invalidateQueries({ queryKey: ["inbox-unread"] }); }, [th.data, qc]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["inbox"] });
    void qc.invalidateQueries({ queryKey: ["inbox-unread"] });
    void qc.invalidateQueries({ queryKey: ["inbox-thread"] });
  };
  const check = useMutation({
    mutationFn: () => api.notifications.inboxCheck(),
    onSuccess: (r: any) => {
      refresh();
      if (r?.error) toast({ title: "Could not read the mailbox", description: r.error, variant: "destructive" });
      else if (r?.skipped) toast({ title: "Email is not set up on this server", description: r.skipped });
      else {
        const n = Object.values(r?.added ?? {}).reduce((a: number, b: any) => a + Number(b || 0), 0);
        toast({ title: n ? `${n} new message${n === 1 ? "" : "s"}` : "No new messages" });
      }
    },
    onError: (e: any) => toast({ title: "Could not check", description: e?.message, variant: "destructive" }),
  });
  const send = useMutation({
    mutationFn: () => api.notifications.inboxReply(sel!, answer),
    onSuccess: () => { toast({ title: "Answer sent" }); setAnswer(""); refresh(); },
    onError: (e: any) => toast({ title: "Not sent", description: e?.message, variant: "destructive" }),
  });
  const status = useMutation({
    mutationFn: (s: string) => api.notifications.inboxStatus(sel!, s),
    onSuccess: () => refresh(),
    onError: (e: any) => toast({ title: "Not changed", description: e?.message, variant: "destructive" }),
  });

  const msgs: any[] = list.data?.messages ?? [];
  const counts = list.data?.counts ?? {};
  const state = list.data?.state;
  const m = th.data?.message;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border p-0.5">
          {VIEWS.map((v) => (
            <button key={v.id} onClick={() => { setView(v.id); setSel(null); }}
              className={cn("rounded px-3 py-1 text-xs font-medium", view === v.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
              {v.label}
              {v.id === "open" && counts.open > 0 && <span className="ml-1.5">({counts.open})</span>}
              {v.id === "bounces" && counts.bounces > 0 && <span className="ml-1.5">({counts.bounces})</span>}
            </button>
          ))}
        </div>
        <div className="relative w-64">
          <Search className="absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
          <Input className="h-8 pl-7 text-sm" placeholder="Search name, email, MRN, text" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          {list.data && !list.data.configured && <span className="text-amber-600">Email is not set up on this server</span>}
          {state?.last_error && <span className="text-red-600" title={state.last_error}>Last check failed</span>}
          {state?.checked_at && <span>Checked {when(state.checked_at)}</span>}
          <Button size="sm" variant="outline" className="h-8" disabled={check.isPending} onClick={() => check.mutate()}>
            {check.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}<span className="ml-1">Check now</span>
          </Button>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(280px,2fr)_3fr]">
        <Card className="overflow-hidden">
          <CardContent className="max-h-[640px] overflow-y-auto p-0">
            {list.isLoading ? (
              <div className="flex justify-center p-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
            ) : msgs.length === 0 ? (
              <div className="p-8 text-center text-sm text-muted-foreground">
                <Inbox className="mx-auto mb-2 h-8 w-8 opacity-40" />
                {view === "open" ? "Nothing waiting. When a patient answers one of our emails, it appears here." : "Nothing here."}
              </div>
            ) : msgs.map((x) => (
              <button key={x.id} onClick={() => setSel(x.id)}
                className={cn("block w-full border-b px-3 py-2.5 text-left hover:bg-muted/50", sel === x.id && "bg-muted")}>
                <div className="flex items-center gap-2">
                  {x.status === "new" && <span className="h-2 w-2 shrink-0 rounded-full bg-blue-500" />}
                  <span className={cn("truncate text-sm", x.status === "new" && "font-semibold")}>{x.patient_name || x.name || x.address}</span>
                  {x.mrn && <span className="shrink-0 font-mono text-[10px] text-muted-foreground"><Mrn v={x.mrn} /></span>}
                  <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{when(x.at)}</span>
                </div>
                <p className="truncate text-xs font-medium">{x.subject || "(no subject)"}</p>
                <p className="truncate text-xs text-muted-foreground">{(x.body || "").slice(0, 140)}</p>
                {x.kind === "bounce" && <Badge variant="outline" className="mt-1 border-red-300 text-[10px] text-red-600">Not delivered</Badge>}
              </button>
            ))}
          </CardContent>
        </Card>

        <Card>
          {!sel ? (
            <CardContent className="flex h-full min-h-[300px] items-center justify-center text-sm text-muted-foreground">
              <div className="text-center"><Mail className="mx-auto mb-2 h-8 w-8 opacity-40" />Choose a message to read and answer it.</div>
            </CardContent>
          ) : th.isLoading || !m ? (
            <CardContent className="flex justify-center p-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></CardContent>
          ) : (
            <>
              <CardHeader className="space-y-1 pb-3">
                <CardTitle className="text-base">{m.subject || "(no subject)"}</CardTitle>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>{m.name ? `${m.name} <${m.address}>` : m.address}</span>
                  {th.data.patient ? (
                    <Link to={`/hospital/patients/${th.data.patient.mrn}`} className="inline-flex items-center gap-1 text-primary hover:underline">
                      <User className="h-3 w-3" />{th.data.patient.first_name} {th.data.patient.middle_name} {th.data.patient.last_name} · <Mrn v={th.data.patient.mrn} />
                    </Link>
                  ) : <span className="italic">No patient has this email on file</span>}
                </div>
                <div className="flex gap-2 pt-1">
                  {m.status !== "done" ? (
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => status.mutate("done")}><CheckCircle2 className="mr-1 h-3.5 w-3.5" />Mark handled</Button>
                  ) : (
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => status.mutate("read")}><RotateCcw className="mr-1 h-3.5 w-3.5" />Reopen</Button>
                  )}
                  {m.status !== "archived" && (
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => status.mutate("archived")}><Archive className="mr-1 h-3.5 w-3.5" />Not for us</Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {m.kind === "bounce" && (
                  <p className="flex gap-2 rounded-md bg-red-50 p-2 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-300">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    An email to <b>{m.address}</b> could not be delivered - the address is wrong or no longer used. Correct it on the patient's record; it has been left off future emails.
                  </p>
                )}
                <div className="max-h-[380px] space-y-2 overflow-y-auto">
                  {(th.data.thread as any[]).map((t) => (
                    <div key={t.id} className={cn("rounded-md border p-3 text-sm", t.direction === "out" ? "ml-8 border-primary/30 bg-primary/5" : "mr-8", t.id === m.id && "ring-1 ring-primary/40")}>
                      <div className="mb-1 flex justify-between text-[11px] text-muted-foreground">
                        <span>{t.direction === "out" ? `Answered by ${t.staff_name || "staff"}` : (t.name || t.address)}</span>
                        <span>{full(t.at)}</span>
                      </div>
                      <p className="whitespace-pre-wrap break-words">{t.body || <i className="text-muted-foreground">(no text)</i>}</p>
                      {t.attachments > 0 && <p className="mt-1 text-[11px] text-muted-foreground">{t.attachments} attachment{t.attachments === 1 ? "" : "s"} - open the hospital mailbox to see {t.attachments === 1 ? "it" : "them"}.</p>}
                    </div>
                  ))}
                </div>
                {m.kind !== "bounce" && (
                  <div className="space-y-2">
                    <Textarea rows={5} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder={`Answer ${m.name || m.address}…`} />
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-muted-foreground">Goes from the hospital email address as a reply, with your name kept here.</span>
                      <Button size="sm" disabled={!answer.trim() || send.isPending} onClick={() => send.mutate()}>
                        {send.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}<span className="ml-1">Send answer</span>
                      </Button>
                    </div>
                  </div>
                )}
                {(th.data.sent_before as any[]).length > 0 && (
                  <div className="border-t pt-2">
                    <p className="mb-1 text-xs font-medium text-muted-foreground">What we sent this address before</p>
                    {(th.data.sent_before as any[]).map((s, i) => (
                      <p key={i} className="truncate text-xs text-muted-foreground">
                        {when(s.sent_at)} · {s.campaign_name || s.channel} · {String(s.message || "").slice(0, 100)}
                      </p>
                    ))}
                  </div>
                )}
              </CardContent>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

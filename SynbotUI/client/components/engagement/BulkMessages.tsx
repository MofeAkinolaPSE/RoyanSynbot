/**
 * Item 4.5: bulk SMS / email to patients (client, 5 Dec).
 *
 * "Easy - not typing numbers or searching for clients. How many numbers do we have? Select all, type the message, add a
 * campaign name." Pick SMS or email, narrow the list if you want (search, gender, age, last visit, HMO), tick "all
 * matching" or pick people, write the message ({first_name} fills in each name), send yourself a test, then send.
 *
 * The server sends a campaign in small batches under an hourly SMS / daily email ceiling, so a big campaign cannot
 * overload the system or the email account; it can be paused or cancelled half way. Families sharing a phone get one
 * message, and people on the opt-out list are left out.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban, CheckSquare, ChevronLeft, ChevronRight, Loader2, Mail, MessageSquare, Pause, Play, Send, Square, Users, X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { brand } from "@/lib/identity";

/** auto = one message per patient: SMS when the record has a mobile, email when it has only an email (user, 6 Dec). */
type Channel = "sms" | "email" | "auto";
const CHANNEL_CARDS: { c: Channel; label: string; what: string }[] = [
  { c: "sms", label: "SMS", what: "have a mobile number" },
  { c: "email", label: "Email", what: "have an email" },
  { c: "auto", label: "SMS or email", what: "reachable - one message each, by SMS, or email if no mobile" },
];
type Filters = { q: string; gender: string; age_min: string; age_max: string; last_visit: string; hmo: string };
const NO_FILTERS: Filters = { q: "", gender: "", age_min: "", age_max: "", last_visit: "", hmo: "" };
const ANY = "__all__";

/** SMS parts a message costs (160 characters in one, 153 per part after that; 70/67 with emoji or accents). */
export function smsParts(text: string) {
  const gsm = [...text].every((c) => c.charCodeAt(0) < 128);
  const [one, part] = gsm ? [160, 153] : [70, 67];
  return text.length <= one ? 1 : Math.ceil(text.length / part);
}
const sample = (t: string) => t.replace(/\{first_name\}/g, "Oluwaseun").replace(/\{name\}/g, "Oluwaseun Adebayo").replace(/\{mrn\}/g, "RH26-12345").replace(/\{link\}/g, "[their feedback link]");
const ago = (s?: string | null) => {
  if (!s) return "never";
  const d = (Date.now() - new Date(s).getTime()) / 86_400_000;
  return d < 1 ? "today" : d < 60 ? `${Math.round(d)} days ago` : d < 730 ? `${Math.round(d / 30)} months ago` : `${Math.round(d / 365)} years ago`;
};
const STATUS: Record<string, string> = {
  queued: "bg-yellow-500/15 text-yellow-700 dark:text-yellow-400", sending: "bg-blue-500/15 text-blue-700 dark:text-blue-400",
  paused: "bg-orange-500/15 text-orange-700 dark:text-orange-400", done: "bg-green-500/15 text-green-700 dark:text-green-400",
  cancelled: "bg-muted text-muted-foreground",
};

export function BulkMessages({ setup, templates }: { setup: any; templates: any[] }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [channel, setChannel] = useState<Channel>("sms");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<"all" | "picked">("all");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [formId, setFormId] = useState(""); // a feedback form: each person gets their own one-time {link}
  const [testTo, setTestTo] = useState(() => localStorage.getItem("bulk-test-to") ?? "");
  const [confirm, setConfirm] = useState(false);

  useEffect(() => { const t = setTimeout(() => { setFilters((f) => ({ ...f, q })); setPage(1); }, 400); return () => clearTimeout(t); }, [q]);
  const setF = (k: keyof Filters, v: string) => { setFilters((f) => ({ ...f, [k]: v === ANY ? "" : v })); setPage(1); };
  const resetPicks = () => { setMode("all"); setPicked(new Set()); setExcluded(new Set()); };

  const filterBody = useMemo(() => ({
    q: filters.q || undefined, gender: filters.gender || undefined, last_visit: filters.last_visit || undefined, hmo: filters.hmo || undefined,
    age_min: filters.age_min ? Number(filters.age_min) : undefined, age_max: filters.age_max ? Number(filters.age_max) : undefined,
  }), [filters]);
  const audienceBody = { ...filterBody, mode, patient_ids: [...picked], exclude_ids: [...excluded] };

  const aud = useQuery({
    queryKey: ["campaign-audience", channel, filterBody, page],
    queryFn: () => api.notifications.audience({ ...filterBody, channel, page, size: 50 }),
    placeholderData: keepPreviousData,
  });
  // each channel's reach WITH the current filters, so the cards move when a filter changes (user, 6 Dec)
  const reach: Partial<Record<Channel, number>> = aud.data?.reach ?? {};
  const filtered = Object.values(filterBody).some((v) => v !== undefined);
  const hasSms = channel !== "email";
  const hasEmail = channel !== "sms";

  const [debouncedMsg, setDebouncedMsg] = useState("");
  useEffect(() => { const t = setTimeout(() => setDebouncedMsg(message), 500); return () => clearTimeout(t); }, [message]);
  const prev = useQuery({
    queryKey: ["campaign-preview", channel, audienceBody, debouncedMsg],
    queryFn: () => api.notifications.campaignPreview({ name: name || "x", channel, subject, message: debouncedMsg || " ", audience: audienceBody }),
    placeholderData: keepPreviousData,
  });

  const camps = useQuery({
    queryKey: ["campaigns"],
    queryFn: () => api.notifications.campaigns(),
    refetchInterval: (query) => ((query.state.data?.campaigns ?? []).some((c: any) => ["queued", "sending"].includes(c.status)) ? 4000 : 30000),
  });

  const ready = channel === "sms" ? setup?.sms?.configured : channel === "email" ? setup?.email?.configured
    : setup?.sms?.configured || setup?.email?.configured;
  const byChannel: { sms?: number; email?: number } = prev.data?.by_channel ?? {};
  const needSubject = channel === "email" || (channel === "auto" && (byChannel.email ?? 0) > 0);
  const rows: any[] = aud.data?.rows ?? [];
  const matching = aud.data?.matching ?? 0;
  const pages = Math.max(1, Math.ceil(matching / 50));
  const selectedCount = prev.data?.recipients ?? (mode === "all" ? matching - excluded.size : picked.size);
  const isChecked = (id: number) => (mode === "all" ? !excluded.has(id) : picked.has(id));
  const toggle = (id: number) => {
    const upd = (s: Set<number>) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; };
    mode === "all" ? setExcluded(upd) : setPicked(upd);
  };
  const pageAllChecked = rows.length > 0 && rows.every((r) => isChecked(r.id));
  const togglePage = () => {
    const ids = rows.map((r) => r.id);
    if (mode === "all") setExcluded((s) => { const n = new Set(s); ids.forEach((i) => (pageAllChecked ? n.add(i) : n.delete(i))); return n; });
    else setPicked((s) => { const n = new Set(s); ids.forEach((i) => (pageAllChecked ? n.delete(i) : n.add(i))); return n; });
  };

  const test = useMutation({
    mutationFn: () => api.notifications.testSend({ channel, to: testTo, message, subject: subject || undefined }),
    onSuccess: (r: any) => { localStorage.setItem("bulk-test-to", testTo); toast({ title: "Test sent", description: `To ${r.to}` }); },
    onError: (e: any) => toast({ title: "Test not sent", description: e?.message, variant: "destructive" }),
  });
  const create = useMutation({
    mutationFn: () => api.notifications.createCampaign({ name, channel, subject: subject || undefined, message, audience: audienceBody, feedback_form_id: formId ? Number(formId) : undefined }),
    onSuccess: (c: any) => {
      toast({ title: "Campaign started", description: `${c.total.toLocaleString()} ${channel === "sms" ? "SMS" : channel === "email" ? "emails" : "messages"} queued. They go out in batches; follow it below.` });
      setConfirm(false); setName(""); setSubject(""); setMessage(""); setFormId(""); resetPicks();
      void qc.invalidateQueries({ queryKey: ["campaigns"] });
      void qc.invalidateQueries({ queryKey: ["notif-logs"] });
    },
    onError: (e: any) => toast({ title: "Not started", description: e?.message, variant: "destructive" }),
  });
  const act = useMutation({
    mutationFn: (p: { id: number; action: "pause" | "resume" | "cancel" }) => api.notifications.campaignAction(p.id, p.action),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["campaigns"] }),
    onError: (e: any) => toast({ title: "Could not change the campaign", description: e?.message, variant: "destructive" }),
  });

  const parts = hasSms ? (prev.data?.sms_pages ?? smsParts(sample(message))) : 0; // the server counts the real link length
  const canSend = ready && name.trim() && message.trim() && selectedCount > 0 && (!needSubject || subject.trim());
  const forms = useQuery({ queryKey: ["feedback-forms"], queryFn: () => api.feedback.forms(), staleTime: 60_000 });
  const activeForms = (forms.data?.forms ?? []).filter((x: any) => x.active);
  const pickForm = (id: string) => {
    setFormId(id === ANY ? "" : id);
    if (id !== ANY && !message.includes("{link}")) setMessage((m) => (m.trim() ? m.trimEnd() + " {link}" : channel !== "email"
      ? brand("Dear {first_name}, thanks for visiting Royan Hospital. How did we do? (1 min)\n\n{link}")
      : brand("Dear {first_name},\n\nThank you for choosing Royan Hospital. Please tell us how your visit went - it takes about a minute:\n\n{link}\n\nKind regards,\nRoyan Hospital")));
  };
  const chTemplates = templates.filter((t) => t.channel === (channel === "auto" ? "sms" : channel));

  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
        {/* ── Who ─────────────────────────────────────────────── */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><Users className="h-4 w-4" /> 1. Who gets it</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {CHANNEL_CARDS.map(({ c, label, what }) => (
                <button key={c} type="button" onClick={() => { setChannel(c); setPage(1); resetPicks(); }}
                  className={cn("flex items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                    channel === c ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/50")}>
                  {c === "sms" ? <MessageSquare className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />
                    : c === "email" ? <Mail className="mt-0.5 h-5 w-5 shrink-0 text-purple-600" />
                    : <Send className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />}
                  <div>
                    <p className="text-sm font-medium">{label}</p>
                    <p className="text-xs text-muted-foreground">
                      {reach[c] === undefined ? "…" : <><b className="text-foreground">{reach[c]!.toLocaleString()}</b> {filtered ? "matching patients" : "patients"} {what}</>}
                    </p>
                  </div>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2 md:grid-cols-6">
              <Input className="col-span-2 h-8 text-sm" placeholder="Search name, MRN, phone…" value={q} onChange={(e) => setQ(e.target.value)} />
              <Select value={filters.gender || ANY} onValueChange={(v) => setF("gender", v)}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={ANY}>Any gender</SelectItem><SelectItem value="female">Female</SelectItem><SelectItem value="male">Male</SelectItem></SelectContent>
              </Select>
              <div className="flex items-center gap-1">
                <Input className="h-8 px-2 text-xs" placeholder="Age from" inputMode="numeric" value={filters.age_min} onChange={(e) => setF("age_min", e.target.value.replace(/\D/g, ""))} />
                <Input className="h-8 px-2 text-xs" placeholder="to" inputMode="numeric" value={filters.age_max} onChange={(e) => setF("age_max", e.target.value.replace(/\D/g, ""))} />
              </div>
              <Select value={filters.last_visit || ANY} onValueChange={(v) => setF("last_visit", v)}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>Any last visit</SelectItem>
                  <SelectItem value="30">Seen in the last 30 days</SelectItem>
                  <SelectItem value="90">Seen in the last 3 months</SelectItem>
                  <SelectItem value="180">Seen in the last 6 months</SelectItem>
                  <SelectItem value="365">Seen in the last year</SelectItem>
                  <SelectItem value="over365">Not seen for over a year</SelectItem>
                  <SelectItem value="never">No visit on record</SelectItem>
                </SelectContent>
              </Select>
              <Select value={filters.hmo || ANY} onValueChange={(v) => setF("hmo", v)}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectItem value={ANY}>Any payer</SelectItem>
                  <SelectItem value="__self__">Self-pay (no HMO)</SelectItem>
                  <SelectItem value="__any__">Any HMO</SelectItem>
                  {(aud.data?.hmos ?? []).map((h: any) => <SelectItem key={h.name} value={h.name}>{h.name} ({h.n})</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/50 px-3 py-2">
              <div className="flex items-center gap-2 text-sm">
                <Button size="sm" variant={mode === "all" && excluded.size === 0 ? "default" : "outline"} className="h-7 gap-1.5"
                  onClick={resetPicks} disabled={!matching}>
                  <CheckSquare className="h-3.5 w-3.5" /> Select all {matching.toLocaleString()}
                </Button>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => { setMode("picked"); setPicked(new Set()); setExcluded(new Set()); }}>
                  <Square className="mr-1 h-3.5 w-3.5" /> Clear
                </Button>
                {aud.isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
              </div>
              <p className="text-sm"><span className="text-lg font-semibold">{(selectedCount || 0).toLocaleString()}</span> <span className="text-muted-foreground">will get it</span>
                {aud.data && aud.data.unique_contacts < aud.data.matching && mode === "all" && (
                  <span className="ml-1 text-xs text-muted-foreground">(families sharing a {channel === "sms" ? "phone" : channel === "email" ? "email" : "phone or email"} get one)</span>
                )}
                {channel === "auto" && byChannel.sms !== undefined && (
                  <span className="ml-1 block text-right text-xs text-muted-foreground">
                    {(byChannel.sms ?? 0).toLocaleString()} by SMS · {(byChannel.email ?? 0).toLocaleString()} by email
                  </span>
                )}
              </p>
            </div>

            <div className="max-h-[420px] overflow-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                  <tr>
                    <th className="w-8 p-2"><Checkbox checked={pageAllChecked} onCheckedChange={togglePage} aria-label="This page" /></th>
                    <th className="p-2 text-left">Patient</th>
                    <th className="p-2 text-left">{channel === "sms" ? "Phone" : channel === "email" ? "Email" : "Phone / email"}</th>
                    <th className="hidden p-2 text-left md:table-cell">Age</th>
                    <th className="hidden p-2 text-left md:table-cell">Payer</th>
                    <th className="p-2 text-left">Last visit</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={cn("cursor-pointer border-t hover:bg-muted/40", !isChecked(r.id) && "opacity-50")} onClick={() => toggle(r.id)}>
                      <td className="p-2" onClick={(e) => e.stopPropagation()}><Checkbox checked={isChecked(r.id)} onCheckedChange={() => toggle(r.id)} /></td>
                      <td className="p-2"><p className="font-medium">{r.first_name} {r.middle_name} {r.last_name}</p><p className="font-mono text-xs text-muted-foreground"><Mrn v={r.mrn} /></p></td>
                      <td className="p-2 font-mono text-xs">
                        {r.via === "email" && <Mail className="mr-1 inline h-3 w-3 text-purple-600" />}
                        {r.via === "sms" && <MessageSquare className="mr-1 inline h-3 w-3 text-blue-600" />}
                        {r.contact}
                      </td>
                      <td className="hidden p-2 text-xs md:table-cell">{r.age ?? "-"}{r.gender ? ` · ${String(r.gender)[0].toUpperCase()}` : ""}</td>
                      <td className="hidden max-w-[140px] truncate p-2 text-xs md:table-cell">{r.hmo_provider || "Self-pay"}</td>
                      <td className="p-2 text-xs text-muted-foreground">{ago(r.last_visit)}</td>
                    </tr>
                  ))}
                  {!rows.length && (
                    <tr><td colSpan={6} className="p-6 text-center text-sm text-muted-foreground">
                      {aud.isLoading ? "Loading…" : `No patient here has ${channel === "sms" ? "a mobile number" : channel === "email" ? "an email" : "a mobile number or email"}.`}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{matching.toLocaleString()} matching · page {page} of {pages}</span>
              <div className="flex gap-1">
                <Button size="icon" variant="outline" className="h-7 w-7" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}><ChevronLeft className="h-3.5 w-3.5" /></Button>
                <Button size="icon" variant="outline" className="h-7 w-7" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}><ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── What ─────────────────────────────────────────────── */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><Send className="h-4 w-4" /> 2. The message</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {!ready && (
              <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                {channel === "sms" ? "SMS is" : channel === "email" ? "Email is" : "Neither SMS nor email is"} not set up on this server yet, so nothing can be sent. You can still choose people and write the message.
              </p>
            )}
            <div className="space-y-1">
              <Label className="text-xs">Campaign name *</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. December health check promo" className="h-8 text-sm" />
            </div>
            {chTemplates.length > 0 && (
              <Select onValueChange={(id) => { const t = chTemplates.find((x) => String(x.id) === id); if (t) setMessage(t.body); }}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Start from a template…" /></SelectTrigger>
                <SelectContent>{chTemplates.map((t) => <SelectItem key={t.id} value={String(t.id)}>{t.name}</SelectItem>)}</SelectContent>
              </Select>
            )}
            {hasEmail && (
              <div className="space-y-1">
                <Label className="text-xs">{channel === "auto" ? "Email subject (for those who get it by email)" : "Subject"}{needSubject ? " *" : ""}</Label>
                <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Free blood pressure check this Saturday" className="h-8 text-sm" />
              </div>
            )}
            {channel === "auto" && (
              <p className="text-[11px] text-muted-foreground">One message per patient: by SMS when they have a mobile number, otherwise by email. Nobody gets both. Keep it short - it is an SMS for most people.</p>
            )}
            {activeForms.length > 0 && (
              <div className="space-y-1">
                <Label className="text-xs">Attach a feedback form (optional)</Label>
                <Select value={formId || ANY} onValueChange={pickForm}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ANY}>No form</SelectItem>
                    {activeForms.map((x: any) => <SelectItem key={x.id} value={String(x.id)}>{x.title}</SelectItem>)}
                  </SelectContent>
                </Select>
                {formId && (
                  <p className="text-[11px] text-muted-foreground">
                    Each person gets their own one-time link where <span className="font-mono">{"{link}"}</span> sits. Answers arrive in the Feedback tab.
                    {!forms.data?.public_url_set && " Sending is off until IT sets the feedback-only address (FEEDBACK_PUBLIC_URL)."}
                  </p>
                )}
              </div>
            )}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-xs">Message *</Label>
                <div className="flex gap-1">
                  {["{first_name}", "{name}", "{mrn}"].map((p) => (
                    <button key={p} type="button" className="rounded border px-1.5 py-0.5 font-mono text-[10px] hover:bg-muted" onClick={() => setMessage((m) => (m + " " + p).trimStart())}>{p}</button>
                  ))}
                </div>
              </div>
              <Textarea rows={channel === "email" ? 9 : 5} value={message} onChange={(e) => setMessage(e.target.value)}
                placeholder={channel === "email" ? brand("Dear {first_name},\n\n…\n\nRoyan Hospital") : brand("Dear {first_name}, Royan Hospital is offering…")} />
              <p className="text-right text-xs text-muted-foreground">
                {hasSms ? `${sample(message).length} characters · ${parts} SMS part${parts === 1 ? "" : "s"} per ${channel === "auto" ? "SMS" : "person"}` : `${message.length} characters`}
              </p>
            </div>
            {message.trim() && (
              <div className="rounded-md border bg-muted/30 p-2 text-xs">
                <p className="mb-1 font-medium text-muted-foreground">How it reads</p>
                <p className="whitespace-pre-wrap">{sample(message)}</p>
              </div>
            )}
            <div className="flex items-end gap-2">
              <div className="flex-1 space-y-1">
                <Label className="text-xs">Send a test to yourself first</Label>
                <Input className="h-8 text-sm" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={channel === "sms" ? "your phone, e.g. 0803…" : channel === "email" ? "your email" : "your phone or email"} />
              </div>
              <Button size="sm" variant="outline" disabled={!ready || !testTo.trim() || !message.trim() || test.isPending} onClick={() => test.mutate()}>
                {test.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Send test"}
              </Button>
            </div>

            <div className="space-y-1 rounded-md border p-3 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">People</span><span className="font-medium">{(selectedCount || 0).toLocaleString()}</span></div>
              {channel === "auto" && byChannel.sms !== undefined && (
                <div className="flex justify-between"><span className="text-muted-foreground">By SMS / by email</span><span className="font-medium">{(byChannel.sms ?? 0).toLocaleString()} / {(byChannel.email ?? 0).toLocaleString()}</span></div>
              )}
              {hasSms && prev.data?.total_pages != null && (
                <div className="flex justify-between"><span className="text-muted-foreground">SMS parts in total</span><span className="font-medium">{Number(prev.data.total_pages).toLocaleString()}</span></div>
              )}
              {prev.data?.eta && <div className="flex justify-between"><span className="text-muted-foreground">Time to send</span><span className="font-medium">{prev.data.eta}</span></div>}
              <p className="pt-1 text-[11px] text-muted-foreground">
                Sent in batches: at most {[hasSms && `${prev.data?.limits?.sms_per_hour?.toLocaleString() ?? "…"} SMS an hour`, hasEmail && `${prev.data?.limits?.email_per_day ?? "…"} emails a day`].filter(Boolean).join(" and ")}, so the system and the messaging accounts are never overloaded.
              </p>
            </div>
            <Button className="w-full gap-2" disabled={!canSend} onClick={() => setConfirm(true)}>
              <Send className="h-4 w-4" /> Send to {(selectedCount || 0).toLocaleString()} {selectedCount === 1 ? "person" : "people"}
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* ── Campaigns ─────────────────────────────────────────── */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Campaigns</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {(camps.data?.campaigns ?? []).length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">No campaigns yet.</p>}
          {(camps.data?.campaigns ?? []).map((c: any) => {
            const done = c.sent + c.failed + c.skipped;
            return (
              <div key={c.id} className="rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {c.channel === "sms" ? <MessageSquare className="h-4 w-4 text-blue-600" /> : <Mail className="h-4 w-4 text-purple-600" />}
                    <span className="font-medium">{c.name}</span>
                    <Badge variant="outline" className={cn("border-0 text-xs capitalize", STATUS[c.status])}>{c.status}</Badge>
                  </div>
                  <div className="flex items-center gap-1">
                    {["queued", "sending"].includes(c.status) && <Button size="sm" variant="outline" className="h-7 gap-1" onClick={() => act.mutate({ id: c.id, action: "pause" })}><Pause className="h-3 w-3" /> Pause</Button>}
                    {c.status === "paused" && <Button size="sm" variant="outline" className="h-7 gap-1" onClick={() => act.mutate({ id: c.id, action: "resume" })}><Play className="h-3 w-3" /> Resume</Button>}
                    {["queued", "sending", "paused"].includes(c.status) && (
                      <Button size="sm" variant="ghost" className="h-7 gap-1 text-red-600"
                        onClick={() => { if (window.confirm(`Cancel "${c.name}"? Messages not sent yet will not go.`)) act.mutate({ id: c.id, action: "cancel" }); }}>
                        <X className="h-3 w-3" /> Cancel
                      </Button>
                    )}
                  </div>
                </div>
                <Progress value={c.total ? (done / c.total) * 100 : 0} className="my-2 h-2" />
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span><b className="text-green-700 dark:text-green-400">{c.sent.toLocaleString()}</b> sent</span>
                  {c.failed > 0 && <span><b className="text-red-600">{c.failed.toLocaleString()}</b> failed</span>}
                  {c.skipped > 0 && <span>{c.skipped.toLocaleString()} not sent</span>}
                  <span>of {c.total.toLocaleString()}</span>
                  {c.sms_pages && <span>{c.sms_pages} part{c.sms_pages > 1 ? "s" : ""} each</span>}
                  <span>· {c.created_by_name ?? "-"}, {new Date(c.created_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                </div>
                {c.last_error && <p className="mt-1 text-xs text-red-600">{c.last_error}</p>}
                <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{c.subject ? <b>{c.subject}: </b> : null}{c.message}</p>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <OptOuts />

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Send "{name}"?</DialogTitle>
            <DialogDescription>
              {channel === "auto"
                ? `${(byChannel.sms ?? 0).toLocaleString()} by SMS and ${(byChannel.email ?? 0).toLocaleString()} by email - one message each`
                : `${(selectedCount || 0).toLocaleString()} ${channel === "sms" ? "SMS" : "emails"}`}
              {hasSms && prev.data?.total_pages ? ` (${Number(prev.data.total_pages).toLocaleString()} SMS parts)` : ""}. It goes out in batches over {prev.data?.eta ?? "a while"} and can be paused or cancelled below.
            </DialogDescription>
          </DialogHeader>
          <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-sm">{subject && <b>{subject}{"\n"}</b>}{sample(message)}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>Back</Button>
            <Button disabled={create.isPending} onClick={() => create.mutate()}>
              {create.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Send now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** People who asked not to get bulk messages. Campaigns leave them out; one-off messages still reach them. */
function OptOuts() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [channel, setChannel] = useState<Channel>("sms");
  const [who, setWho] = useState("");
  const list = useQuery({ queryKey: ["optouts"], queryFn: () => api.notifications.optouts() });
  const add = useMutation({
    mutationFn: () => api.notifications.addOptout({ channel, recipient: who, reason: "asked to stop" }),
    onSuccess: () => { setWho(""); void qc.invalidateQueries({ queryKey: ["optouts"] }); toast({ title: "Added to the opt-out list" }); },
    onError: (e: any) => toast({ title: "Not added", description: e?.message, variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: number) => api.notifications.removeOptout(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["optouts"] }),
  });
  const rows: any[] = list.data?.optouts ?? [];
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base"><Ban className="h-4 w-4" /> Opted out of bulk messages ({rows.length})</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex gap-2">
          <Select value={channel} onValueChange={(v) => setChannel(v as Channel)}>
            <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="sms">SMS</SelectItem><SelectItem value="email">Email</SelectItem></SelectContent>
          </Select>
          <Input className="h-8 text-sm" value={who} onChange={(e) => setWho(e.target.value)} placeholder={channel === "sms" ? "Phone number of someone who asked to stop" : "Email of someone who asked to stop"} />
          <Button size="sm" variant="outline" disabled={!who.trim() || add.isPending} onClick={() => add.mutate()}>Add</Button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {rows.map((o) => (
            <Badge key={o.id} variant="outline" className="gap-1 font-normal">
              <span className="min-w-0 [overflow-wrap:anywhere]">{o.channel === "sms" ? "SMS" : "Email"} · {o.recipient}{o.patient ? ` (${o.patient})` : ""}</span>
              <button type="button" onClick={() => del.mutate(o.id)} aria-label="Remove"><X className="h-3 w-3" /></button>
            </Badge>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

/** Whether SMS and email are set up on this server (item 4.5), shown at the top of Digital Engagement. */
export function MessagingSetupStrip({ setup }: { setup: any }) {
  if (!setup) return null;
  const item = (ok: boolean, label: string, detail: string) => (
    <div className={cn("flex items-center gap-2 rounded-md border px-3 py-2 text-sm",
      ok ? "border-green-500/30 bg-green-500/5" : "border-amber-500/40 bg-amber-500/10")}>
      <span className={cn("h-2 w-2 rounded-full", ok ? "bg-green-500" : "bg-amber-500")} />
      <span className="font-medium">{label}</span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </div>
  );
  const credit = setup.sms_credit; // working / running low / problem - never the balance itself (user, 6 Dec)
  // Termii sends nothing from a sender ID that is not active on the key's account (Dec 2026: Royinfo was "pending",
  // every SMS failed, and this line still said "working").
  const sender = setup.sms?.sender;
  const smsOk = !!setup.sms?.configured && credit?.ok !== false && !credit?.low && sender?.ok !== false;
  return (
    <div className="grid gap-2 md:grid-cols-2">
      {item(smsOk, "SMS",
        !setup.sms?.configured ? "not set up (Termii key missing)"
          : sender?.ok === false ? `not working - ${sender.problem}`
          : credit?.ok === false ? credit.problem
          : credit?.low ? "working - SMS credit is running low, ask IT to top up"
          : "working")}
      {item(!!setup.email?.configured, "Email",
        setup.email?.configured ? `from ${setup.email.from}` : "not set up (EMAIL_FROM / EMAIL_PASS missing)")}
    </div>
  );
}

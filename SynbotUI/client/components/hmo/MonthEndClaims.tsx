/**
 * Month-end claims (client meeting, 22 Dec 2026): "at the end of the month they submit to an HMO: we have seen 200 of
 * your patients, these are the patients, these are their bills". Each HMO's month at a glance; open one for its
 * schedule (a line per visit), print it on the letterhead, download it for Excel, print the claims forms, and mark it
 * sent. Sent claims carry on under Billing & Cashier > HMO Claims > Claims sent (approved, paid). Each company sends
 * its own: Royan, Scancare, Urology.
 */
import { useIdentity } from "@/lib/identity";
import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Download, FileText, Loader2, Printer, RefreshCw, Send, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Segmented } from "@/components/shared/Segmented";
import { naira } from "@/components/billing/billing-shared";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { downloadCsv } from "@/lib/books-api";
import { cn } from "@/lib/utils";

// The companies come from the companies list (Settings › Hospital identity); a hospital with one company sees one.
type Company = string;
function useCompanyChoices() {
  const { companies, main, loaded } = useIdentity();
  return { COMPANIES: companies.map((c) => ({ value: c.code, label: c.short_name })), main: main.code, loaded };
}
const SENDERS = ["hmo", "admin", "finance", "management"];
const FORMS_AT_ONCE = 150;

/** The month to work on: last month during the first ten days (claims go out then), else this month. */
export function defaultClaimsMonth(now = new Date()): string {
  const d = new Date(now.toLocaleString("en-US", { timeZone: "Africa/Lagos" }));
  if (d.getDate() <= 10) d.setMonth(d.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
export const monthLabel = (m: string) => new Date(`${m}-01T12:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const shortDay = (t?: string) => (t ? new Date(t).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short" }) : "");

export function SentBadge({ line }: { line: any }) {
  const paid = line.claim_status === "paid", approved = line.claim_status === "approved";
  return (
    <span className="flex flex-col items-start gap-0.5">
      {line.state === "to_send" ? <span className="whitespace-nowrap text-xs text-muted-foreground">Not sent</span>
        : <span className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
            paid || approved ? "bg-green-100 text-green-800 dark:bg-green-950/40 dark:text-green-300"
              : line.state === "partly" ? "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                : "bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300")}>
            {paid ? "Paid" : approved ? "Approved" : line.state === "partly" ? "Part sent" : "Sent"}</span>}
      {line.changed && <span className="whitespace-nowrap text-xs text-amber-700 dark:text-amber-400">bill changed since</span>}
    </span>
  );
}

export function MonthEndClaims() {
  const { roles } = useAuth();
  const canSend = roles.some((r) => SENDERS.includes(r));
  const [month, setMonth] = useState(defaultClaimsMonth());
  const { COMPANIES, main, loaded } = useCompanyChoices();
  const [picked, setCompany] = useState<Company>("");
  const company = picked || main;
  const [hmoId, setHmoId] = useState<number | null>(null);
  const sum = useQuery({
    queryKey: ["hmo-month", month, company],
    queryFn: () => api.hospital.billing.hmoMonth(month, company),
    enabled: loaded && /^\d{4}-\d{2}$/.test(month),
  });
  const s = sum.data;
  const t = s?.totals ?? {};
  const open = (id: number, m = month) => { setMonth(m); setHmoId(id); };

  if (hmoId !== null) return <HmoSchedule hmoId={hmoId} month={month} company={company} canSend={canSend} onBack={() => setHmoId(null)} />;

  const tiles = [
    { label: "HMOs", value: s ? String(s.hmos.length) : "…", sub: "with patients this month" },
    { label: "Patients attended", value: s ? String(t.patients ?? 0) : "…", sub: s ? `${t.visits ?? 0} visits` : "" },
    { label: "The HMOs owe", value: s ? naira(t.hmo_share) : "…", sub: s ? `${t.unsigned ?? 0} visits not signed for yet` : "" },
    { label: "Sent so far", value: s ? naira(t.sent_amount) : "…", sub: s ? `${naira(t.to_send)} still to send` : "" },
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-xs text-muted-foreground">Month
          <Input type="month" className="h-9 w-44" value={month} max={defaultClaimsMonth(new Date(Date.now() + 40 * 86_400_000))}
            onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        {COMPANIES.length > 1 && <div className="space-y-1 text-xs text-muted-foreground">Company
          <Segmented label="Company" size="sm" value={company} onChange={setCompany} options={COMPANIES} /></div>}
        <Button variant="outline" size="sm" className="ml-auto gap-1.5" onClick={() => void sum.refetch()}>
          <RefreshCw className={cn("h-4 w-4", sum.isFetching && "animate-spin")} /> Refresh</Button>
      </div>
      <p className="text-sm text-foreground/75">
        Every HMO bill of {monthLabel(month)}, by HMO: open one for the list to send, with each patient, card number, diagnosis,
        services and amount. A visit counts in the month the patient came.
      </p>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.label} className="rounded-lg border bg-card p-3">
            <p className="text-sm font-semibold">{x.label}</p>
            <p className="mt-1 text-2xl font-bold tabular-nums">{x.value}</p>
            <p className="text-xs text-foreground/70">{x.sub}</p>
          </div>
        ))}
      </div>

      <Card data-tour-id="hmo-month-hmos"><CardContent className="overflow-x-auto p-0">
        {(sum.isLoading || !s) && !sum.error ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          : sum.error ? <p className="p-8 text-center text-sm text-red-600">{(sum.error as any)?.message ?? "The month could not be loaded."}</p> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>HMO</TableHead><TableHead className="text-right">Patients</TableHead><TableHead className="text-right">Visits</TableHead>
              <TableHead className="text-right">The HMO owes</TableHead><TableHead className="text-right">Not signed</TableHead>
              <TableHead className="text-right">Sent</TableHead><TableHead className="text-right">Still to send</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {s.hmos.length === 0 && <TableRow><TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                No HMO bills in {monthLabel(month)} for {COMPANIES.find((c) => c.value === company)?.label}.</TableCell></TableRow>}
              {s.hmos.map((h: any) => (
                <TableRow key={h.hmo_id} className="cursor-pointer hover:bg-muted/50" onClick={() => open(h.hmo_id)}>
                  <TableCell className="font-semibold">{h.hmo_name}</TableCell>
                  <TableCell className="text-right tabular-nums">{h.patients}</TableCell>
                  <TableCell className="text-right tabular-nums">{h.visits}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{naira(h.hmo_share)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", h.unsigned > 0 && "text-amber-700 dark:text-amber-400")}>{h.unsigned}</TableCell>
                  <TableCell className="text-right tabular-nums">{h.sent_bills ? naira(h.sent_amount) : "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{h.to_send > 0 ? naira(h.to_send) : <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400"><Check className="h-3.5 w-3.5" /> All sent</span>}</TableCell>
                  <TableCell><Button size="sm" variant="outline" className="h-8 gap-1"><FileText className="h-3.5 w-3.5" /> Open</Button></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>

      {(s?.earlier?.length ?? 0) > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-50/60 p-3 text-sm dark:bg-amber-950/20">
          <p className="font-semibold">Not sent from earlier months</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {s.earlier.map((e: any) => (
              <button key={`${e.hmo_id}-${e.month}`} type="button" onClick={() => open(e.hmo_id, e.month)}
                className="rounded-md border bg-card px-2.5 py-1 text-left text-xs hover:border-primary">
                <span className="font-semibold">{e.hmo_name}</span> · {monthLabel(e.month)} · {e.visits} visit{e.visits === 1 ? "" : "s"} · {naira(e.amount)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function HmoSchedule({ hmoId, month, company, canSend, onBack }: { hmoId: number; month: string; company: Company; canSend: boolean; onBack: () => void }) {
  const qc = useQueryClient();
  const { COMPANIES } = useCompanyChoices();
  const { toast } = useToast();
  const [sending, setSending] = useState(false);
  const [takingBack, setTakingBack] = useState(false);
  const [unsignedToo, setUnsignedToo] = useState(false);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const { data, isLoading, error } = useQuery({
    queryKey: ["hmo-month-lines", hmoId, month, company],
    queryFn: () => api.hospital.billing.hmoMonthLines(hmoId, month, company),
  });
  const lines: any[] = data?.lines ?? [];
  const t = data?.totals ?? {};
  const name = data?.hmo?.name ?? "";
  const toSend = lines.filter((l) => l.state !== "sent");
  const signedToSend = toSend.filter((l) => l.signed);
  const willSend = unsignedToo ? toSend : signedToSend;
  const anySent = lines.some((l) => l.state !== "to_send");
  const visits = lines.filter((l) => l.encounter_id).map((l) => l.encounter_id as number);
  const parts = Array.from({ length: Math.ceil(visits.length / FORMS_AT_ONCE) }, (_, i) => visits.slice(i * FORMS_AT_ONCE, (i + 1) * FORMS_AT_ONCE));
  const refresh = () => { qc.invalidateQueries({ queryKey: ["hmo-month"] }); qc.invalidateQueries({ queryKey: ["hmo-month-lines"] }); qc.invalidateQueries({ queryKey: ["hospital-hmo-claims"] }); };
  const send = useMutation({
    mutationFn: () => api.hospital.billing.hmoMonthSend(hmoId, { month, entity: company, include_unsigned: unsignedToo, note: note.trim() || undefined }),
    onSuccess: (r: any) => {
      setSending(false); setNote(""); refresh();
      toast({ title: r.sent ? `${r.sent} claim${r.sent === 1 ? "" : "s"} marked as sent to ${name}` : "Nothing new to send",
              description: r.sent ? `${naira(r.amount)}.${r.unsigned_left ? ` ${r.unsigned_left} not signed for are still to send.` : ""}` : undefined });
    },
    onError: (e: any) => toast({ title: "Not marked as sent", description: e?.message, variant: "destructive" }),
  });
  const takeBack = useMutation({
    mutationFn: () => api.hospital.billing.hmoMonthTakeBack(hmoId, { month, entity: company, reason: reason.trim() }),
    onSuccess: (r: any) => {
      setTakingBack(false); setReason(""); refresh();
      toast({ title: `${r.taken_back} claim${r.taken_back === 1 ? "" : "s"} taken back`, description: r.kept ? `${r.kept} the HMO has answered stay.` : undefined });
    },
    onError: (e: any) => toast({ title: "Not taken back", description: e?.message, variant: "destructive" }),
  });
  const csv = () => downloadCsv(`claims-${name.replace(/[^\w]+/g, "-").toLowerCase()}-${month}.csv`, lines.map((l) => ({
    ...l, date: shortDay(l.at), services: l.services.join("; "), signed: l.signed ? "Yes" : "No",
    sent: l.state === "sent" ? (l.claim_status ?? "sent") : l.state === "partly" ? "part sent" : "not sent",
  })), [
    { key: "n", label: "S/N" }, { key: "date", label: "Date" }, { key: "patient_name", label: "Patient" }, { key: "mrn", label: "Hospital no." },
    { key: "card", label: "Card no." }, { key: "diagnosis", label: "Diagnosis" }, { key: "services", label: "Services" }, { key: "bills", label: "Bill no." },
    { key: "auth_codes", label: "Authorisation code" }, { key: "hmo_share", label: "Amount claimed" }, { key: "patient_share", label: "Paid by the patient" },
    { key: "signed", label: "Signed by the patient" }, { key: "sent", label: "Sent" },
  ]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="gap-1.5" onClick={onBack}><ArrowLeft className="h-4 w-4" /> Every HMO</Button>
        <h2 className="text-lg font-bold">{name || "…"} · {monthLabel(month)}</h2>
        <span className="text-sm text-muted-foreground">{COMPANIES.find((c) => c.value === company)?.label}</span>
      </div>
      {data && <p className="text-sm">
        <span className="font-semibold">{t.patients}</span> patient{t.patients === 1 ? "" : "s"} on <span className="font-semibold">{t.visits}</span> visit{t.visits === 1 ? "" : "s"}.
        {" "}The HMO owes <span className="font-bold tabular-nums">{naira(t.hmo_share)}</span>.
        {t.unsigned > 0 && <span className="text-amber-700 dark:text-amber-400"> {t.unsigned} not signed for by the patient yet.</span>}
        {t.sent > 0 && <> Sent: {t.sent} of {t.visits}.</>}
      </p>}
      <div className="flex flex-wrap gap-2" data-tour-id="hmo-month-actions">
        <Button size="sm" variant="outline" className="gap-1.5" disabled={!lines.length}
          onClick={() => window.open(`#/hospital/hmo/month-print?hmo=${hmoId}&month=${month}&entity=${company}`, "_blank")}>
          <Printer className="h-4 w-4" /> Print the list</Button>
        <Button size="sm" variant="outline" className="gap-1.5" disabled={!lines.length} onClick={csv}><Download className="h-4 w-4" /> Download for Excel</Button>
        {parts.map((p, i) => (
          <Button key={i} size="sm" variant="outline" className="gap-1.5" onClick={() => window.open(`#/hospital/hmo/claims-print?visits=${p.join(",")}`, "_blank")}>
            <FileText className="h-4 w-4" /> Print the claims forms{parts.length > 1 ? ` ${i * FORMS_AT_ONCE + 1}-${i * FORMS_AT_ONCE + p.length}` : ` (${p.length})`}
          </Button>
        ))}
        {canSend && hmoId > 0 && <Button size="sm" className="gap-1.5" disabled={!toSend.length} onClick={() => { setUnsignedToo(false); setSending(true); }}>
          <Send className="h-4 w-4" /> Mark as sent</Button>}
        {canSend && hmoId > 0 && anySent && <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => setTakingBack(true)}>
          <Undo2 className="h-4 w-4" /> Take back</Button>}
      </div>
      {hmoId === 0 && <p className="text-sm text-amber-700 dark:text-amber-400">These bills do not say which HMO pays them. Put the HMO on each patient's cover, then send them with that HMO.</p>}

      <Card><CardContent className="overflow-x-auto p-0">
        {isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          : error ? <p className="p-8 text-center text-sm text-red-600">{(error as any)?.message ?? "The list could not be loaded."}</p> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead className="w-10">#</TableHead><TableHead>Date</TableHead><TableHead>Patient</TableHead><TableHead>Card no.</TableHead>
              <TableHead>Diagnosis</TableHead><TableHead>Services</TableHead><TableHead>Bill</TableHead><TableHead>Authorisation</TableHead>
              <TableHead className="text-right">Claimed</TableHead><TableHead>Signed</TableHead><TableHead>Sent</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {lines.length === 0 && <TableRow><TableCell colSpan={11} className="py-10 text-center text-muted-foreground">No bills for this HMO in {monthLabel(month)}.</TableCell></TableRow>}
              {lines.map((l) => (
                <TableRow key={l.n} className="align-top">
                  <TableCell className="tabular-nums text-muted-foreground">{l.n}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{shortDay(l.at)}</TableCell>
                  <TableCell><div className="font-semibold">{l.patient_name}</div><div className="font-mono text-xs text-muted-foreground"><Mrn v={l.mrn} /></div></TableCell>
                  <TableCell className="font-mono text-xs">{l.card || <span className="font-sans text-amber-700">none</span>}</TableCell>
                  <TableCell className="max-w-[14rem] text-sm">{l.diagnosis || <span className="text-muted-foreground">not written</span>}</TableCell>
                  <TableCell className="max-w-[18rem] text-xs" title={l.services.join("\n")}>
                    {l.services.slice(0, 3).join(", ")}{l.services.length > 3 && <span className="text-muted-foreground"> +{l.services.length - 3} more</span>}</TableCell>
                  <TableCell className="font-mono text-xs">{l.bills}</TableCell>
                  <TableCell className="font-mono text-xs">{l.auth_codes || "—"}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{naira(l.hmo_share)}</TableCell>
                  <TableCell>{l.signed ? <Check className="h-4 w-4 text-green-700" aria-label="Signed" /> : <span className="whitespace-nowrap text-xs text-amber-700 dark:text-amber-400">Not signed</span>}</TableCell>
                  <TableCell><SentBadge line={l} /></TableCell>
                </TableRow>
              ))}
              {lines.length > 0 && <TableRow className="bg-muted/40 font-semibold">
                <TableCell colSpan={8}>Total for {name}</TableCell><TableCell className="text-right tabular-nums">{naira(t.hmo_share)}</TableCell><TableCell colSpan={2} />
              </TableRow>}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>

      <Dialog open={sending} onOpenChange={setSending}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Mark {name}'s {monthLabel(month)} claims as sent</DialogTitle>
            <DialogDescription>
              Records a claim for each visit not sent yet: {willSend.length} visit{willSend.length === 1 ? "" : "s"},{" "}
              {naira(willSend.reduce((n, l) => n + l.hmo_share, 0))}. They then show under Billing &amp; Cashier &gt; HMO Claims &gt; Claims sent,
              where approved or paid is recorded.
            </DialogDescription>
          </DialogHeader>
          {toSend.length > signedToSend.length && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={unsignedToo} onChange={(e) => setUnsignedToo(e.target.checked)} />
              <span>Include the {toSend.length - signedToSend.length} visit{toSend.length - signedToSend.length === 1 ? "" : "s"} the patient has not signed for</span>
            </label>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="hmo-month-note">Note (if you like): how or when it was sent</Label>
            <Input id="hmo-month-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. emailed to the claims officer" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSending(false)}>Cancel</Button>
            <Button disabled={!willSend.length || send.isPending} onClick={() => send.mutate()} className="gap-1.5">
              {send.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Mark {willSend.length} as sent</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={takingBack} onOpenChange={setTakingBack}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Take back {monthLabel(month)}'s claims to {name}</DialogTitle>
            <DialogDescription>The claims marked as sent here that {name} has not answered yet are removed. Approved or paid ones stay.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="hmo-month-reason">Why (kept in the audit log)</Label>
            <Input id="hmo-month-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. marked as sent by mistake" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTakingBack(false)}>Cancel</Button>
            <Button variant="destructive" disabled={reason.trim().length < 3 || takeBack.isPending} onClick={() => takeBack.mutate()} className="gap-1.5">
              {takeBack.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Take back</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

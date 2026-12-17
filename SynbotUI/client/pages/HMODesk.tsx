import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useFind } from "@/components/shared/FindBox";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  BadgeCheck, CheckCircle2, Clock, FileSignature, FileText, FlaskConical, KeyRound, Loader2, Pill, ReceiptText,
  RefreshCw, ShieldCheck, Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SignaturePad } from "@/components/pharmacy/SignaturePad";
import { PANEL_WIDTH, SectionLabel } from "@/components/shared/panel-shared";
import { naira } from "@/components/billing/billing-shared";
import { api } from "@/lib/api-client";
import { Input } from "@/components/ui/input";
import { HmoVisitList } from "@/components/hmo/HmoVisitList";
import { EncounterStoryPanel } from "@/components/patient/EncounterStoryPanel";
import { HmoCover } from "@/components/hmo/HmoCover";
import { HmoServicesCheck } from "@/components/hmo/HmoServicesCheck";
import { encounterStatusLabel } from "@/lib/encounter-status";
import { motionTransitions } from "@/lib/motion";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

/**
 * HMO Desk (finance meeting, Oct 2026): the HMO officer's own queue - only the HMO patients, as they move through
 * the visit. For each: the HMO and card number, where they are, what was ordered, what the pharmacy has dispensed
 * (it shows here as the pharmacist signs it off), the bills and the HMO's share, and the Royan claims form - which
 * the patient signs on the signature pad and the officer checks before it goes to the HMO.
 */

type Drug = { id: number; drug: string; dosage?: string; duration?: string; quantity?: number; dispensed: boolean; dispensed_at?: string; dispensed_by?: string; cost: number; approval_status?: string };
type Row = {
  encounter_id: number; queue_number?: string; status: string; arrived_at?: string; discharged_at?: string; doctor?: string;
  chief_complaint?: string; patient_id: number; mrn: string; patient_name: string; hmo_name?: string; membership_id?: string;
  date_of_birth?: string; hmo_id?: number; note?: { label: string; text: string }[]; note_by?: string; note_at?: string; scans?: { test: string; status: string }[];
  diagnoses: { code?: string; description?: string }[]; labs: { test: string; status: string }[]; drugs: Drug[];
  drugs_dispensed: number; bills: any[]; billed: number; hmo_share: number; patient_owes: number; claim_bill_id?: number;
  claim_status?: string; approvals_pending: number; signed: boolean; signed_at?: string; signed_by?: string;
  verified_at?: string; verified_by?: string; verify_note?: string;
};

const LAB_DONE = new Set(["resulted", "verified", "completed"]);
const when = (t?: string) => (t ? new Date(t).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** `embedded`: shown as the first tab of HMO Desk & Coverage (/hospital/hmo), without its own page title. */
export default function HMODesk({ embedded = false }: { embedded?: boolean }) {
  const navigate = useNavigate();
  const [days, setDays] = useState(0);   // discharged today; the list starts clean each morning
  const [openId, setOpenId] = useState<number | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["hmo-desk", days],
    queryFn: () => api.hospital.coverage.hmoDesk(days),
    refetchInterval: 20_000,
  });
  const rows: Row[] = data?.patients ?? [];
  const s = data?.summary ?? {};
  const find = useFind("Find a patient: name, MRN, card, HMO or membership number");
  // by HMO, by the day they came, by date of birth (client, 17 Dec 2026)
  const none = { hmo: "", from: "", to: "", dob: "" };
  const [f, setF] = useState(none);
  const day = (t?: string) => (t ? new Date(t).toLocaleDateString("en-CA") : "");
  const kept = find.only(rows).filter((r) => (!f.hmo || r.hmo_name === f.hmo) && (!f.from || day(r.arrived_at) >= f.from) && (!f.to || day(r.arrived_at) <= f.to)
    && (!f.dob || String(r.date_of_birth ?? "").slice(0, 10) === f.dob));
  const hmos = Object.entries(rows.reduce<Record<string, number>>((n, r) => { const k = r.hmo_name ?? ""; if (k) n[k] = (n[k] ?? 0) + 1; return n; }, {})).sort(([a], [b]) => a.localeCompare(b));
  const pickFrom = (v: string) => {        // an earlier day than the list holds: fetch back to it
    setF((x) => ({ ...x, from: v }));
    if (v) setDays((d) => Math.min(92, Math.max(d, Math.ceil((Date.now() - new Date(`${v}T00:00`).getTime()) / 86_400_000))));
  };
  const filtered = Object.values(f).some(Boolean);
  // signed = they have had everything and agree: only the officer's confirmation is left (client, 17 Dec 2026)
  const waiting = (r: Row) => r.bills.length > 0 && r.signed && !r.verified_at;
  const toConfirm = kept.filter(waiting);
  const active = kept.filter((r) => r.status !== "discharged" && !waiting(r));
  const done = kept.filter((r) => r.status === "discharged" && !waiting(r));
  const open = rows.find((r) => r.encounter_id === openId) ?? null;

  const { toast } = useToast();
  const qc = useQueryClient();
  // what would make an officer look before confirming
  const look = (r: Row) => [r.patient_owes > 0 && `patient still owes ${naira(r.patient_owes)}`, r.approvals_pending > 0 && "an approval is pending",
    r.drugs.some((d: any) => !d.dispensed && !["cancelled", "returned"].includes(d.status)) && "a drug is not given yet"].filter(Boolean).join(", ");
  const clear = toConfirm.filter((r) => !look(r));
  const confirmMut = useMutation({
    mutationFn: async (list: Row[]) => {
      let ok = 0; const bad: string[] = [];
      for (const r of list) { try { await api.hospital.coverage.hmoDeskVerify(r.encounter_id, true); ok += 1; } catch (e: any) { bad.push(`${r.patient_name}: ${e?.message ?? "not saved"}`); } }
      return { ok, bad };
    },
    onSuccess: ({ ok, bad }) => {
      if (ok) toast({ title: `${ok} claim${ok === 1 ? "" : "s"} confirmed` });
      if (bad.length) toast({ title: `${bad.length} not confirmed`, description: bad.join("; "), variant: "destructive" });
      void qc.invalidateQueries({ queryKey: ["hmo-desk"] });
      void qc.invalidateQueries({ queryKey: ["hospital-billing-stats"] });
    },
  });

  const kpis = [
    { label: "HMO patients on the queue", value: s.on_queue ?? 0, icon: <Users className="h-4 w-4" /> },
    { label: "Waiting on pharmacy", value: s.awaiting_pharmacy ?? 0, icon: <Pill className="h-4 w-4" /> },
    { label: "Claims form to sign", value: s.to_sign ?? 0, icon: <FileSignature className="h-4 w-4" /> },
    { label: "Claims to confirm", value: s.to_verify ?? 0, icon: <BadgeCheck className="h-4 w-4" /> },
    { label: "Services to check", value: s.services_to_check ?? 0, icon: <ShieldCheck className="h-4 w-4" /> },
    { label: "Approvals pending", value: s.approvals_pending ?? 0, icon: <KeyRound className="h-4 w-4" /> },
    { label: "HMO share (on this list)", value: naira(s.hmo_share ?? 0), icon: <ShieldCheck className="h-4 w-4" /> },
  ];

  const table = (list: Row[], empty: string) => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Queue</TableHead><TableHead>Came in</TableHead><TableHead>Patient</TableHead><TableHead>HMO · card</TableHead><TableHead>Where</TableHead>
          <TableHead>Services</TableHead><TableHead className="text-right">HMO share</TableHead><TableHead className="text-right">Patient owes</TableHead>
          <TableHead>Claims form</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.length === 0 ? (
          <TableRow><TableCell colSpan={9} className="py-8 text-center text-foreground/70">{empty}</TableCell></TableRow>
        ) : list.map((r) => {
          const labsDone = r.labs.filter((l) => LAB_DONE.has(l.status)).length;
          return (
            <TableRow key={r.encounter_id} className="cursor-pointer hover:bg-muted/60" onClick={() => setOpenId(r.encounter_id)}>
              <TableCell className="font-mono text-sm font-semibold">{r.queue_number ?? "—"}</TableCell>
              <TableCell className="whitespace-nowrap text-sm">{r.arrived_at ? <>{new Date(r.arrived_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}<div className="text-xs text-foreground/70">{new Date(r.arrived_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</div></> : "—"}</TableCell>
              <TableCell><div className="font-semibold">{r.patient_name}</div><div className="font-mono text-xs text-foreground/70"><Mrn v={r.mrn} /></div>
                {r.date_of_birth && <div className="text-xs text-foreground/70">born {new Date(r.date_of_birth).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</div>}</TableCell>
              <TableCell><div className="font-medium">{r.hmo_name ?? "—"}</div><div className="font-mono text-xs text-foreground/70">{r.membership_id ?? "no card no."}</div></TableCell>
              <TableCell><Badge variant="outline" className="whitespace-nowrap text-xs">{encounterStatusLabel(r.status)}</Badge>
                {r.approvals_pending > 0 && <div className="mt-1 text-xs font-semibold text-orange-700">{r.approvals_pending} approval{r.approvals_pending > 1 ? "s" : ""} pending</div>}</TableCell>
              <TableCell className="text-xs">
                {r.labs.length > 0 && <div>Lab {labsDone}/{r.labs.length} back</div>}
                {r.drugs.length > 0 && <div className={r.drugs_dispensed < r.drugs.length ? "font-semibold text-amber-700" : "text-green-700"}>Drugs {r.drugs_dispensed}/{r.drugs.length} dispensed</div>}
                {!r.labs.length && !r.drugs.length && <span className="text-foreground/70">Consultation</span>}
              </TableCell>
              <TableCell className="text-right font-semibold">{naira(r.hmo_share)}</TableCell>
              <TableCell className={cn("text-right", r.patient_owes > 0 ? "font-semibold text-red-700" : "text-foreground/70")}>{naira(r.patient_owes)}</TableCell>
              <TableCell className="text-xs">
                {!r.bills.length ? <span className="text-foreground/70">No bill yet</span> : (
                  <div className="space-y-0.5">
                    <div className={r.signed ? "font-medium text-green-700" : "text-amber-700"}>{r.signed ? "✓ Complete" : "Patient to sign"}</div>
                    <div className={r.verified_at ? "text-green-700" : "text-foreground/70"}>{r.verified_at ? "✓ Confirmed" : r.signed ? "To confirm" : ""}</div>
                  </div>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );

  return (
    <motion.div className="space-y-5" {...motionTransitions.fadeInUp}>
      <ClaimsHistorySheet open={historyOpen} onOpenChange={setHistoryOpen} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        {embedded ? (
          <p className="text-sm text-foreground/75">The HMO patients on today's queue: services, drugs dispensed, bills and the Royan claims form. Eligibility and the patient's package are confirmed on the HMO's own platform.</p>
        ) : (
          <div>
            <h1 className="text-2xl font-bold tracking-tight">HMO Desk</h1>
            <p className="text-sm text-foreground/75">The HMO patients on today's queue: services, drugs dispensed, bills and the Royan claims form.</p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => navigate("/hospital/billing?payer=hmo&status=all")}><ReceiptText className="h-4 w-4" /> HMO bills</Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setHistoryOpen(true)}><FileText className="h-4 w-4" /> Claims history</Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => void refetch()}>
            <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {kpis.map((k) => (
          <Card key={k.label}><CardContent className="p-3">
            <div className="flex items-center justify-between text-xs font-medium text-foreground/75">{k.label}<span className="text-primary">{k.icon}</span></div>
            <div className="mt-1 text-xl font-bold">{k.value}</div>
          </CardContent></Card>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-2" data-tour-id="hmo-desk-search">
        {find.box}
        <label className="text-xs font-medium text-foreground/75">HMO
          <select className="mt-1 block h-9 w-52 rounded-md border bg-background px-2 text-sm text-foreground" value={f.hmo} onChange={(e) => setF({ ...f, hmo: e.target.value })}>
            <option value="">Every HMO ({rows.length})</option>{hmos.map(([h, n]) => <option key={h} value={h}>{h} ({n})</option>)}</select></label>
        <label className="text-xs font-medium text-foreground/75">Came from<Input type="date" className="mt-1 h-9 w-[150px]" value={f.from} max={f.to || undefined} onChange={(e) => pickFrom(e.target.value)} /></label>
        <label className="text-xs font-medium text-foreground/75">to<Input type="date" className="mt-1 h-9 w-[150px]" value={f.to} min={f.from || undefined} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="text-xs font-medium text-foreground/75">Date of birth<Input type="date" className="mt-1 h-9 w-[150px]" value={f.dob} onChange={(e) => setF({ ...f, dob: e.target.value })} /></label>
        {filtered && <Button size="sm" variant="ghost" className="h-9" onClick={() => setF(none)}>Clear</Button>}
      </div>
      <Card className={toConfirm.length ? "border-green-600/40" : undefined} data-tour-id="hmo-to-confirm"><CardContent className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
          <div><p className="text-sm font-semibold">Signed, to confirm ({toConfirm.length})</p>
            <p className="text-xs text-foreground/70">The patient has signed the claims form. Check it and confirm. They stay here until you do, also after they go home.</p></div>
          {clear.length > 1 && <Button size="sm" disabled={confirmMut.isPending} onClick={() => { if (window.confirm(`Confirm ${clear.length} signed claims with nothing outstanding?`)) confirmMut.mutate(clear); }}>
            {confirmMut.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <BadgeCheck className="mr-1.5 h-4 w-4" />}Confirm all {clear.length}</Button>}
        </div>
        {toConfirm.length === 0 ? <p className="py-6 text-center text-sm text-foreground/70">{isLoading ? "Loading…" : find.term || filtered ? "No signed claim matches." : "Nothing waiting. A claim comes here as soon as the patient signs."}</p> : (
          <Table>
            <TableHeader><TableRow><TableHead>Patient</TableHead><TableHead>HMO · card</TableHead><TableHead>Signed</TableHead><TableHead className="text-right">HMO share</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {toConfirm.map((r) => (
                <TableRow key={r.encounter_id} className="cursor-pointer hover:bg-muted/60" onClick={() => setOpenId(r.encounter_id)}>
                  <TableCell><div className="font-semibold">{r.patient_name}</div><div className="font-mono text-xs text-foreground/70"><Mrn v={r.mrn} />{r.queue_number ? ` · ${r.queue_number}` : ""}</div>
                    {look(r) && <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">Check first: {look(r)}</div>}</TableCell>
                  <TableCell><div className="font-medium">{r.hmo_name ?? "—"}</div><div className="font-mono text-xs text-foreground/70">{r.membership_id ?? "no card no."}</div></TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{when(r.signed_at) || "At the pharmacy"}</TableCell>
                  <TableCell className="text-right font-semibold">{naira(r.hmo_share)}</TableCell>
                  <TableCell className="w-[1%] whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                    <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => window.open(`#/hospital/encounter/${r.encounter_id}/claims-form`, "_blank")}>Claims form</Button>
                    <Button size="sm" variant={look(r) ? "outline" : "default"} className="h-8 text-xs" disabled={confirmMut.isPending} onClick={() => confirmMut.mutate([r])}>Confirm</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent></Card>

      <Card><CardContent className="p-0">
        <div className="border-b px-4 py-2.5 text-sm font-semibold">On the queue now ({active.length})</div>
        {isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          : table(active, find.term || filtered ? "Nobody on the queue matches." : "No HMO patients on the queue right now.")}
      </CardContent></Card>

      <Card><CardContent className="p-0">
        <div className="flex items-center justify-between border-b px-4 py-2.5">
          <span className="text-sm font-semibold">Discharged {days === 0 ? "today" : `- last ${days} days`} ({done.length})</span>
          <select className="h-8 rounded-md border bg-background px-2 text-xs" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={0}>Today</option><option value={3}>Last 3 days</option><option value={7}>Last 7 days</option><option value={14}>Last 14 days</option><option value={31}>Last month</option><option value={92}>Last 3 months</option>{![0, 3, 7, 14, 31, 92].includes(days) && <option value={days}>Last {days} days</option>}
          </select>
        </div>
        {!isLoading && table(done, "No HMO patients discharged in this period.")}
      </CardContent></Card>

      <Sheet open={!!open} onOpenChange={(o) => !o && setOpenId(null)}>
        <SheetContent className={cn(PANEL_WIDTH.wide, "overflow-y-auto")}>
          {open && <HmoVisitPanel row={open} />}
        </SheetContent>
      </Sheet>
    </motion.div>
  );
}

function HmoVisitPanel({ row: r }: { row: Row }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [sig, setSig] = useState<File | null>(null);
  // signed at the pharmacy while this is open: it shows as signed here too, with no second signature (client, 17 Dec 2026)
  const [again, setSigning] = useState(false);
  const signing = !r.signed || again;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["hmo-desk"] });
  const fail = (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" });
  const signMut = useMutation({
    mutationFn: () => api.hospital.coverage.hmoDeskSignature(r.encounter_id, sig!),
    onSuccess: () => { toast({ title: "Signature saved on the claims form" }); setSig(null); setSigning(false); refresh(); },
    onError: fail,
  });
  const verifyMut = useMutation({
    mutationFn: (v: boolean) => api.hospital.coverage.hmoDeskVerify(r.encounter_id, v),
    onSuccess: (_d, v) => { toast({ title: v ? "Claim confirmed" : "Confirmation withdrawn" }); refresh(); },
    onError: fail,
  });
  const [story, setStory] = useState(false);
  const claimsForm = () => r.claim_bill_id && window.open(`#/hospital/billing/${r.claim_bill_id}/invoice?claims=1`, "_blank");

  if (story) return <EncounterStoryPanel encounterId={r.encounter_id} patientName={r.patient_name} patientMrn={r.mrn} claimsForm onClose={() => setStory(false)} />;
  return (
    <div className="space-y-5 text-sm">
      <SheetHeader>
        <SheetTitle className="text-lg">{r.patient_name} <span className="font-mono text-sm font-normal text-foreground/70"><Mrn v={r.mrn} /></span></SheetTitle>
        <p className="text-sm">
          <span className="font-semibold">{r.hmo_name ?? "HMO"}</span> · card <span className="font-mono">{r.membership_id ?? "—"}</span> · {r.queue_number ?? ""} · {encounterStatusLabel(r.status)}
          {r.doctor ? ` · Dr ${r.doctor.replace(/^Dr\.?\s*/i, "")}` : ""}
        </p>
      </SheetHeader>

      <div className="flex flex-wrap gap-2">
        <Button className="gap-1.5" disabled={!r.claim_bill_id} onClick={claimsForm}><FileText className="h-4 w-4" /> Open Royan claims form</Button>
        <Button variant="outline" className="gap-1.5" onClick={() => setStory(true)}>See the whole visit</Button>
        <Button variant="outline" className="gap-1.5" onClick={() => navigate(`/hospital/patients/${r.mrn}`)}>Patient record</Button>
        {r.approvals_pending > 0 && <Badge variant="outline" className="gap-1.5 border-orange-400 px-2.5 py-1 text-orange-800"><KeyRound className="h-4 w-4" /> {r.approvals_pending} approval(s) to decide - below</Badge>}
      </div>
      {!r.claim_bill_id && <p className="text-xs text-foreground/75">The claims form opens once the visit has a bill.</p>}

      <section>
        <SectionLabel icon={<FlaskConical className="h-3.5 w-3.5" />} label="What the doctor found and ordered" />
        <p><span className="font-medium">Complaint:</span> {r.chief_complaint || "—"}</p>
        <p><span className="font-medium">Diagnosis:</span> {r.diagnoses.length ? r.diagnoses.map((d) => `${d.description ?? ""}${d.code ? ` (${d.code})` : ""}`).join("; ") : <span className="text-foreground/70">{r.note?.length ? "not written as a diagnosis; see the note below" : "the doctor has not written a note on this visit yet"}</span>}</p>
        {(r.note ?? []).filter((n) => n.label !== "Complaint").map((n) => <p key={n.label}><span className="font-medium">{n.label}:</span> {n.text}</p>)}
        {!!r.note?.length && r.note_by && <p className="text-xs text-foreground/70">Note by {r.note_by}{r.note_at ? `, ${when(r.note_at)}` : ""}</p>}
        {(r.scans ?? []).length > 0 && <p><span className="font-medium">Scans:</span> {r.scans!.map((l) => `${l.test} - ${l.status === "reported" ? "report out" : String(l.status ?? "").replace(/_/g, " ")}`).join("; ")}</p>}
        {r.labs.length > 0 && <p><span className="font-medium">Lab:</span> {r.labs.map((l) => `${l.test} - ${LAB_DONE.has(l.status) ? "result out" : l.status.replace(/_/g, " ")}`).join("; ")}</p>}
      </section>

      <section>
        <SectionLabel icon={<Pill className="h-3.5 w-3.5" />} label="Drugs (pharmacy sign-off)" />
        {r.drugs.length === 0 ? <p className="text-foreground/70">No drugs prescribed.</p> : (
          <table className="w-full">
            <thead><tr className="text-left text-xs text-foreground/70"><th className="py-1">Drug</th><th>Dosage</th><th>Qty</th><th>Pharmacy</th><th className="text-right">Cost</th></tr></thead>
            <tbody>
              {r.drugs.map((d) => (
                <tr key={d.id} className="border-t">
                  <td className="py-1.5 font-medium">{d.drug}</td><td>{[d.dosage, d.duration].filter(Boolean).join(" · ")}</td><td>{d.quantity ?? ""}</td>
                  <td>{d.dispensed
                    ? <span className="inline-flex items-center gap-1 text-green-700"><CheckCircle2 className="h-3.5 w-3.5" /> Dispensed {when(d.dispensed_at)}</span>
                    : <span className="inline-flex items-center gap-1 text-amber-700"><Clock className="h-3.5 w-3.5" /> {d.approval_status === "pending" ? "Awaiting approval" : "Waiting at pharmacy"}</span>}</td>
                  <td className="text-right">{d.cost ? naira(d.cost) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <HmoServicesCheck encounterId={r.encounter_id} title="Services - what the HMO covers (check before the claims form)" />
      <HmoCover patientId={r.patient_id} encounterId={r.encounter_id} />

      <section>
        <SectionLabel icon={<ReceiptText className="h-3.5 w-3.5" />} label="Bills" />
        {r.bills.length === 0 ? <p className="text-foreground/70">No bill yet.</p> : (
          <table className="w-full">
            <thead><tr className="text-left text-xs text-foreground/70"><th className="py-1">Bill</th><th className="text-right">Billed</th><th className="text-right">HMO share</th><th className="text-right">Patient owes</th><th>Claim</th><th /></tr></thead>
            <tbody>
              {r.bills.map((b) => (
                <tr key={b.id} className="border-t">
                  <td className="py-1.5 font-mono text-xs">{b.bill_number}</td>
                  <td className="text-right">{naira(b.subtotal - b.discount)}</td>
                  <td className="text-right font-semibold">{naira(b.hmo_covered)}</td>
                  <td className="text-right">{naira(Math.max(b.patient_balance - b.paid, 0))}</td>
                  <td className="text-xs capitalize">{b.claim_status ?? "—"}</td>
                  <td className="text-right"><Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice`, "_blank")}>Invoice</Button></td>
                </tr>
              ))}
              <tr className="border-t font-semibold"><td className="py-1.5">Total</td><td className="text-right">{naira(r.billed)}</td><td className="text-right">{naira(r.hmo_share)}</td><td className="text-right">{naira(r.patient_owes)}</td><td /><td /></tr>
            </tbody>
          </table>
        )}
      </section>

      <section className="space-y-2">
        <SectionLabel icon={<FileSignature className="h-3.5 w-3.5" />} label="Patient's signature on the claims form" />
        {r.signed && !signing ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-green-700"><CheckCircle2 className="mr-1 inline h-4 w-4" />Signed{r.signed_at ? ` ${when(r.signed_at)}` : " at the pharmacy"}</span>
            <Button size="sm" variant="outline" onClick={() => setSigning(true)}>Sign again</Button>
          </div>
        ) : (
          <>
            <p className="text-xs text-foreground/75">The patient signs on the signature pad (or this screen with a finger or stylus); it goes straight onto the claims form.</p>
            <SignaturePad onChange={setSig} />
            <div className="flex gap-2">
              <Button size="sm" disabled={!sig || signMut.isPending} onClick={() => signMut.mutate()}>
                {signMut.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save signature
              </Button>
              {r.signed && <Button size="sm" variant="ghost" onClick={() => setSigning(false)}>Cancel</Button>}
            </div>
          </>
        )}
      </section>

      <section className="space-y-2">
        <SectionLabel icon={<BadgeCheck className="h-3.5 w-3.5" />} label="HMO officer's check" />
        {r.verified_at ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-green-700"><CheckCircle2 className="mr-1 inline h-4 w-4" />Confirmed {when(r.verified_at)}{r.verified_by ? ` by ${r.verified_by}` : ""}</span>
            <Button size="sm" variant="ghost" onClick={() => verifyMut.mutate(false)}>Undo</Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" className="gap-1.5" disabled={!r.claim_bill_id || verifyMut.isPending} onClick={() => verifyMut.mutate(true)}>
            <BadgeCheck className="h-4 w-4" /> I have checked this claim
          </Button>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          The claims form is complete once the patient has signed. Your check is kept on record with your name and the time; it does not print on the form.
        </p>
      </section>
    </div>
  );
}


/** Past visits and their claims forms, found by patient, date of birth or the day of the visit (walkthrough, 8 Dec 2026;
 *  by date, 16 Dec 2026). One row for a visit, whatever was done on it. */
function ClaimsHistorySheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const blank = { q: "", dob: "", date_from: "", date_to: "" };
  const [f, setF] = useState(blank);
  const [asked, setAsked] = useState<typeof blank | null>(null);
  const [story, setStory] = useState<{ id: number; name: string; mrn: string } | null>(null);
  const ready = f.q.trim().length >= 2 || !!f.dob || !!f.date_from || !!f.date_to;
  const { data, isFetching, error } = useQuery({
    queryKey: ["hmo-claims-history", asked],
    queryFn: () => api.hospital.coverage.hmoClaimsHistory({ ...asked!, q: asked!.q.trim() }),
    enabled: open && !!asked,
  });
  const patients: any[] = data?.patients ?? [];
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const born = (d?: string | null) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : null);
  if (story) return <EncounterStoryPanel encounterId={story.id} patientName={story.name} patientMrn={story.mrn} claimsForm onClose={() => setStory(null)} />;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className={cn(PANEL_WIDTH.default, "overflow-y-auto")}>
        <SheetHeader><SheetTitle>Claims history</SheetTitle></SheetHeader>
        <p className="mt-1 text-sm text-muted-foreground">Find a visit by the patient, their date of birth or the day they came - any one, or together. Each visit has one claims form for everything done on it.</p>
        <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (ready) setAsked({ ...f }); }}>
          <label className="space-y-1 text-xs text-muted-foreground sm:col-span-2">Patient
            <Input placeholder="Name, MRN or card number" value={f.q} onChange={set("q")} autoFocus /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Visit from<Input type="date" value={f.date_from} max={f.date_to || undefined} onChange={set("date_from")} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Visit to<Input type="date" value={f.date_to} min={f.date_from || undefined} onChange={set("date_to")} /></label>
          <label className="space-y-1 text-xs text-muted-foreground">Date of birth<Input type="date" value={f.dob} onChange={set("dob")} /></label>
          <div className="flex items-end gap-2">
            <Button type="submit" disabled={!ready || isFetching} className="flex-1">{isFetching ? <RefreshCw className="h-4 w-4 animate-spin" /> : "Search"}</Button>
            <Button type="button" variant="outline" onClick={() => { setF(blank); setAsked(null); }}>Clear</Button>
          </div>
        </form>
        {error && <p className="mt-6 text-center text-sm text-red-600">{(error as any)?.message ?? "The search did not work. Please try again."}</p>}
        {asked && !isFetching && !error && patients.length === 0 && <p className="mt-6 text-center text-sm text-muted-foreground">No patient or visit found.</p>}
        {patients.length > 0 && (data?.total ?? 0) > patients.length && (
          <p className="mt-4 text-xs text-amber-700 dark:text-amber-400">Showing {patients.length} of {data?.total} patients. Add a name, or use the Claims forms or Patients tab for a whole period.</p>
        )}
        <div className="mt-4 space-y-5">
          {patients.map((p) => (
            <div key={p.id} className="space-y-2">
              <div>
                <p className="text-sm font-semibold">{p.name} <span className="font-mono font-normal text-muted-foreground"><Mrn v={p.mrn} /></span></p>
                <p className="text-xs text-muted-foreground">{[p.hmo ? `${p.hmo}${p.card ? ` (${p.card})` : ""}` : "No HMO on record", born(p.date_of_birth) && `born ${born(p.date_of_birth)}`].filter(Boolean).join(" · ")}</p>
              </div>
              {(p.visits ?? []).length === 0 ? <p className="text-xs text-muted-foreground">No visits {asked?.date_from || asked?.date_to ? "in these dates" : "recorded"}.</p>
                : <HmoVisitList visits={p.visits} first={5} onOpen={(id) => setStory({ id, name: p.name, mrn: p.mrn })} />}
            </div>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}

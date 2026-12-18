import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useFind } from "@/components/shared/FindBox";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { CheckCircle2, FileSignature, FileText, FlaskConical, KeyRound, Loader2, ReceiptText, RefreshCw, Users } from "lucide-react";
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
import { EarlierUnsignedOf } from "@/components/hmo/EarlierUnsigned";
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

type Drug = { status?: string; id: number; drug: string; dosage?: string; duration?: string; quantity?: number; dispensed: boolean; dispensed_at?: string; dispensed_by?: string; cost: number; approval_status?: string };
type Row = {
  encounter_id: number; queue_number?: string; status: string; arrived_at?: string; discharged_at?: string; doctor?: string;
  chief_complaint?: string; patient_id: number; mrn: string; patient_name: string; hmo_name?: string; membership_id?: string;
  date_of_birth?: string; hmo_id?: number; note?: { label: string; text: string }[]; note_by?: string; note_at?: string; scans?: { test: string; status: string }[];
  diagnoses: { code?: string; description?: string }[]; labs: { test: string; status: string }[]; drugs: Drug[];
  drugs_dispensed: number; bills: any[]; billed: number; hmo_share: number; patient_owes: number; claim_bill_id?: number;
  claim_status?: string; approvals_pending: number; signed: boolean; signed_at?: string; signed_by?: string;
  verified_at?: string; verified_by?: string; verify_note?: string;
};

type View = "queue" | "to_sign" | "signed" | "approvals";

const LAB_DONE = new Set(["resulted", "verified", "completed"]);
const when = (t?: string) => (t ? new Date(t).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** `embedded`: shown as the first tab of HMO Desk & Coverage (/hospital/hmo), without its own page title. */
export default function HMODesk({ embedded = false }: { embedded?: boolean }) {
  const navigate = useNavigate();
  const [days, setDays] = useState(0);   // discharged today; the list starts clean each morning
  const [openId, setOpenId] = useState<number | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [view, setView] = useState<View>("queue");
  const [more, setMore] = useState(false);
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
  // Once the patient has signed, the claim is settled: nobody confirms it again (client, 18 Dec 2026).
  const groups: Record<View, Row[]> = {
    queue: kept.filter((r) => r.status !== "discharged"),
    to_sign: kept.filter((r) => !r.signed && r.hmo_share > 0),
    signed: kept.filter((r) => r.signed).sort((a, b) => String(b.signed_at ?? "").localeCompare(String(a.signed_at ?? ""))),
    approvals: kept.filter((r) => r.approvals_pending > 0),
  };
  const open = rows.find((r) => r.encounter_id === openId) ?? null;
  const owed = groups.signed.reduce((n, r) => n + r.hmo_share, 0);
  // what is still open on the visit, said on the row
  const look = (r: Row) => [r.patient_owes > 0 && `patient still owes ${naira(r.patient_owes)}`,
    r.drugs.some((d) => !d.dispensed && !["cancelled", "returned"].includes(d.status)) && "a drug is not given yet"].filter(Boolean).join(", ");

  const tiles: { key: View; label: string; icon: JSX.Element; sub: string }[] = [
    { key: "queue", label: "On the queue now", icon: <Users className="h-4 w-4" />, sub: s.awaiting_pharmacy ? `${s.awaiting_pharmacy} waiting on pharmacy` : "HMO patients in the hospital" },
    { key: "to_sign", label: "Still to sign", icon: <FileSignature className="h-4 w-4" />, sub: "also from earlier days" },
    { key: "signed", label: "Signed", icon: <CheckCircle2 className="h-4 w-4" />, sub: `the HMOs owe ${naira(owed)}` },
    { key: "approvals", label: "Approvals to answer", icon: <KeyRound className="h-4 w-4" />, sub: "asked for, waiting for the HMO" },
  ];
  const empty: Record<View, string> = {
    queue: "No HMO patients in the hospital right now.", to_sign: "Nobody left to sign.",
    signed: "No signed claims in this period.", approvals: "No approvals waiting.",
  };
  const list = groups[view];

  return (
    <motion.div className="space-y-4" {...motionTransitions.fadeInUp}>
      <ClaimsHistorySheet open={historyOpen} onOpenChange={setHistoryOpen} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        {embedded ? <p className="text-sm text-foreground/75">A claim is settled when the patient signs. There is nothing to confirm after that.</p>
          : <h1 className="text-2xl font-bold tracking-tight">HMO Desk</h1>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => navigate("/hospital/billing?tab=claims")}><ReceiptText className="h-4 w-4" /> HMO bills</Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setHistoryOpen(true)}><FileText className="h-4 w-4" /> Claims history</Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => void refetch()}>
            <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="tablist" data-tour-id="hmo-desk-tiles">
        {tiles.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={view === t.key} onClick={() => setView(t.key)}
            className={cn("rounded-lg border-2 bg-card p-3 text-left transition-colors", view === t.key ? "border-primary bg-primary/[0.06]" : "border-border hover:border-primary/50")}>
            <span className="flex items-center justify-between text-sm font-semibold">{t.label}<span className="text-primary">{t.icon}</span></span>
            <span className="mt-1 block text-2xl font-bold tabular-nums">{isLoading ? "…" : groups[t.key].length}</span>
            <span className="block text-xs text-foreground/70">{t.sub}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-2" data-tour-id="hmo-desk-search">
        {find.box}
        <label className="text-xs font-medium text-foreground/75">HMO
          <select className="mt-1 block h-9 w-52 rounded-md border bg-background px-2 text-sm text-foreground" value={f.hmo} onChange={(e) => setF({ ...f, hmo: e.target.value })}>
            <option value="">Every HMO</option>{hmos.map(([h, n]) => <option key={h} value={h}>{h} ({n})</option>)}</select></label>
        {view === "signed" && <label className="text-xs font-medium text-foreground/75">Period
          <select className="mt-1 block h-9 rounded-md border bg-background px-2 text-sm text-foreground" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={0}>Today</option><option value={3}>Last 3 days</option><option value={7}>Last 7 days</option><option value={14}>Last 14 days</option><option value={31}>Last month</option><option value={92}>Last 3 months</option>{![0, 3, 7, 14, 31, 92].includes(days) && <option value={days}>Last {days} days</option>}
          </select></label>}
        {more || filtered ? <>
          <label className="text-xs font-medium text-foreground/75">Came from<Input type="date" className="mt-1 h-9" value={f.from} max={f.to || undefined} onChange={(e) => pickFrom(e.target.value)} /></label>
          <label className="text-xs font-medium text-foreground/75">to<Input type="date" className="mt-1 h-9" value={f.to} min={f.from || undefined} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <label className="text-xs font-medium text-foreground/75">Date of birth<Input type="date" className="mt-1 h-9" value={f.dob} onChange={(e) => setF({ ...f, dob: e.target.value })} /></label>
          <Button size="sm" variant="ghost" className="h-9" onClick={() => { setF(none); setMore(false); }}>Clear</Button>
        </> : <Button size="sm" variant="ghost" className="h-9" onClick={() => setMore(true)}>By date or date of birth</Button>}
      </div>

      <Card><CardContent className="p-0">
        {isLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div> : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Patient</TableHead><TableHead>HMO · card</TableHead><TableHead>Came in</TableHead><TableHead>Services</TableHead>
                  <TableHead className="text-right">Billed</TableHead><TableHead className="text-right">HMO owes</TableHead><TableHead>Claims form</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.length === 0 ? (
                  <TableRow><TableCell colSpan={7} className="py-10 text-center text-foreground/70">{find.term || filtered ? "Nobody here matches." : empty[view]}</TableCell></TableRow>
                ) : list.map((r) => {
                  const labsDone = r.labs.filter((l) => LAB_DONE.has(l.status)).length;
                  return (
                    <TableRow key={r.encounter_id} className="cursor-pointer hover:bg-muted/60" onClick={() => setOpenId(r.encounter_id)}>
                      <TableCell><div className="font-semibold">{r.patient_name}</div><div className="font-mono text-xs text-foreground/70"><Mrn v={r.mrn} />{r.queue_number ? ` · ${r.queue_number}` : ""}</div></TableCell>
                      <TableCell><div className="font-medium">{r.hmo_name ?? "—"}</div><div className="font-mono text-xs text-foreground/70">{r.membership_id ?? "no card no."}</div></TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{when(r.arrived_at) || "—"}
                        <div className="text-xs text-foreground/70">{encounterStatusLabel(r.status)}</div></TableCell>
                      <TableCell className="text-xs">
                        {r.labs.length > 0 && <div>Lab {labsDone} of {r.labs.length} back</div>}
                        {r.drugs.length > 0 && <div className={r.drugs_dispensed < r.drugs.length ? "font-semibold text-amber-800 dark:text-amber-300" : undefined}>Drugs {r.drugs_dispensed} of {r.drugs.length} given</div>}
                        {!r.labs.length && !r.drugs.length && <span>Consultation</span>}
                        {r.approvals_pending > 0 && <div className="font-semibold text-orange-700 dark:text-orange-300">{r.approvals_pending} approval{r.approvals_pending > 1 ? "s" : ""} to answer</div>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{r.bills.length ? naira(r.billed) : "—"}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{r.bills.length ? naira(r.hmo_share) : "—"}</TableCell>
                      <TableCell className="text-xs">
                        {!r.bills.length ? <span className="text-foreground/70">No bill yet</span>
                          : r.signed ? <span className="font-semibold text-green-700 dark:text-green-400">Signed{r.signed_at ? ` ${when(r.signed_at)}` : ""}</span>
                            : r.hmo_share > 0 ? <span className="font-semibold text-amber-800 dark:text-amber-300">Patient to sign</span> : <span className="text-foreground/70">Nothing for the HMO</span>}
                        {r.signed && look(r) && <div className="text-amber-800 dark:text-amber-300">{look(r)}</div>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent></Card>

      <Sheet open={!!open} onOpenChange={(o) => !o && setOpenId(null)}>
        <SheetContent className={cn(PANEL_WIDTH.wide, "overflow-y-auto")}>
          {open && <HmoVisitPanel key={open.encounter_id} row={open} />}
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
  const [off, setOff] = useState<number[]>([]);
  const [also, setAlso] = useState<number[]>([]);
  // signed at the pharmacy while this is open: it shows as signed here too, with no second signature (client, 17 Dec 2026)
  const [again, setSigning] = useState(false);
  const signing = !r.signed || again;
  const signMut = useMutation({
    mutationFn: () => api.hospital.coverage.hmoDeskSignature(r.encounter_id, sig!, again ? [] : also),
    onSuccess: (d: any) => {
      const n = d?.also_signed?.length ?? 0;
      toast({ title: "Signed. The claim is settled", description: n ? `${n} earlier visit${n === 1 ? "" : "s"} signed with it.` : undefined });
      setSig(null); setSigning(false);
      void qc.invalidateQueries({ queryKey: ["hmo-desk"] });
      void qc.invalidateQueries({ queryKey: ["hospital-billing-stats"] });
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const [story, setStory] = useState(false);
  const claimsForm = () => r.claim_bill_id && window.open(`#/hospital/billing/${r.claim_bill_id}/invoice?claims=1`, "_blank");
  const waiting = r.drugs.filter((d) => !d.dispensed && !["cancelled", "returned"].includes(d.status));

  if (story) return <EncounterStoryPanel encounterId={r.encounter_id} patientName={r.patient_name} patientMrn={r.mrn} claimsForm onClose={() => setStory(false)} />;
  return (
    <div className="space-y-5 text-sm">
      <SheetHeader>
        <SheetTitle className="text-lg">{r.patient_name} <span className="font-mono text-sm font-normal text-foreground/70"><Mrn v={r.mrn} /></span></SheetTitle>
        <p className="text-sm">
          <span className="font-semibold">{r.hmo_name ?? "HMO"}</span> · card <span className="font-mono">{r.membership_id ?? "—"}</span> · {encounterStatusLabel(r.status)}
          {r.doctor ? ` · Dr ${r.doctor.replace(/^Dr\.?\s*/i, "")}` : ""}
        </p>
      </SheetHeader>

      <div className="grid grid-cols-3 divide-x rounded-lg border bg-muted/30 py-2.5 text-center">
        {[["Billed", r.billed], ["HMO owes", r.hmo_share], ["Patient owes", r.patient_owes]].map(([k, v]) => (
          <div key={k as string}><p className="text-xs text-foreground/70">{k}</p><p className="text-base font-bold tabular-nums">{naira(v as number)}</p></div>
        ))}
      </div>

      <section className="space-y-2" data-tour-id="hmo-desk-sign">
        <SectionLabel icon={<FileSignature className="h-3.5 w-3.5" />} label="Patient's signature" />
        {r.signed && !signing ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-green-600/40 bg-green-50 p-3 text-green-900 dark:bg-green-950/30 dark:text-green-200">
            <span className="font-medium"><CheckCircle2 className="mr-1 inline h-4 w-4" />Signed{r.signed_at ? ` ${when(r.signed_at)}` : " at the pharmacy"}. The claim is settled.</span>
            <Button size="sm" variant="ghost" onClick={() => setSigning(true)}>Sign again</Button>
          </div>
        ) : r.hmo_share <= 0 && !again ? <p className="text-foreground/70">Nothing for the HMO to pay yet, so nothing to sign.</p> : (
          <>
            {waiting.length > 0 && <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">Not given yet: {waiting.map((d) => d.drug).join(", ")}. The patient signs for what they received.</p>}
            {!again && <EarlierUnsignedOf encounterId={r.encounter_id} off={off} onOff={setOff} onAlso={setAlso} />}
            <p className="text-xs text-foreground/75">The patient signs at the pharmacy tablet, or here.</p>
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

      <HmoServicesCheck encounterId={r.encounter_id} title="Services" />

      <section>
        <SectionLabel icon={<FlaskConical className="h-3.5 w-3.5" />} label="What the doctor found" />
        <p><span className="font-medium">Complaint:</span> {r.chief_complaint || "—"}</p>
        <p><span className="font-medium">Diagnosis:</span> {r.diagnoses.length ? r.diagnoses.map((d) => `${d.description ?? ""}${d.code ? ` (${d.code})` : ""}`).join("; ") : <span className="text-foreground/70">{r.note?.length ? "not written as a diagnosis; see the note below" : "not recorded yet"}</span>}</p>
        {(r.note ?? []).filter((n) => n.label !== "Complaint").map((n) => <p key={n.label}><span className="font-medium">{n.label}:</span> {n.text}</p>)}
        {!!r.note?.length && r.note_by && <p className="text-xs text-foreground/70">Note by {r.note_by}{r.note_at ? `, ${when(r.note_at)}` : ""}</p>}
      </section>

      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button variant="outline" className="gap-1.5" disabled={!r.claim_bill_id} title={r.claim_bill_id ? undefined : "It opens once the visit has a bill"} onClick={claimsForm}><FileText className="h-4 w-4" /> Claims form</Button>
        <Button variant="outline" onClick={() => setStory(true)}>The whole visit</Button>
        <Button variant="outline" onClick={() => navigate(`/hospital/patients/${r.mrn}`)}>Patient record</Button>
        {r.bills.map((b) => <Button key={b.id} variant="ghost" className="font-mono text-xs" onClick={() => window.open(`#/hospital/billing/${b.id}/invoice`, "_blank")}>{b.bill_number}</Button>)}
      </div>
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

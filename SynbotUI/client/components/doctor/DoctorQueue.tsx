import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BedDouble, CheckCircle2, FlaskConical, Loader2, PhoneCall, Play, ScanLine, Stethoscope, UserRound, Users, Wallet,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { ENCOUNTER_STATUS_COLORS, NOT_SEEN_STATUSES, encounterStatusLabel, seenTint } from "@/lib/encounter-status";
import { Segmented } from "@/components/shared/Segmented";
import { PayerTag } from "@/components/shared/PayerTag";
import { useFind } from "@/components/shared/FindBox";
import { InpatientQueue } from "@/components/opd/InpatientQueue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * The doctor's queue, on their own dashboard (urology head, 22 Dec 2026): a doctor signs in and the patients of their
 * clinic are there, outpatients or inpatients, and everything is done from here and the side panel, so Queue & Flow is
 * never needed. General Practice or a specialist clinic (Urology, Gynaecology and the rest) is chosen once and kept on
 * this computer; All patients shows the whole hospital's outpatients.
 *
 * A row is red until the doctor begins and green from then on, as on Dr M.
 */

export const GENERAL = "General Practice";
/** Visits that never see a doctor. */
const NOT_FOR_DOCTOR = ["lab", "scan", "investigation", "pharmacy", "immunisation"];
/** Vitals taken (or called in): the doctor's turn. */
const READY = ["nurse_assessment", "called"];

export const isEmergency = (e: any) => e?.arrival_priority === "emergency" || e?.triage_level === "immediate";
const toBegin = (e: any) => READY.includes(e.status) || (isEmergency(e) && NOT_SEEN_STATUSES.includes(e.status));

/** Is this visit for the clinic? General Practice is everyone not sent to a specialist clinic; the antenatal mothers are
 *  on Gynaecology too, as on the clinic's own dashboard. No clinic = all patients. */
export function inClinic(e: any, clinic: string | null): boolean {
  if (NOT_FOR_DOCTOR.includes(e?.visit_purpose ?? "")) return false;
  if (!clinic) return true;
  const own = e.clinic_specialty ?? (e.visit_purpose === "antenatal" ? "Antenatal" : null);
  if (clinic === GENERAL) return !own;
  if (clinic === "Gynaecology") return own === "Gynaecology" || own === "Antenatal";
  return own === clinic;
}

/** The doctor's order: an emergency, whoever is ready, results to read, those with the doctor, those still having their
 *  vitals taken, then those already seen; first come first within each. */
export function doctorOrder(e: any): number {
  if (isEmergency(e) && NOT_SEEN_STATUSES.includes(e.status)) return 0;
  if (READY.includes(e.status)) return 1;
  if (e.status === "awaiting_results") return 2;
  if (e.status === "consulting") return 3;
  if (NOT_SEEN_STATUSES.includes(e.status)) return 4;
  return 5;
}

/** The clinic a doctor sees first: their own choice on this computer, else their specialty when it names a clinic. */
function useMyClinic(clinics: string[], specialty: string | null | undefined, who: string) {
  const key = `doctor-clinic:${who}`;
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(key));
  const s = (specialty ?? "").trim().toLowerCase();
  const guess = s ? clinics.find((c) => c.toLowerCase() === s || s.includes(c.toLowerCase())) : undefined;
  const clinic = chosen && (chosen === GENERAL || !clinics.length || clinics.includes(chosen)) ? chosen : guess ?? GENERAL;
  const set = (c: string) => { localStorage.setItem(key, c); setChosen(c); };
  return [clinic, set] as const;
}

const since = (ts?: string) => {
  if (!ts) return "";
  const mins = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000));
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
};
const clock = (ts?: string) => (ts ? new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");
const stop = (f: () => void) => (ev: MouseEvent) => { ev.stopPropagation(); f(); };

/** The side panel's tab for a visit: the note when it is under way, the results when they are back. */
export const tabFor = (e: any) => (e.status === "consulting" ? "notes" : e.status === "awaiting_results" ? "results" : "summary");

export function DoctorQueue({ onOpen, onBegin, onCall, beginning, calling, onBed, specialty }: {
  onOpen: (enc: any, tab?: string) => void;
  onBegin: (enc: any) => void;
  onCall: (enc: any) => void;
  /** The visit being begun, for its spinner. */
  beginning?: number | string | null;
  calling?: boolean;
  /** An inpatient's bed, opened for the doctor (`note` = straight to the ward round note). */
  onBed: (row: any, note?: boolean) => void;
  specialty?: string | null;
}) {
  const who = authClient.getSubject() ?? "";
  const [kind, setKindState] = useState<"opd" | "ipd">(() => (localStorage.getItem(`doctor-kind:${who}`) === "ipd" ? "ipd" : "opd"));
  const setKind = (k: "opd" | "ipd") => { localStorage.setItem(`doctor-kind:${who}`, k); setKindState(k); };
  const [scope, setScope] = useState<"clinic" | "all">("clinic");

  const clinicsQ = useQuery({ queryKey: ["specialist-clinics"], queryFn: () => api.hospital.queue.specialistClinics(), staleTime: 300_000 });
  const clinics: string[] = useMemo(
    () => [...new Set<string>((clinicsQ.data?.clinics ?? []).map((c: any) => c.specialty).filter(Boolean))].sort(),
    [clinicsQ.data],
  );
  const [clinic, setClinic] = useMyClinic(clinics, specialty, who);

  const listQ = useQuery({
    queryKey: ["doctor-queue"],
    queryFn: () => api.hospital.queue.list({ active_only: true, within_hours: 24, exclude_inpatients: true, limit: 200 } as any),
    refetchInterval: 30_000, enabled: kind === "opd",
  });
  const goneQ = useQuery({
    queryKey: ["doctor-queue", "gone"],
    queryFn: () => api.hospital.queue.list({ status: "discharged", within_hours: 24, exclude_inpatients: true, limit: 200 } as any),
    refetchInterval: 60_000, enabled: kind === "opd",
  });
  const find = useFind("Find a patient: name, MRN, card or queue number");
  const only = scope === "all" ? null : clinic;
  const mine: any[] = ((listQ.data?.encounters ?? []) as any[]).filter((e) => inClinic(e, only));
  const rows = find.only(mine).sort((a: any, b: any) => doctorOrder(a) - doctorOrder(b)
    || String(a.results_returned_at ?? a.created_at).localeCompare(String(b.results_returned_at ?? b.created_at)));
  const gone = ((goneQ.data?.encounters ?? []) as any[]).filter((e) => inClinic(e, only)).length;

  const tiles: { label: string; value: number; tone: string; icon: ReactNode }[] = [
    { label: "Ready for you", value: mine.filter(toBegin).length, tone: "text-blue-700 dark:text-blue-300", icon: <Stethoscope className="h-5 w-5" /> },
    { label: "Results to read", value: mine.filter((e) => e.status === "awaiting_results").length, tone: "text-teal-700 dark:text-teal-300", icon: <FlaskConical className="h-5 w-5" /> },
    { label: "Not seen yet", value: mine.filter((e) => NOT_SEEN_STATUSES.includes(e.status)).length, tone: "text-red-700 dark:text-red-400", icon: <Users className="h-5 w-5" /> },
    { label: "Seen today", value: mine.filter((e) => !NOT_SEEN_STATUSES.includes(e.status)).length + gone, tone: "text-green-700 dark:text-green-400", icon: <CheckCircle2 className="h-5 w-5" /> },
  ];
  const where = clinic === GENERAL ? "General Practice" : `the ${clinic} clinic`;

  return (
    <Card className="space-y-4 p-4" data-tour-id="doctor-queue">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented size="lg" label="Outpatients or inpatients" value={kind} onChange={setKind}
          options={[{ value: "opd", label: "OPD · Outpatients", icon: Users }, { value: "ipd", label: "IPD · Inpatients", icon: BedDouble }]} />
        {kind === "opd" && (
          <div className="flex flex-wrap items-center gap-2" data-tour-id="doctor-clinic">
            <span className="text-sm font-semibold">My clinic</span>
            <Select value={clinic} onValueChange={(c) => { setClinic(c); setScope("clinic"); }}>
              <SelectTrigger className="h-9 w-56 text-sm font-semibold" aria-label="My clinic"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={GENERAL}>{GENERAL}</SelectItem>
                {clinics.filter((c) => c !== GENERAL).map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
            <Segmented label="Whose patients" value={scope} onChange={setScope}
              options={[{ value: "clinic", label: "My clinic's patients" }, { value: "all", label: "All patients" }]} />
          </div>
        )}
      </div>

      <div>
        <h2 className="text-2xl font-bold tracking-tight">{kind === "ipd" ? "Inpatient dashboard" : "Outpatient dashboard"}</h2>
        <p className="text-sm text-foreground/80">
          {kind === "ipd"
            ? "Everyone on the wards. Press a patient for your ward round note, vitals, nursing notes, drugs and results."
            : `${scope === "all" ? "Every outpatient in the hospital today" : `Today's patients for ${where}`}. Red: not seen yet. Green: seen. Press a patient to open them.`}
        </p>
      </div>

      {kind === "ipd" ? (
        <InpatientQueue viewer="doctor" onOpen={(r) => onBed(r)} onDoctorNote={(r) => onBed(r, true)} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map((t) => (
              <div key={t.label} className="flex items-center justify-between rounded-lg border bg-card px-4 py-3 shadow-sm">
                <div>
                  <p className="text-sm font-semibold text-foreground/80">{t.label}</p>
                  <p className={cn("text-3xl font-bold tabular-nums", t.tone)}>{t.value}</p>
                </div>
                <span className={t.tone}>{t.icon}</span>
              </div>
            ))}
          </div>
          {find.box}
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-24">Queue #</TableHead>
                  <TableHead>Patient</TableHead>
                  <TableHead>Where they are</TableHead>
                  <TableHead>Tests</TableHead>
                  <TableHead className="text-right">Next</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {listQ.isLoading ? (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground"><Loader2 className="mr-2 inline h-5 w-5 animate-spin" />Loading…</TableCell></TableRow>
                ) : rows.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                    {find.term ? "Nobody matches." : scope === "all" ? "No outpatients today yet." : `Nobody for ${where} yet today. All patients shows everyone.`}
                  </TableCell></TableRow>
                ) : rows.map((e: any) => (
                  <TableRow key={e.id} className={cn("cursor-pointer", seenTint(e.status, e.visit_purpose))} onClick={() => onOpen(e, tabFor(e))}
                    title="Open this patient">
                    <TableCell className="align-top">
                      <div className="font-mono text-sm font-bold text-primary">{e.queue_number ?? e.id}</div>
                      <div className="whitespace-nowrap text-xs text-foreground/80" title="Came in, and how long ago">
                        {clock(e.results_returned_at ?? e.created_at)} · {since(e.results_returned_at ?? e.created_at)} ago
                      </div>
                    </TableCell>
                    <TableCell className="min-w-[11rem] align-top">
                      <div className="text-base font-semibold leading-tight">{e.patient_name ?? e.mrn ?? "—"}</div>
                      <div className="text-xs text-foreground/80">{[e.age_display, e.gender].filter(Boolean).join(" · ")}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <PayerTag row={e} />
                        {scope === "all" && (
                          <Badge variant="outline" className="rounded-md text-xs">{e.clinic_specialty ?? (e.visit_purpose === "antenatal" ? "Antenatal" : "General")}</Badge>
                        )}
                        {isEmergency(e) && <Badge className="rounded-md bg-destructive text-xs text-destructive-foreground">Emergency</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="align-top">
                      <Badge variant="outline" className={cn("whitespace-nowrap text-xs font-semibold", ENCOUNTER_STATUS_COLORS[e.status])} title={encounterStatusLabel(e.status)}>
                        {e.status === "awaiting_results" ? "Results ready" : encounterStatusLabel(e.status)}
                      </Badge>
                      {e.chief_complaint && <div className="mt-1 max-w-[18rem] truncate text-xs text-foreground/80" title={e.chief_complaint}>Came for: {e.chief_complaint}</div>}
                      {e.consulting_doctor && !NOT_SEEN_STATUSES.includes(e.status) && (
                        <div className="text-xs text-foreground/70">Dr {String(e.consulting_doctor).replace(/^dr\.?\s*/i, "")}</div>
                      )}
                    </TableCell>
                    <TableCell className="align-top text-xs tabular-nums">
                      <Tests e={e} />
                    </TableCell>
                    <TableCell className="text-right align-top">
                      <NextStep e={e} onOpen={onOpen} onBegin={onBegin} onCall={onCall} beginning={beginning} calling={calling} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </Card>
  );
}

function Tests({ e }: { e: any }) {
  const parts = [
    { n: e.lab_order_count, done: e.lab_resulted_count, icon: <FlaskConical className="h-3 w-3" />, what: "lab tests" },
    { n: e.radiology_order_count, done: e.radiology_resulted_count, icon: <ScanLine className="h-3 w-3" />, what: "scans" },
  ].filter((p) => Number(p.n) > 0);
  if (!parts.length) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="space-y-0.5">
      {parts.map((p) => {
        const all = Number(p.done) >= Number(p.n);
        return (
          <div key={p.what} className={cn("flex items-center gap-1 whitespace-nowrap", all && "font-semibold text-teal-700 dark:text-teal-300")}
            title={`${p.done ?? 0} of ${p.n} ${p.what} back`}>
            {p.icon} {p.done ?? 0}/{p.n}{all ? " back" : ""}
          </div>
        );
      })}
    </div>
  );
}

export function NextStep({ e, onOpen, onBegin, onCall, beginning, calling }: {
  e: any; onOpen: (enc: any, tab?: string) => void; onBegin: (enc: any) => void; onCall: (enc: any) => void;
  beginning?: number | string | null; calling?: boolean;
}) {
  const owed = Number(e.pay_first?.owed ?? 0);
  if (owed > 0 && NOT_SEEN_STATUSES.includes(e.status) && !isEmergency(e)) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/50 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
        title="A private patient pays for the consultation first. They come to you as soon as it is paid.">
        <Wallet className="h-3.5 w-3.5" /> Paying at the cashier first
      </span>
    );
  }
  if (toBegin(e)) {
    return (
      <div className="flex justify-end gap-1.5">
        {e.status !== "called" && !isEmergency(e) && (
          <Button size="sm" variant="outline" className="h-8 gap-1 border-cyan-600/50 text-cyan-800 hover:bg-cyan-500/10 dark:text-cyan-300"
            title="Shows the patient's number on the waiting-room screen and tells the front desk" disabled={calling} onClick={stop(() => onCall(e))}>
            <PhoneCall className="h-3.5 w-3.5" /> Call in
          </Button>
        )}
        <Button size="sm" className="h-8 gap-1 bg-blue-600 text-white hover:bg-blue-700" disabled={beginning != null} onClick={stop(() => onBegin(e))}>
          {beginning != null && String(beginning) === String(e.id) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Begin
        </Button>
      </div>
    );
  }
  if (e.status === "consulting") {
    return <Button size="sm" className="h-8 gap-1 bg-blue-600 text-white hover:bg-blue-700" onClick={stop(() => onOpen(e, "notes"))}><Stethoscope className="h-3.5 w-3.5" /> Continue</Button>;
  }
  if (e.status === "awaiting_results") {
    return <Button size="sm" className="h-8 gap-1 bg-teal-700 text-white hover:bg-teal-800" onClick={stop(() => onOpen(e, "results"))}><FlaskConical className="h-3.5 w-3.5" /> Review results</Button>;
  }
  if (NOT_SEEN_STATUSES.includes(e.status)) {
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-foreground/80"><UserRound className="h-3.5 w-3.5" /> Vitals first, with the nurse</span>;
  }
  return <Button size="sm" variant="outline" className="h-8" onClick={stop(() => onOpen(e, tabFor(e)))}>Open</Button>;
}

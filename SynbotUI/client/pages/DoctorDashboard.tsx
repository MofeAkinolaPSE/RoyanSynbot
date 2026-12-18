import { Mrn } from "@/components/shared/Mrn";
import { useMemo, useState } from "react";
import { WorkspaceView } from "@/pages/StaffWorkspace";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { NotesToFinish } from "@/components/soap/NotesToFinish";
import { OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { InvestigationList } from "@/components/doctor/MyInvestigationsCard";
import { useMyInvestigations, type Investigation } from "@/components/doctor/use-my-investigations";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Stethoscope, CalendarCheck, FlaskConical, Clock, User, ArrowRight, Loader2,
  CheckCircle2, Video, FileText, PhoneCall, Play, Hourglass, ListChecks, CheckCheck,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { api } from "@/lib/api-client";
import { showVisitHold } from "@/lib/pay-first";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { NotifyPatientDialog } from "@/components/notifications/NotifyPatientDialog";
import { authClient } from "@/lib/auth-client";
import { AlertBanner } from "@/components/AlertBanner";
import { dayLabel } from "@/components/appointments/days";
import { InlineWarning } from "@/components/InlineWarning";
import { cn } from "@/lib/utils";
import { ENCOUNTER_STATUS_COLORS, encounterStatusLabel } from "@/lib/encounter-status";

function getJwtEmail(): string | null {
  const token = authClient.getAccessToken();
  if (!token) return null;
  try {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const p = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    return p.email || p.sub || null;
  } catch {
    return null;
  }
}

function toISO(d: Date): string {
  return d.toISOString().split("T")[0];
}

const STATUS_COLORS = ENCOUNTER_STATUS_COLORS;

const LAB_STATUS_COLORS: Record<string, string> = {
  ordered: "bg-yellow-100 text-yellow-700",
  sample_collected: "bg-blue-100 text-blue-700",
  processing: "bg-purple-100 text-purple-700",
  resulted: "bg-green-100 text-green-700",
  cancelled: "bg-slate-100 text-slate-500",
};

/** My Dashboard: the doctor's patients first, then their whole workspace (day, tasks, inbox, messages). */
export default function DoctorDashboard() {
  return <WorkspaceView title="My Dashboard" lead={[{ key: "patients", label: "My patients", icon: Stethoscope, render: () => <DoctorPatients /> }]} />;
}

function DoctorPatients() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = toISO(new Date());
  // Display/telemedicine identity — telemedicine sessions are still keyed by
  // whatever free-text "Doctor ID" was typed when the session was scheduled
  // (see DigitalEngagement.tsx), so this stays as email/sub for now.
  const doctorId = getJwtEmail() ?? authClient.getSubject() ?? "";
  // Lab/radiology orders store ordered_by as the raw JWT `sub` (a user id,
  // populated server-side from user.get("sub")) — NOT email. Filtering by
  // doctorId (which prefers email) would silently match nothing for any
  // user with an email claim, so this needs the untranslated sub.
  const jwtSub = authClient.getSubject() ?? "";
  const [opdPanelEnc, setOpdPanelEnc] = useState<any | null>(null);
  const [notifyTarget, setNotifyTarget] = useState<{ patientId: number; name?: string; test?: string } | null>(null);

  // Encounters and appointments, however, key off the doctor's actual
  // royan_staff.id (the doctor_id FK both tables use) — not email — so we
  // need our own staff row, fetched via /staff/me.
  const { data: meData } = useQuery({
    queryKey: ["staff-me"],
    queryFn: () => api.staff.getMe(),
    staleTime: 5 * 60_000,
  });
  const doctorStaffId: string = meData?.data?.id ?? "";

  const { data: calData, isLoading: calLoading } = useQuery({
    queryKey: ["doctor-apts", today, doctorStaffId],
    queryFn: () =>
      api.hospital.appointments.calendar({ date_from: today, date_to: today, doctor_id: doctorStaffId }),
    enabled: !!doctorStaffId,
  });

  const dutiesQ = useQuery({ queryKey: ["my-duties"], queryFn: () => api.hospital.appointments.myDuties() });
  // Until the doctor says when they can be seen, nobody is offered a time with them.
  const { data: hoursData } = useQuery({
    queryKey: ["clinic-hours", "me"], queryFn: () => api.hospital.appointments.hours("me"),
    enabled: !!doctorStaffId && meData?.data?.role === "doctor", staleTime: 300_000, retry: false,
  });

  const { data: encData, isLoading: encLoading } = useQuery({
    queryKey: ["doctor-encounters", doctorStaffId],
    queryFn: () => api.hospital.queue.list({ doctor: doctorStaffId } as any),
    enabled: !!doctorStaffId,
    refetchInterval: 30_000,
  });

  // All patients ready for doctor (across departments)
  const { data: readyData } = useQuery({
    queryKey: ["doctor-ready-queue"],
    queryFn: () => api.hospital.queue.list({ status: "nurse_assessment" } as any),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
  // An emergency does not wait for the nurse: it is on this list the moment it is opened, above everyone else.
  const { data: emergencyData } = useQuery({
    queryKey: ["doctor-ready-queue", "emergency"],
    queryFn: () => api.hospital.queue.list({ status: "triaged" } as any),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
  // Called in but not begun yet: they stay on this list, so the doctor begins from here and never has to open the queue.
  const { data: calledData } = useQuery({
    queryKey: ["doctor-ready-queue", "called"],
    queryFn: () => api.hospital.queue.list({ status: "called", within_hours: 24 } as any),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
  const isEmergency = (e: any) => e.arrival_priority === "emergency" || e.triage_level === "immediate";
  const readyForDoctor: any[] = [...(emergencyData?.encounters ?? []).filter(isEmergency), ...(calledData?.encounters ?? []), ...(readyData?.encounters ?? [])]
    .sort((a: any, b: any) => Number(isEmergency(b)) - Number(isEmergency(a)));

  // Real-time: re-fetch queue on any encounter event
  useRealtimeChannel("encounter_updates", () => {
    void qc.invalidateQueries({ queryKey: ["doctor-ready-queue"] });
    void qc.invalidateQueries({ queryKey: ["doctor-encounters", doctorStaffId] });
  });

  // Call Patient
  const callMut = useMutation({
    mutationFn: (enc: any) => api.hospital.queue.callPatient(enc.id),
    onSuccess: (_, enc) => {
      toast({ title: `${enc.patient_name ?? "Patient"} called` });
      void qc.invalidateQueries({ queryKey: ["doctor-ready-queue"] });
    },
    onError: async (e: any) => {
      if (await showVisitHold(e)) return;
      toast({ title: "Error", description: e.message, variant: "destructive" });
    },
  });

  // Begin Consultation → consult API, then open the OPD workspace panel inline
  // (no navigation away — this used to route to the full CPRS page).
  const consultMut = useMutation({
    mutationFn: (enc: any) => api.hospital.queue.consult(enc.id, { doctor_id: doctorStaffId || undefined }),
    onSuccess: (_, enc) => {
      toast({ title: "Consultation started" });
      void qc.invalidateQueries({ queryKey: ["doctor-ready-queue"] });
      void qc.invalidateQueries({ queryKey: ["doctor-encounters", doctorStaffId] });
      if (enc.mrn) setOpdPanelEnc({ ...enc, status: "consulting" });
    },
    onError: async (e: any) => {
      if (await showVisitHold(e)) return;
      toast({ title: "Error", description: e.message, variant: "destructive" });
    },
  });

  // A result is back and the doctor wants the patient: called in if they are waiting, else the front desk rings them.
  const readyMut = useMutation({
    mutationFn: (r: Investigation) => api.hospital.queue.resultsReady(r.encounterId!, { test: r.label }),
    onSuccess: (d, r) => {
      toast({ title: d.called_in ? `${r.patient} is called in` : `The front desk is asked to ring ${r.patient}`,
        description: d.called_in ? "It shows on the waiting-room board, and the front desk is told." : d.phone ? `Their number is ${d.phone}.` : "There is no phone number on their record." });
      void qc.invalidateQueries({ queryKey: ["doctor-encounters", doctorStaffId] });
    },
    onError: async (e: any) => {
      if (await showVisitHold(e)) return;
      toast({ title: "Could not call the patient", description: e.message, variant: "destructive" });
    },
  });
  const openResult = (r: Investigation) =>
    setOpdPanelEnc({ id: r.encounterId, mrn: r.mrn, patient_id: r.patientId, patient_name: r.patient, status: "awaiting_results", tab: "results" });

  // My investigations: the same lists and counts as the Workstation card (results I have not opened,
  // what is still out, what I requested today).
  const inv = useMyInvestigations();

  const { data: teleData } = useQuery({
    queryKey: ["doctor-tele-today", today, doctorId],
    queryFn: () => api.telemedicine.listSessions({ doctor_id: doctorId, date: today }),
    enabled: !!doctorId,
    staleTime: 60_000,
  });

  const { data: consultData } = useQuery({
    queryKey: ["doctor-consults", doctorId],
    queryFn: () => api.specialist.listNotes({ limit: 10 }),
    staleTime: 60_000,
  });

  const todayApts = useMemo(() => {
    const list = Array.isArray(calData?.appointments) ? calData.appointments : [];
    return [...list].sort((a, b) => (a.slot?.start_time ?? "").localeCompare(b.slot?.start_time ?? ""));
  }, [calData]);

  const activeEncounters = useMemo(() => {
    const list = Array.isArray(encData?.encounters) ? encData.encounters : [];
    return list.filter((e: any) =>
      ["consulting", "lab_ordered", "awaiting_results", "pharmacy_dispensing"].includes(e.status),
    );
  }, [encData]);

  const teleSessions: any[] = Array.isArray(teleData?.sessions) ? teleData.sessions : [];
  const consultNotes: any[] = Array.isArray(consultData?.notes) ? consultData.notes : [];

  // Every one of these has its own section further down THIS page, so the tile
  // scrolls to it rather than navigating away to a different screen.
  const kpis = [
    { label: "Today's Appointments", value: todayApts.length, icon: CalendarCheck, color: "text-blue-600", anchor: "sec-appointments" },
    { label: "Active Encounters", value: activeEncounters.length, icon: Stethoscope, color: "text-green-600", anchor: "sec-encounters" },
    { label: "Results back to read", value: inv.back.length, icon: FlaskConical, color: inv.back.length > 0 ? "text-red-600" : "text-slate-600", anchor: "sec-results" },
    { label: "Requested today", value: inv.today.length, icon: ListChecks, color: "text-blue-600", anchor: "sec-today" },
    { label: "Investigations Outstanding", value: inv.out.length, icon: Hourglass, color: inv.chase > 0 ? "text-red-600" : "text-slate-600", anchor: "sec-outstanding" },
  ];

  const scrollTo = (id: string) =>
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <motion.div
      data-tour-id="doctor-my-patients"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={motionTransitions.standard}
      className="pw-page-surface space-y-6"
    >
      <div className="flex justify-end"><ShowMeHow only={["journey-doctor", "soap-note"]} /></div>
      <NotesToFinish />
      {/* the workspace header above names the doctor and the day; this keeps only the specialty line */}
      <div className="hidden">
        <h1 className="text-2xl font-bold">My Dashboard</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          {doctorId ? `Signed in as ${doctorId}` : "Doctor view"} — {new Date().toLocaleDateString("en-NG", { weekday: "long", year: "numeric", month: "long", day: "numeric" })}
        </p>
        {(meData?.data?.specialty || meData?.data?.license_number) && (
          <p className="text-xs text-muted-foreground mt-1">
            {meData.data.specialty && <span>{meData.data.specialty}</span>}
            {meData.data.specialty && meData.data.license_number && <span> · </span>}
            {meData.data.license_number && <span>License: {meData.data.license_number}</span>}
          </p>
        )}
      </div>

      <AlertBanner />

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-5">
        {kpis.map(({ label, value, icon: Icon, color, anchor }) => (
          <Card
            key={label}
            role="button"
            tabIndex={0}
            onClick={() => scrollTo(anchor)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); scrollTo(anchor); } }}
            className="shadow-elevation-1 cursor-pointer transition-all hover:shadow-elevation-lg hover:-translate-y-0.5"
          >
            <CardContent className="p-4 flex items-center gap-3">
              <div className={cn("rounded-lg bg-muted p-2", color)}>
                <Icon className="h-5 w-5" />
              </div>
              <div>
                <p className="text-2xl font-bold">{value}</p>
                <p className="text-xs text-muted-foreground">{label}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* ── Ready for Consultation ─────────────────────────────────────── */}
      {(readyForDoctor.length > 0 || true) && (
        <Card className={readyForDoctor.length > 0 ? "border-blue-500/30" : undefined}>
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Stethoscope className={readyForDoctor.length > 0 ? "h-4 w-4 text-blue-500" : "h-4 w-4 text-muted-foreground"} />
              Ready for Consultation
              {readyForDoctor.length > 0 && (
                <span className="rounded-full bg-blue-500/20 text-blue-700 dark:text-blue-400 text-xs font-semibold px-2 py-0.5">
                  {readyForDoctor.length}
                </span>
              )}
            </CardTitle>
            <Button variant="ghost" size="sm" asChild className="h-7 text-xs gap-1">
              <Link to="/hospital/queue">Full Queue <ArrowRight className="h-3 w-3" /></Link>
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {readyForDoctor.length === 0 ? (
              <p className="px-4 py-6 text-sm text-center text-muted-foreground">No patients ready — vitals pending</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-20">Queue #</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead className="hidden md:table-cell">Complaint</TableHead>
                    <TableHead className="w-14">Wait</TableHead>
                    <TableHead className="w-56">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {readyForDoctor.map((enc: any) => {
                    const wait = (() => {
                      if (!enc.created_at) return "—";
                      const mins = Math.round((Date.now() - new Date(enc.created_at).getTime()) / 60000);
                      return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
                    })();
                    return (
                      <TableRow key={enc.id} className="cursor-pointer hover:bg-muted/50" title="Open this patient's workspace" onClick={() => setOpdPanelEnc(enc)}>
                        <TableCell className="font-mono text-xs font-bold text-primary">
                          {enc.queue_number ?? String(enc.id).slice(0, 6)}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <span className="text-sm font-medium">
                              {enc.patient_name ?? <span className="text-muted-foreground italic text-xs">Unknown</span>}
                            </span>
                            {enc.mrn && <span className="font-mono text-xs text-muted-foreground"><Mrn v={enc.mrn} /></span>}
                            {enc.status === "called" && <span className="w-fit rounded bg-cyan-600 px-1.5 text-xs font-semibold text-white">Called in</span>}
                            {isEmergency(enc) && <span className="w-fit rounded bg-destructive px-1.5 text-xs font-semibold text-destructive-foreground">Emergency</span>}
                          </div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell text-xs text-muted-foreground max-w-[160px] truncate">
                          {enc.chief_complaint ?? "—"}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          <Clock className="inline h-3 w-3 mr-1" />{wait}
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-1.5" onClick={(e) => e.stopPropagation()}>
                            {!["triaged", "called"].includes(enc.status) && <Button size="sm" variant="outline"
                              className="h-7 px-2 text-xs gap-1 border-cyan-500/40 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-500/10"
                              onClick={() => callMut.mutate(enc)}
                              disabled={callMut.isPending}>
                              <PhoneCall className="h-3 w-3" /> Call
                            </Button>}
                            <Button size="sm"
                              className="h-7 px-2 text-xs gap-1 bg-blue-600 hover:bg-blue-700"
                              onClick={() => consultMut.mutate(enc)}
                              disabled={consultMut.isPending}>
                              {consultMut.isPending && consultMut.variables?.id === enc.id
                                ? <Loader2 className="h-3 w-3 animate-spin" />
                                : <Play className="h-3 w-3" />}
                              Begin consultation
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Today's Appointments */}
        <Card id="sec-appointments" className="shadow-elevation-1">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <CalendarCheck className="h-4 w-4 text-blue-500" />
              Today's Appointments
            </CardTitle>
            {hoursData && !hoursData.weekly.length && !hoursData.extra_days.length && (
              <Button variant="outline" size="sm" asChild className="ml-auto mr-1 h-7 text-xs">
                <Link to="/hospital/appointments?tab=hours">Set your clinic hours</Link>
              </Button>
            )}
            <Button variant="ghost" size="sm" asChild className="h-7 text-xs gap-1">
              <Link to="/hospital/appointments">
                View all <ArrowRight className="h-3 w-3" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {(dutiesQ.data?.duties.length ?? 0) > 0 && (
              <p className="border-b px-4 py-2 text-sm"><Link to="/hospital/appointments?tab=rota" className="font-medium underline">Your next duties</Link>:{" "}
                {dutiesQ.data!.duties.map((d) => `${dayLabel(d.date)} (${d.label.toLowerCase()} from ${d.starts})`).join(", ")}</p>
            )}
            {calLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : todayApts.length === 0 ? (
              <p className="px-4 py-6 text-sm text-center text-muted-foreground">No appointments today</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {todayApts.map((apt: any) => (
                    <TableRow key={apt.id}>
                      <TableCell className="text-xs font-mono">
                        {apt.slot?.start_time?.slice(0, 5) ?? "—"}
                      </TableCell>
                      <TableCell className="text-sm">
                        {apt.patient_name ?? apt.patient_mrn ?? `#${apt.patient_id}`}
                      </TableCell>
                      <TableCell className="text-xs capitalize">{apt.appointment_type ?? "—"}</TableCell>
                      <TableCell>
                        <Badge
                          className={cn(
                            "text-xs capitalize",
                            apt.status === "arrived" ? "bg-yellow-100 text-yellow-700" :
                            apt.status === "completed" ? "bg-green-100 text-green-700" :
                            apt.status === "cancelled" ? "bg-slate-100 text-slate-500" :
                            "bg-blue-100 text-blue-700",
                          )}
                        >
                          {apt.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {(apt.patient_mrn ?? apt.mrn) && (
                          <Button variant="outline" size="sm" asChild className="h-6 px-2 text-xs border-primary/40 text-primary hover:bg-primary/10">
                            <Link to={`/hospital/patients/${apt.patient_mrn ?? apt.mrn}`}>PCE</Link>
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* Active Encounters */}
        <Card id="sec-encounters" className="shadow-elevation-1">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Stethoscope className="h-4 w-4 text-green-500" />
              My Active Encounters
            </CardTitle>
            <Button variant="ghost" size="sm" asChild className="h-7 text-xs gap-1">
              <Link to="/hospital/queue">
                Queue <ArrowRight className="h-3 w-3" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {encLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : activeEncounters.length === 0 ? (
              <p className="px-4 py-6 text-sm text-center text-muted-foreground">No active encounters</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Patient</TableHead>
                    <TableHead>Dept</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeEncounters.map((enc: any) => (
                    <TableRow key={enc.id} className="cursor-pointer hover:bg-muted/50" onClick={() => setOpdPanelEnc(enc)}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <User className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="text-sm">
                            {enc.patient_name ?? enc.mrn ?? `#${enc.patient_id}`}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{enc.department ?? "—"}</TableCell>
                      <TableCell>
                        <Badge className={cn("text-xs capitalize", STATUS_COLORS[enc.status] ?? "")}>
                          {encounterStatusLabel(enc.status)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {enc.mrn && (
                          <Button variant="outline" size="sm" className="h-6 px-2 text-xs border-primary/40 text-primary hover:bg-primary/10"
                            onClick={(e) => { e.stopPropagation(); setOpdPanelEnc(enc); }}>
                            Workspace
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

      </div>

      {/* ── My investigations: results back (until I open them), requested today, still out ── */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card id="sec-results" className={inv.back.length ? "border-emerald-500/40" : "shadow-elevation-1"}>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <CheckCircle2 className={cn("h-4 w-4", inv.back.length ? "text-emerald-600" : "text-muted-foreground")} />
              Results back
              {inv.back.length > 0 && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">{inv.back.length}</span>}
            </CardTitle>
            {inv.back.length > 1 && (
              <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" disabled={inv.markSeen.isPending} onClick={() => inv.markSeen.mutate(inv.back)}>
                <CheckCheck className="h-3.5 w-3.5" /> All seen
              </Button>
            )}
          </CardHeader>
          <CardContent className="p-0">
            <p className="border-b px-4 pb-2 text-xs text-muted-foreground">Call patient tells the front desk and the waiting room you are ready to review it. A result leaves this list once you open it or press Seen.</p>
            <InvestigationList rows={inv.back} mode="back" limit={8} loading={inv.loading} empty="Nothing new to read."
              onSeen={(r) => inv.markSeen.mutate([r])} actions={(r) => (
                <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                  {r.encounterId && r.mrn && <>
                    <Button variant="outline" size="sm" className="h-7 px-2 text-xs" title="Open the visit: results, notes and prescriptions" onClick={() => openResult(r)}>Workspace</Button>
                    <Button size="sm" className="h-7 gap-1 bg-teal-700 px-2 text-xs text-white hover:bg-teal-800" disabled={readyMut.isPending}
                      title="You are ready to review this result: the patient is called in, or the front desk rings them" onClick={() => readyMut.mutate(r)}>
                      {readyMut.isPending && readyMut.variables?.key === r.key ? <Loader2 className="h-3 w-3 animate-spin" /> : <PhoneCall className="h-3 w-3" />} Call patient
                    </Button>
                  </>}
                  <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-primary" title="Text or email the patient that this result is ready"
                    onClick={() => { if (r.patientId) setNotifyTarget({ patientId: r.patientId, name: r.patient, test: r.label }); }}>
                    Text
                  </Button>
                </span>
              )} />
          </CardContent>
        </Card>

        <Card id="sec-today" className="shadow-elevation-1">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <ListChecks className="h-4 w-4 text-blue-600" /> Requested today
              {inv.today.length > 0 && <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-800">{inv.today.length}</span>}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <p className="border-b px-4 pb-2 text-xs text-muted-foreground">Every lab and scan you asked for today, and where it is. Starts empty each morning.</p>
            <InvestigationList rows={inv.today} mode="today" limit={8} loading={inv.loading} empty="You have not requested anything today." isBack={inv.isBack} />
          </CardContent>
        </Card>
      </div>

      <Card id="sec-outstanding" className={inv.chase > 0 ? "border-red-500/40" : "shadow-elevation-1"}>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Hourglass className={cn("h-4 w-4", inv.chase > 0 ? "text-red-500" : "text-muted-foreground")} />
            Investigations Outstanding
            {inv.out.length > 0 && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-foreground">{inv.out.length}</span>}
            {inv.chase > 0 && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">{inv.chase} to chase</span>}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <InvestigationList rows={inv.out} mode="out" limit={10} loading={inv.loading} empty="Nothing you ordered is still pending: all results are back." />
        </CardContent>
      </Card>

      {/* ── Action Inbox ─────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">

        {/* Today's Telemedicine */}
        <Card className="shadow-elevation-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Video className="h-4 w-4 text-blue-500" />
              Today's Video Consults
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {teleSessions.length === 0 ? (
              <p className="px-4 py-5 text-sm text-center text-muted-foreground">No sessions today</p>
            ) : (
              <ul className="divide-y divide-border">
                {teleSessions.slice(0, 6).map((s: any) => (
                  <li key={s.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                    <div>
                      <p className="text-xs font-medium">Patient #{s.patient_id}</p>
                      <p className="text-xs text-muted-foreground font-mono">{s.scheduled_time ?? "—"}</p>
                    </div>
                    {["scheduled","active"].includes(s.status) && (
                      <Button size="sm" variant="outline" asChild className="h-6 px-2 text-xs gap-1">
                        <a href={s.doctor_link ?? "#"} target="_blank" rel="noreferrer">
                          <Video className="h-3 w-3" /> Join
                        </a>
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Pending Consult Requests */}
        <Card className="shadow-elevation-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <FileText className="h-4 w-4 text-purple-500" />
              Specialist Consults
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {consultNotes.length === 0 ? (
              <p className="px-4 py-5 text-sm text-center text-muted-foreground">No pending consults</p>
            ) : (
              <ul className="divide-y divide-border">
                {consultNotes.slice(0, 6).map((n: any) => (
                  <li key={n.id} className="flex items-center justify-between gap-2 px-4 py-2.5 hover:bg-muted/40 transition-colors">
                    <div className="min-w-0">
                      <p className="text-xs font-medium capitalize truncate">{n.specialty ?? "Specialist"}</p>
                      <p className="text-xs text-muted-foreground">Patient #{n.patient_id}</p>
                    </div>
                    {n.patient_mrn && (
                      <Button variant="ghost" size="sm" asChild className="h-6 px-2 text-xs shrink-0 text-primary">
                        <Link to={`/hospital/patients/${n.patient_mrn}`}>PCE</Link>
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

      </div>

      {/* ── OPD Encounter Workspace panel (inline consultation) ──────────── */}
      {opdPanelEnc && opdPanelEnc.mrn && (
        <OpdEncounterPanel
          encounter={{
            id: opdPanelEnc.id,
            mrn: opdPanelEnc.mrn,
            patient_id: opdPanelEnc.patient_id,
            patient_name: opdPanelEnc.patient_name,
            queue_number: opdPanelEnc.queue_number,
            status: opdPanelEnc.status,
          }}
          initialTab={opdPanelEnc.tab}
          onClose={() => setOpdPanelEnc(null)}
        />
      )}

      {notifyTarget && (
        <NotifyPatientDialog
          open
          onOpenChange={(v) => { if (!v) setNotifyTarget(null); }}
          patientId={notifyTarget.patientId}
          patientName={notifyTarget.name}
          testName={notifyTarget.test}
        />
      )}
    </motion.div>
  );
}

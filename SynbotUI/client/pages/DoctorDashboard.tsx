import { useMemo, useState } from "react";
import { WorkspaceView } from "@/pages/StaffWorkspace";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { OpdEncounterPanel } from "@/components/opd/OpdEncounterPanel";
import { LabWorkspacePanel } from "@/components/lab/LabWorkspacePanel";
import { RadiologyWorkspacePanel } from "@/components/radiology/RadiologyWorkspacePanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Stethoscope, CalendarCheck, FlaskConical, Clock, User, ArrowRight, Loader2,
  CheckCircle2, Video, FileText, PhoneCall, Play, ScanLine, Hourglass, AlertTriangle,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { api } from "@/lib/api-client";
import { showVisitHold } from "@/lib/pay-first";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { ViewReportButton } from "@/components/reports/ResultReport";
import { NotifyPatientDialog } from "@/components/notifications/NotifyPatientDialog";
import { authClient } from "@/lib/auth-client";
import { AlertBanner } from "@/components/AlertBanner";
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
  const [labPanelOrder, setLabPanelOrder] = useState<any | null>(null);
  const [radPanelOrder, setRadPanelOrder] = useState<any | null>(null);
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
  const readyForDoctor: any[] = Array.isArray(readyData?.encounters) ? readyData.encounters : [];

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

  const { data: labData } = useQuery({
    queryKey: ["doctor-lab-pending", jwtSub],
    // Scoped to orders this doctor actually placed — otherwise this card
    // shows the whole hospital's lab queue, not "your" results.
    queryFn: () => api.hospital.lab.listOrders({ ordered_by: jwtSub || undefined }),
    enabled: !!jwtSub,
    staleTime: 60_000,
  });

  const { data: radData } = useQuery({
    queryKey: ["doctor-radiology-pending", jwtSub],
    queryFn: () => api.hospital.radiology.listOrders({ ordered_by: jwtSub || undefined }),
    enabled: !!jwtSub,
    staleTime: 60_000,
  });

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
      ["consulting", "lab_ordered", "pharmacy_dispensing"].includes(e.status),
    );
  }, [encData]);

  const resultedLabs = useMemo(() => {
    const list = Array.isArray(labData?.orders) ? labData.orders : [];
    return list.filter((o: any) => o.status === "resulted");
  }, [labData]);

  const reportedRadiology = useMemo(() => {
    const list = Array.isArray(radData?.orders) ? radData.orders : [];
    return list.filter((o: any) => o.status === "reported");
  }, [radData]);

  // Investigations this doctor ordered that have NOT come back yet — the "we
  // missed one and it didn't go for almost a year" safety net. Oldest first;
  // anything over a week is flagged to be chased.
  const OUTSTANDING_WARN_DAYS = 7;
  const ageDays = (iso?: string) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : 0);
  const outstandingInvestigations = useMemo(() => {
    const labs = (Array.isArray(labData?.orders) ? labData.orders : [])
      .filter((o: any) => !["resulted", "cancelled"].includes(o.status))
      .map((o: any) => ({ ...o, _kind: "lab" as const, _label: o.test_name, _when: o.created_at ?? o.ordered_at }));
    const scans = (Array.isArray(radData?.orders) ? radData.orders : [])
      .filter((o: any) => !["reported", "cancelled", "completed"].includes(o.status))
      .map((o: any) => ({ ...o, _kind: "scan" as const, _label: `${(o.modality ?? "").toUpperCase()}${o.body_part ? " — " + o.body_part : ""}`, _when: o.created_at ?? o.ordered_at }));
    return [...labs, ...scans]
      .map((o) => ({ ...o, _age: ageDays(o._when) }))
      .sort((a, b) => b._age - a._age);
  }, [labData, radData]);
  const overdueCount = outstandingInvestigations.filter((o) => o._age >= OUTSTANDING_WARN_DAYS).length;

  const teleSessions: any[] = Array.isArray(teleData?.sessions) ? teleData.sessions : [];
  const consultNotes: any[] = Array.isArray(consultData?.notes) ? consultData.notes : [];

  // Every one of these has its own section further down THIS page, so the tile
  // scrolls to it rather than navigating away to a different screen.
  const kpis = [
    { label: "Today's Appointments", value: todayApts.length, icon: CalendarCheck, color: "text-blue-600", anchor: "sec-appointments" },
    { label: "Active Encounters", value: activeEncounters.length, icon: Stethoscope, color: "text-green-600", anchor: "sec-encounters" },
    { label: "Lab Results to Review", value: resultedLabs.length, icon: FlaskConical, color: resultedLabs.length > 0 ? "text-red-600" : "text-slate-600", anchor: "sec-labs" },
    { label: "Image Results to Review", value: reportedRadiology.length, icon: ScanLine, color: reportedRadiology.length > 0 ? "text-red-600" : "text-slate-600", anchor: "sec-imaging" },
    { label: "Investigations Outstanding", value: outstandingInvestigations.length, icon: Hourglass, color: overdueCount > 0 ? "text-red-600" : "text-slate-600", anchor: "sec-outstanding" },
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
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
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
                    <TableHead className="w-44">Actions</TableHead>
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
                      <TableRow key={enc.id} className="hover:bg-muted/30">
                        <TableCell className="font-mono text-xs font-bold text-primary">
                          {enc.queue_number ?? String(enc.id).slice(0, 6)}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <span className="text-sm font-medium">
                              {enc.patient_name ?? <span className="text-muted-foreground italic text-xs">Unknown</span>}
                            </span>
                            {enc.mrn && <span className="font-mono text-xs text-muted-foreground">{enc.mrn}</span>}
                          </div>
                        </TableCell>
                        <TableCell className="hidden md:table-cell text-xs text-muted-foreground max-w-[160px] truncate">
                          {enc.chief_complaint ?? "—"}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          <Clock className="inline h-3 w-3 mr-1" />{wait}
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-1.5">
                            <Button size="sm" variant="outline"
                              className="h-7 px-2 text-xs gap-1 border-cyan-500/40 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-500/10"
                              onClick={() => callMut.mutate(enc)}
                              disabled={callMut.isPending}>
                              <PhoneCall className="h-3 w-3" /> Call
                            </Button>
                            <Button size="sm"
                              className="h-7 px-2 text-xs gap-1 bg-blue-600 hover:bg-blue-700"
                              onClick={() => consultMut.mutate(enc)}
                              disabled={consultMut.isPending}>
                              {consultMut.isPending
                                ? <Loader2 className="h-3 w-3 animate-spin" />
                                : <Play className="h-3 w-3" />}
                              Begin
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
            <Button variant="ghost" size="sm" asChild className="h-7 text-xs gap-1">
              <Link to="/hospital/appointments">
                View all <ArrowRight className="h-3 w-3" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="p-0">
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
                    <TableRow key={enc.id}>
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
                            onClick={() => setOpdPanelEnc(enc)}>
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

      {/* ── Outstanding investigations (ordered, not yet back) ──────────────── */}
      <Card id="sec-outstanding" className={overdueCount > 0 ? "border-red-500/40" : "shadow-elevation-1"}>
        <CardHeader className="pb-2 flex flex-row items-center justify-between">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Hourglass className={cn("h-4 w-4", overdueCount > 0 ? "text-red-500" : "text-muted-foreground")} />
            Investigations Outstanding
            {outstandingInvestigations.length > 0 && (
              <span className="rounded-full bg-muted text-foreground text-xs font-semibold px-2 py-0.5">
                {outstandingInvestigations.length}
              </span>
            )}
            {overdueCount > 0 && (
              <span className="rounded-full bg-red-100 text-red-700 text-xs font-semibold px-2 py-0.5">
                {overdueCount} to chase
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {outstandingInvestigations.length === 0 ? (
            <p className="px-4 py-5 text-sm text-center text-muted-foreground">Nothing you ordered is still pending — all results are back.</p>
          ) : (
            <ul className="divide-y divide-border">
              {outstandingInvestigations.slice(0, 10).map((o: any) => {
                const overdue = o._age >= OUTSTANDING_WARN_DAYS;
                return (
                  <li key={`${o._kind}-${o.id}`}
                    className="flex items-center justify-between gap-2 px-4 py-2.5 hover:bg-muted/40 transition-colors cursor-pointer"
                    onClick={() => (o._kind === "lab" ? setLabPanelOrder(o) : setRadPanelOrder(o))}>
                    <div className="min-w-0">
                      <p className="text-xs font-medium truncate">
                        {o._kind === "lab" ? <FlaskConical className="inline h-3 w-3 mr-1 text-muted-foreground" /> : <ScanLine className="inline h-3 w-3 mr-1 text-muted-foreground" />}
                        {o._label || (o._kind === "lab" ? "Lab test" : "Imaging")}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {o.patient_name ?? `Patient #${o.patient_id}`} · {String(o.status ?? "").replace(/_/g, " ")}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className={cn("flex items-center gap-1 text-xs tabular-nums", overdue ? "font-semibold text-red-600" : "text-muted-foreground")}>
                        {overdue && <AlertTriangle className="h-3 w-3" />}
                        {o._age === 0 ? "today" : `${o._age}d`}
                      </span>
                      {o.patient_mrn && (
                        <Button variant="ghost" size="sm" asChild className="h-6 px-2 text-xs shrink-0 text-primary" onClick={(e) => e.stopPropagation()}>
                          <Link to={`/hospital/patients/${o.patient_mrn}`}>PCE</Link>
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* ── Action Inbox ─────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-4">

        {/* Lab Results to Review */}
        <Card id="sec-labs" className="shadow-elevation-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <CheckCircle2 className={cn("h-4 w-4", resultedLabs.length > 0 ? "text-red-500" : "text-muted-foreground")} />
              Lab Results to Review
              {resultedLabs.length > 0 && (
                <span className="ml-auto rounded-full bg-red-100 text-red-700 text-xs font-semibold px-2 py-0.5">{resultedLabs.length}</span>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {resultedLabs.length === 0 ? (
              <p className="px-4 py-5 text-sm text-center text-muted-foreground">No new results</p>
            ) : (
              <ul className="divide-y divide-border">
                {resultedLabs.slice(0, 8).map((o: any) => (
                  <li key={o.id} className="flex items-center justify-between gap-2 px-4 py-2.5 hover:bg-muted/40 transition-colors cursor-pointer"
                    onClick={() => setLabPanelOrder(o)}>
                    <div className="min-w-0">
                      <p className="text-xs font-medium truncate">{o.test_name}</p>
                      <p className="text-xs text-muted-foreground">Patient #{o.patient_id} · {o.result_summary ?? "—"}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <ViewReportButton kind="lab" orderIds={[o.id]} label="Report" variant="ghost" className="h-6 px-2 text-xs" />
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs shrink-0 text-primary"
                        title="Text / email the patient that this result is ready"
                        onClick={e => { e.stopPropagation(); setNotifyTarget({ patientId: o.patient_id, name: o.patient_name, test: o.test_name }); }}>
                        Notify
                      </Button>
                      {o.patient_mrn && (
                      <Button variant="ghost" size="sm" asChild className="h-6 px-2 text-xs shrink-0 text-primary"
                        onClick={e => e.stopPropagation()}>
                        <Link to={`/hospital/patients/${o.patient_mrn}`}>PCE</Link>
                      </Button>
                    )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Imaging Reports to Review */}
        <Card id="sec-imaging" className="shadow-elevation-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <ScanLine className={cn("h-4 w-4", reportedRadiology.length > 0 ? "text-red-500" : "text-muted-foreground")} />
              Imaging Reports to Review
              {reportedRadiology.length > 0 && (
                <span className="ml-auto rounded-full bg-red-100 text-red-700 text-xs font-semibold px-2 py-0.5">{reportedRadiology.length}</span>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {reportedRadiology.length === 0 ? (
              <p className="px-4 py-5 text-sm text-center text-muted-foreground">No new reports</p>
            ) : (
              <ul className="divide-y divide-border">
                {reportedRadiology.slice(0, 8).map((o: any) => (
                  <li key={o.id} className="flex items-center justify-between gap-2 px-4 py-2.5 hover:bg-muted/40 transition-colors cursor-pointer"
                    onClick={() => setRadPanelOrder(o)}>
                    <div className="min-w-0">
                      <p className="text-xs font-medium truncate">{o.modality?.toUpperCase()} {o.body_part ? `— ${o.body_part}` : ""}</p>
                      {/* Name + patient only — the full report/impression opens when the row is clicked, like the lab card. */}
                      <p className="text-xs text-muted-foreground truncate">{o.patient_name ?? `Patient #${o.patient_id}`}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <ViewReportButton kind="scan" orderIds={[o.id]} label="Report" variant="ghost" className="h-6 px-2 text-xs" />
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs shrink-0 text-primary"
                        title="Text / email the patient that this report is ready"
                        onClick={e => { e.stopPropagation(); setNotifyTarget({ patientId: o.patient_id, name: o.patient_name, test: `${(o.modality ?? "").toUpperCase()}${o.body_part ? " " + o.body_part : ""}`.trim() }); }}>
                        Notify
                      </Button>
                    {o.patient_mrn && (
                      <Button variant="ghost" size="sm" asChild className="h-6 px-2 text-xs shrink-0 text-primary"
                        onClick={e => e.stopPropagation()}>
                        <Link to={`/hospital/patients/${o.patient_mrn}`}>PCE</Link>
                      </Button>
                    )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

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
          onClose={() => setOpdPanelEnc(null)}
        />
      )}

      {/* ── Lab Workspace panel (inline order lifecycle) ──────────────────── */}
      {labPanelOrder && (
        <LabWorkspacePanel order={labPanelOrder} onClose={() => setLabPanelOrder(null)} />
      )}

      {radPanelOrder && (
        <RadiologyWorkspacePanel order={radPanelOrder} onClose={() => setRadPanelOrder(null)} />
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

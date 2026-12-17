import { useEffect, useState, useMemo } from "react";
import { PANEL_WIDTH } from "@/components/shared/panel-shared";
import { useAuth } from "@/components/AuthProvider";
import { BookAppointmentDialog } from "@/components/appointments/BookAppointmentDialog";
import { ClinicHours } from "@/components/appointments/ClinicHours";
import { DoctorsRota } from "@/components/appointments/DoctorsRota";
import { arrivedMessage } from "@/components/appointments/BookedToday";
import { dayLabel, isoDay } from "@/components/appointments/days";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  CalendarDays, Clock, RefreshCw, Loader2, CheckCircle2,
  UserCheck, UserX, XCircle, CalendarPlus, List, LayoutGrid,
  ChevronLeft, ChevronRight, Stethoscope, MapPin,
  Phone, Mail, ExternalLink, ShieldCheck, History, Receipt,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "@/lib/api-client";
import { useToast } from "@/hooks/use-toast";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { AlertBanner } from "@/components/AlertBanner";

// ─── Types ────────────────────────────────────────────────────────────────────
interface Appointment {
  id: string;
  patient_id?: string;
  patient_name?: string;
  patient_mrn?: string;
  /** what the server actually sends (appointments._enrich) */
  mrn?: string;
  patient_phone?: string;
  patient_email?: string;
  patient?: { hmo_provider?: string; hmo_id?: string } | null;
  slot_date?: string;
  booked_at?: string;
  reason?: string;
  slot_id?: string;
  appointment_type?: string;
  status?: string;
  ui_status?: string;
  notes?: string;
  slot?: {
    date?: string;
    start_time?: string;
    end_time?: string;
    provider_name?: string;
    department?: string;
  };
}

const APT_STATUS_COLORS: Record<string, string> = {
  scheduled:  "bg-blue-500/20 text-blue-700 dark:text-blue-400 border-blue-500/30",
  arrived:    "bg-yellow-500/20 text-yellow-700 dark:text-yellow-400 border-yellow-500/30",
  completed:  "bg-green-500/20 text-green-700 dark:text-green-400 border-green-500/30",
  cancelled:  "bg-slate-500/20 text-slate-700 dark:text-slate-300 border-slate-500/30",
  no_show:    "bg-red-500/20 text-red-700 dark:text-red-400 border-red-500/30",
};

const APT_BLOCK_COLORS: Record<string, string> = {
  scheduled:  "border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/15",
  arrived:    "border-yellow-500/40 bg-yellow-500/10 hover:bg-yellow-500/15",
  completed:  "border-green-500/40 bg-green-500/10 hover:bg-green-500/15",
  cancelled:  "border-slate-500/30 bg-slate-500/5 opacity-50",
  no_show:    "border-red-500/30 bg-red-500/5 opacity-60",
};

function AptBadge({ status }: { status?: string }) {
  const s = status === "booked" || status === "confirmed" ? "scheduled" : (status ?? "scheduled");
  const cls = APT_STATUS_COLORS[s] ?? APT_STATUS_COLORS.scheduled;
  return <Badge variant="outline" className={cn("text-xs capitalize", cls)}>{s.replace(/_/g, " ")}</Badge>;
}

function normalizeStatus(s?: string) {
  if (s === "booked" || s === "confirmed") return "scheduled";
  return s ?? "scheduled";
}

// ─── Week helpers ──────────────────────────────────────────────────────────────
function getMondayOf(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(date: Date, n: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

const toISO = isoDay;

const WEEK_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// ─── Constants ─────────────────────────────────────────────────────────────────
const today = isoDay(new Date());
// Same rule as the server (routers/appointments._doctor_scope): a doctor sees the appointments booked
// to them; the desk, nurses, operations and management run the whole book.
const DIARY_ROLES = ["admin", "management", "receptionist", "ops", "nurse"];

// ─── Component ────────────────────────────────────────────────────────────────
export default function HospitalAppointments() {
  const { roles } = useAuth();
  const personal = roles.includes("doctor") && !roles.some((r) => DIARY_ROLES.includes(r));
  const qc = useQueryClient();
  const { toast } = useToast();

  const [tab, setTab] = useState(() => (window.location.hash.match(/tab=(hours|rota)/)?.[1] ?? "today"));
  const [viewMode, setViewMode] = useState<"list" | "calendar" | "day">("list");
  const [dayView, setDayView]             = useState(today);
  const [dateFilter, setDateFilter]       = useState(today);
  const [weekStart, setWeekStart]         = useState(() => getMondayOf(new Date()));
  const [bookOpen, setBookOpen]           = useState(false);
  const [cancelOpen, setCancelOpen]       = useState(false);
  const [detailOpen, setDetailOpen]       = useState(false);
  const navigate = useNavigate();
  const [cancelReason, setCancelReason]   = useState("");
  const [activeApt, setActiveApt]         = useState<Appointment | null>(null);
  // The open patient's other appointments - history and what is still to come.
  const patientHistoryQ = useQuery({
    queryKey: ["appointments-patient", activeApt?.patient_id],
    queryFn: () => api.hospital.appointments.list({ patient_id: Number(activeApt!.patient_id), limit: 20 }),
    enabled: detailOpen && !!activeApt?.patient_id,
  });

  // Week end date
  const weekEnd = addDays(weekStart, 6);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  // List view query — a single day looked "empty" every time the next
  // booked appointment (e.g. a follow-up) fell on any day but today, even
  // though it was booked correctly. Defaults to a 30-day forward window from
  // the picked date so upcoming appointments actually show up here without
  // the user having to already know which day to jump to.
  const dateFilterTo = toISO(addDays(new Date(dateFilter + "T00:00:00"), 30));
  const { data: aptData, isLoading: aptLoading, refetch: refetchApts, isFetching: aptFetching } = useQuery({
    queryKey: ["appointments", dateFilter, dateFilterTo],
    queryFn: () => api.hospital.appointments.list({ date: dateFilter, date_to: dateFilterTo }),
    staleTime: 30_000,
    enabled: viewMode === "list" || tab !== "today",
  });
  const appointments: Appointment[] = Array.isArray(aptData?.appointments) ? aptData.appointments : Array.isArray(aptData) ? aptData : [];

  // Calendar view query (full week)
  const { data: calData, isLoading: calLoading, refetch: refetchCal } = useQuery({
    queryKey: ["appointments-calendar", toISO(weekStart), toISO(weekEnd)],
    queryFn: () => api.hospital.appointments.calendar({
      date_from: toISO(weekStart),
      date_to: toISO(weekEnd),
    }),
    staleTime: 30_000,
    enabled: viewMode === "calendar",
  });
  const calApts: Appointment[] = Array.isArray(calData?.appointments) ? calData.appointments : [];

  // Group calendar appointments by date
  const aptsByDay = useMemo(() => {
    const map: Record<string, Appointment[]> = {};
    for (const apt of calApts) {
      const date = apt.slot?.date ?? "";
      if (!map[date]) map[date] = [];
      map[date].push(apt);
    }
    // Sort each day's appointments by start_time
    for (const date in map) {
      map[date].sort((a, b) => (a.slot?.start_time ?? "") < (b.slot?.start_time ?? "") ? -1 : 1);
    }
    return map;
  }, [calApts]);

  // Day view query
  const { data: dayData, isLoading: dayLoading } = useQuery({
    queryKey: ["appointments-day", dayView],
    queryFn: () => api.hospital.appointments.calendar({ date_from: dayView, date_to: dayView }),
    enabled: viewMode === "day",
    staleTime: 30_000,
  });
  const dayApts: Appointment[] = Array.isArray(dayData?.appointments) ? dayData.appointments : [];
  const dayAptsSorted = [...dayApts].sort((a, b) =>
    (a.slot?.start_time ?? "").localeCompare(b.slot?.start_time ?? ""),
  );

  // Counts — safe to compute client-side here (unlike Billing's equivalent
  // bug): `appointments` comes from a date-only query with no status filter,
  // so it always contains every status for the day already.
  const scheduled = appointments.filter(a => ["scheduled", "booked", "confirmed"].includes(a.status ?? "")).length;
  const arrived   = appointments.filter(a => a.status === "arrived").length;
  const completed = appointments.filter(a => a.status === "completed").length;
  const noShow    = appointments.filter(a => a.status === "no_show").length;

  // The Calendar page (CalendarTaskManager.tsx) keeps its own separate React
  // Query cache ("sched-appointments") for the same underlying appointment
  // data — a change made here left the Calendar showing stale data until its
  // own staleTime expired, since the two pages never shared a query key.
  // Invalidate both sets so either page reflects changes made on the other.
  const invalidateAppts = () => {
    void qc.invalidateQueries({ queryKey: ["appointments"] });
    void qc.invalidateQueries({ queryKey: ["appointments-day"] });
    void qc.invalidateQueries({ queryKey: ["appointments-calendar"] });
    void qc.invalidateQueries({ queryKey: ["sched-appointments"] });
  };

  // An appointment booked/arrived/completed/cancelled anywhere else in the
  // app (Calendar, patient profile, the queue on discharge) used to only
  // show up here after a manual refresh — nothing pushed a live update to
  // this page at all.
  useRealtimeChannel("appointment_updates", () => {
    invalidateAppts();
  });

  // Mutations
  const arriveMut = useMutation({
    mutationFn: (apt: Appointment) => api.hospital.appointments.arrive(apt.id),
    onSuccess: (data: any) => {
      toast({ title: "Patient checked in", description: arrivedMessage(data) });
      invalidateAppts();
      void qc.invalidateQueries({ queryKey: ["clinical-queue"] });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const completeMut = useMutation({
    mutationFn: (apt: Appointment) => api.hospital.appointments.complete(apt.id),
    onSuccess: () => {
      toast({ title: "Appointment completed" });
      invalidateAppts();
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const cancelMut = useMutation({
    mutationFn: () => activeApt ? api.hospital.appointments.cancel(activeApt.id, { reason: cancelReason }) : Promise.reject(),
    onSuccess: () => {
      toast({ title: "Appointment cancelled" });
      setCancelOpen(false);
      setCancelReason("");
      setDetailOpen(false);
      invalidateAppts();
      void qc.invalidateQueries({ queryKey: ["appointment-slots"] });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const noShowMut = useMutation({
    mutationFn: (apt: Appointment) => api.hospital.appointments.noShow(apt.id),
    onSuccess: () => {
      toast({ title: "Marked as no-show" });
      setDetailOpen(false);
      invalidateAppts();
      void qc.invalidateQueries({ queryKey: ["appointment-slots"] });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const openDetail = (apt: Appointment) => {
    setActiveApt(apt);
    setDetailOpen(true);
  };

  // ?id= opens that very appointment (from the hospital calendar)
  const [params, setParams] = useSearchParams();
  const wantedId = params.get("id");
  useEffect(() => {
    if (!wantedId) return;
    api.hospital.appointments.one(wantedId)
      .then((r) => {
        openDetail(r.appointment);
        if (r.appointment?.slot_date) { setDateFilter(String(r.appointment.slot_date).slice(0, 10)); setDayView(String(r.appointment.slot_date).slice(0, 10)); }
      })
      .catch((e: any) => toast({ title: "That appointment did not open", description: e?.message, variant: "destructive" }))
      .finally(() => { const p = new URLSearchParams(params); p.delete("id"); setParams(p, { replace: true }); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedId]);

  const handleRefresh = () => {
    void refetchApts();
    void refetchCal();
  };

  return (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      <AlertBanner />
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{personal ? "My appointments" : "Appointments"}</h1>
          <p className="text-sm text-muted-foreground">
            {personal ? "Patients booked to see you. The whole hospital's diary is on the Hospital Calendar."
              : "Every doctor's appointments - book, check in and manage them"}
          </p>
        </div>
        <div className="flex gap-2">
          <ShowMeHow only={["clinic-hours"]} />
          <Button variant="outline" size="sm" onClick={handleRefresh} disabled={aptFetching || calLoading} className="gap-2">
            <RefreshCw className={cn("h-3.5 w-3.5", (aptFetching || calLoading) && "animate-spin")} /> Refresh
          </Button>
          <Button size="sm" onClick={() => setBookOpen(true)} className="gap-2" data-tour-id="appointments-book">
            <CalendarPlus className="h-3.5 w-3.5" /> Book
          </Button>
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: "Scheduled",  value: scheduled,  icon: <Clock className="h-4 w-4" />,        color: "text-blue-400"  },
          { label: "Arrived",    value: arrived,    icon: <UserCheck className="h-4 w-4" />,     color: "text-yellow-400" },
          { label: "Completed",  value: completed,  icon: <CheckCircle2 className="h-4 w-4" />, color: "text-green-400" },
          { label: "No Show",    value: noShow,     icon: <XCircle className="h-4 w-4" />,       color: "text-red-400" },
        ].map(k => (
          <Card key={k.label}>
            <CardContent className="pt-5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground">{k.label}</p>
                  <p className="text-2xl font-bold">{k.value}</p>
                </div>
                <span className={k.color}>{k.icon}</span>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="today">Appointments</TabsTrigger>
          <TabsTrigger value="rota" data-tour-id="appointments-rota">Doctors' rota</TabsTrigger>
          <TabsTrigger value="hours" data-tour-id="appointments-hours">{personal ? "My clinic hours" : "Doctors' clinic hours"}</TabsTrigger>
        </TabsList>

        {/* Appointments tab */}
        <TabsContent value="today" className="space-y-4">
          {/* View toggle + date controls */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            {viewMode === "list" ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Label className="shrink-0 text-sm">From</Label>
                <Input type="date" value={dateFilter} onChange={e => setDateFilter(e.target.value)} className="w-44" />
                <span className="text-xs text-muted-foreground">Showing next 30 days</span>
              </div>
            ) : viewMode === "day" ? (
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" className="h-8 w-8 p-0"
                  onClick={() => setDayView(d => toISO(addDays(new Date(d + "T00:00:00"), -1)))}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Input type="date" value={dayView} onChange={e => setDayView(e.target.value)} className="w-40 text-sm" />
                <Button variant="outline" size="sm" className="h-8 w-8 p-0"
                  onClick={() => setDayView(d => toISO(addDays(new Date(d + "T00:00:00"), 1)))}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="sm" className="text-xs"
                  onClick={() => setDayView(today)}>
                  Today
                </Button>
              </div>
            ) : (
              /* Week navigation */
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" className="h-8 w-8 p-0"
                  onClick={() => setWeekStart(w => addDays(w, -7))}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-sm font-medium w-44 text-center">
                  {toISO(weekStart)} — {toISO(weekEnd)}
                </span>
                <Button variant="outline" size="sm" className="h-8 w-8 p-0"
                  onClick={() => setWeekStart(w => addDays(w, 7))}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="sm" className="text-xs"
                  onClick={() => setWeekStart(getMondayOf(new Date()))}>
                  Today
                </Button>
              </div>
            )}

            {/* List / Day / Calendar toggle */}
            <div className="flex rounded-lg border border-border p-0.5 gap-0.5">
              <Button
                variant={viewMode === "list" ? "secondary" : "ghost"}
                size="sm" className="h-7 gap-1.5 px-2 text-xs"
                onClick={() => setViewMode("list")}
              >
                <List className="h-3.5 w-3.5" /> List
              </Button>
              <Button
                variant={viewMode === "day" ? "secondary" : "ghost"}
                size="sm" className="h-7 gap-1.5 px-2 text-xs"
                onClick={() => setViewMode("day")}
              >
                <CalendarDays className="h-3.5 w-3.5" /> Day
              </Button>
              <Button
                variant={viewMode === "calendar" ? "secondary" : "ghost"}
                size="sm" className="h-7 gap-1.5 px-2 text-xs"
                onClick={() => setViewMode("calendar")}
              >
                <LayoutGrid className="h-3.5 w-3.5" /> Calendar
              </Button>
            </div>
          </div>

          {/* ── LIST VIEW ─────────────────────────────────────────────── */}
          {viewMode === "list" && (
            <Card>
              <CardContent className="p-0">
                {aptLoading ? (
                  <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>When</TableHead>
                        <TableHead>Patient</TableHead>
                        <TableHead>Doctor</TableHead>
                        <TableHead>Department</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {appointments.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                            <CalendarDays className="mx-auto mb-2 h-6 w-6 opacity-30" />No appointments from {dateFilter} to {dateFilterTo}
                          </TableCell>
                        </TableRow>
                      ) : appointments.map(apt => (
                        <TableRow key={apt.id} className="cursor-pointer hover:bg-muted/30"
                          onClick={() => openDetail(apt)}>
                          <TableCell className="whitespace-nowrap text-xs">{apt.slot_date ? `${dayLabel(apt.slot_date)} ` : ""}<span className="font-mono">{apt.slot?.start_time?.slice(0, 5) ?? "—"}</span></TableCell>
                          <TableCell className="text-sm"><span className="font-medium">{apt.patient_name ?? apt.mrn ?? apt.patient_mrn ?? (apt.patient_id != null ? `#${apt.patient_id}` : "—")}</span>
                            {apt.patient_name && (apt.mrn ?? apt.patient_mrn) && <span className="block font-mono text-[11px] text-muted-foreground">{apt.mrn ?? apt.patient_mrn}</span>}</TableCell>
                          <TableCell className="text-sm">{apt.slot?.provider_name ?? "—"}</TableCell>
                          <TableCell className="text-xs">{apt.slot?.department ?? "—"}</TableCell>
                          <TableCell className="capitalize text-xs">{apt.appointment_type?.replace(/_/g, " ") ?? "—"}</TableCell>
                          <TableCell><AptBadge status={apt.ui_status ?? apt.status} /></TableCell>
                          <TableCell onClick={e => e.stopPropagation()}>
                            <div className="flex gap-1">
                              {["scheduled", "booked", "confirmed"].includes(apt.status ?? "") && (
                                <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1"
                                  onClick={() => arriveMut.mutate(apt)} disabled={arriveMut.isPending}>
                                  <UserCheck className="h-3 w-3" /> Check in
                                </Button>
                              )}
                              {apt.status === "arrived" && (
                                <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1 border-green-500/40 text-green-700 dark:text-green-400 hover:bg-green-500/10"
                                  onClick={() => completeMut.mutate(apt)} disabled={completeMut.isPending}>
                                  <CheckCircle2 className="h-3 w-3" /> Complete
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          )}

          {/* ── DAY VIEW ──────────────────────────────────────────────── */}
          {viewMode === "day" && (
            <Card>
              <CardContent className="p-0">
                {dayLoading ? (
                  <div className="flex justify-center py-16">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : dayAptsSorted.length === 0 ? (
                  <p className="py-12 text-center text-sm text-muted-foreground">
                    No appointments on {dayView}
                  </p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Time</TableHead>
                        <TableHead>Patient</TableHead>
                        <TableHead>Provider</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {dayAptsSorted.map(apt => {
                        const ns = normalizeStatus(apt.status ?? apt.ui_status);
                        return (
                          <TableRow
                            key={apt.id}
                            className="cursor-pointer hover:bg-muted/40"
                            onClick={() => openDetail(apt)}
                          >
                            <TableCell className="font-mono text-xs">
                              {apt.slot?.start_time?.slice(0, 5) ?? "—"}
                              {apt.slot?.end_time ? ` – ${apt.slot.end_time.slice(0, 5)}` : ""}
                            </TableCell>
                            <TableCell className="text-sm font-medium">
                              {apt.patient_name ?? apt.patient_mrn ?? `#${apt.patient_id}`}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {apt.slot?.provider_name ?? "—"}
                            </TableCell>
                            <TableCell className="text-xs capitalize">{apt.appointment_type?.replace(/_/g, " ") ?? "—"}</TableCell>
                            <TableCell>
                              <Badge className={cn("text-xs capitalize", APT_STATUS_COLORS[ns] ?? "")}>
                                {ns.replace(/_/g, " ")}
                              </Badge>
                            </TableCell>
                            <TableCell onClick={e => e.stopPropagation()}>
                              <div className="flex gap-1">
                                {ns === "scheduled" && (
                                  <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1"
                                    onClick={() => arriveMut.mutate(apt)} disabled={arriveMut.isPending}>
                                    <UserCheck className="h-3 w-3" /> Check in
                                  </Button>
                                )}
                                {ns === "arrived" && (
                                  <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1"
                                    onClick={() => completeMut.mutate(apt)} disabled={completeMut.isPending}>
                                    <CheckCircle2 className="h-3 w-3" /> Complete
                                  </Button>
                                )}
                                {(ns === "scheduled" || ns === "arrived") && (
                                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-destructive"
                                    onClick={() => { setActiveApt(apt); setCancelOpen(true); }}>
                                    <XCircle className="h-3 w-3" />
                                  </Button>
                                )}
                                {(ns === "scheduled" || ns === "arrived") && (
                                  <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-orange-500 hover:text-orange-600"
                                    onClick={() => noShowMut.mutate(apt)} disabled={noShowMut.isPending}
                                    title="Mark No Show">
                                    <UserX className="h-3 w-3" />
                                  </Button>
                                )}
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

          {/* ── CALENDAR VIEW ─────────────────────────────────────────── */}
          {viewMode === "calendar" && (
            <div className="rounded-xl border border-border/60">
              {calLoading ? (
                <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-7">
                  {/* Day headers */}
                  {weekDays.map((day, i) => {
                    const iso = toISO(day);
                    const isToday = iso === today;
                    return (
                      <div key={iso}
                        className={cn(
                          "hidden border-b border-border/60 px-2 py-3 text-center text-xs font-medium lg:block",
                          i < 6 && "border-r border-border/40",
                          isToday && "bg-primary/5",
                        )}>
                        <p className="text-muted-foreground">{WEEK_DAYS[i]}</p>
                        <p className={cn("text-lg font-bold mt-0.5", isToday && "text-primary")}>
                          {day.getDate()}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {day.toLocaleDateString("en-NG", { month: "short" })}
                        </p>
                      </div>
                    );
                  })}

                  {/* Day cells */}
                  {weekDays.map((day, i) => {
                    const iso = toISO(day);
                    const dayApts = aptsByDay[iso] ?? [];
                    const isToday = iso === today;
                    return (
                      <div key={iso}
                        className={cn(
                          "min-w-0 space-y-1 p-1.5 max-lg:border-b lg:min-h-[160px]",
                          i < 6 && "border-border/40 lg:border-r",
                          isToday && "bg-primary/5",
                        )}>
                        <p className={cn("text-sm font-semibold lg:hidden", isToday && "text-primary")}>{day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" })}</p>
                        {dayApts.length === 0 ? (
                          <p className="lg:py-4 lg:text-center text-xs text-muted-foreground/40">—</p>
                        ) : dayApts.map(apt => {
                          const ns = normalizeStatus(apt.ui_status ?? apt.status);
                          const blockCls = APT_BLOCK_COLORS[ns] ?? APT_BLOCK_COLORS.scheduled;
                          return (
                            <button
                              key={apt.id}
                              onClick={() => openDetail(apt)}
                              className={cn(
                                "w-full rounded-md border px-2 py-1.5 text-left transition-colors text-xs leading-tight",
                                blockCls,
                              )}
                            >
                              <p className="truncate font-semibold">{apt.slot?.start_time?.slice(0, 5) ?? "—"} {apt.patient_name ?? ""}</p>
                              <p className="truncate text-muted-foreground">{apt.slot?.provider_name ?? "—"}</p>
                              <p className="truncate capitalize opacity-70">{apt.appointment_type?.replace(/_/g, " ") ?? ""}</p>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </TabsContent>

        {/* When each doctor can be booked */}
        <TabsContent value="rota" className="pt-4"><DoctorsRota /></TabsContent>
        <TabsContent value="hours" className="pt-4"><ClinicHours own={personal} /></TabsContent>
      </Tabs>

      {/* ── Appointment Detail Sheet ──────────────────────────────────── */}
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <SheetContent className={cn(PANEL_WIDTH.narrow, "space-y-4 overflow-y-auto")}>
          <SheetHeader>
            <SheetTitle>Appointment Details</SheetTitle>
          </SheetHeader>
          {activeApt && (() => {
            const mrn = activeApt.mrn ?? activeApt.patient_mrn;
            const others = ((patientHistoryQ.data?.appointments ?? []) as Appointment[])
              .filter((a) => String(a.id) !== String(activeApt.id));
            return (
            <>
              {/* The patient: who they are, how to reach them, who pays, and where to go next. */}
              <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
                <div>
                  <p className="text-base font-semibold leading-tight">{activeApt.patient_name ?? "Unknown patient"}</p>
                  <p className="font-mono text-xs text-muted-foreground">{mrn ?? `#${activeApt.patient_id ?? "—"}`}</p>
                </div>
                <div className="space-y-1 text-sm">
                  {activeApt.patient_phone && (
                    <a href={`tel:${activeApt.patient_phone}`} className="flex items-center gap-2 text-muted-foreground hover:text-foreground">
                      <Phone className="h-3.5 w-3.5 shrink-0" /> {activeApt.patient_phone}
                    </a>
                  )}
                  {activeApt.patient_email && (
                    <a href={`mailto:${activeApt.patient_email}`} className="flex items-center gap-2 text-muted-foreground hover:text-foreground truncate">
                      <Mail className="h-3.5 w-3.5 shrink-0" /> {activeApt.patient_email}
                    </a>
                  )}
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    {activeApt.patient?.hmo_provider ? `HMO: ${activeApt.patient.hmo_provider}` : "Private (self-pay)"}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Button size="sm" variant="outline" className="gap-1.5" disabled={!mrn}
                    onClick={() => { if (mrn) { navigate(`/hospital/patients/${mrn}`); setDetailOpen(false); } }}>
                    <ExternalLink className="h-3.5 w-3.5" /> Patient record
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5" disabled={!activeApt.patient_id}
                    onClick={() => { navigate(`/hospital/billing?patient_id=${activeApt.patient_id}`); setDetailOpen(false); }}>
                    <Receipt className="h-3.5 w-3.5" /> Bills
                  </Button>
                </div>
              </div>

              {/* This appointment */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <AptBadge status={activeApt.ui_status ?? activeApt.status} />
                  <span className="text-xs text-muted-foreground capitalize">
                    {(activeApt.appointment_type ?? activeApt.reason)?.replace(/_/g, " ")}
                  </span>
                </div>
                <div className="space-y-1.5 text-sm">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <CalendarDays className="h-3.5 w-3.5 shrink-0" />
                    {activeApt.slot_date ?? activeApt.slot?.date ?? "—"}
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Clock className="h-3.5 w-3.5 shrink-0" />
                    {activeApt.slot?.start_time ?? "—"}
                    {activeApt.slot?.end_time && ` – ${activeApt.slot.end_time}`}
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Stethoscope className="h-3.5 w-3.5 shrink-0" />
                    {activeApt.slot?.provider_name ?? "—"}
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <MapPin className="h-3.5 w-3.5 shrink-0" />
                    {activeApt.slot?.department ?? "—"}
                  </div>
                  {activeApt.booked_at && (
                    <p className="text-xs text-muted-foreground">Booked {new Date(activeApt.booked_at).toLocaleString("en-GB")}</p>
                  )}
                  {activeApt.notes && (
                    <p className="text-xs text-muted-foreground border-t border-border/50 pt-2 mt-2">{activeApt.notes}</p>
                  )}
                </div>
              </div>

              {/* Their other appointments */}
              <div className="space-y-1.5">
                <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <History className="h-3.5 w-3.5" /> Other appointments
                </p>
                {patientHistoryQ.isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                ) : others.length === 0 ? (
                  <p className="text-xs text-muted-foreground">None on record.</p>
                ) : (
                  <ul className="max-h-48 space-y-1 overflow-y-auto pr-1">
                    {others.slice(0, 12).map((a) => (
                      <li key={a.id} className="flex items-center justify-between gap-2 rounded border px-2 py-1 text-xs">
                        <span className="min-w-0 truncate">
                          {a.slot_date ?? "—"} {a.slot?.start_time ? `· ${String(a.slot.start_time).slice(0, 5)}` : ""} · {a.slot?.provider_name ?? "—"}
                        </span>
                        <AptBadge status={a.ui_status ?? a.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <Separator />

              <div className="space-y-2">
                {["scheduled", "booked", "confirmed"].includes(activeApt.status ?? "") && (
                  <Button className="w-full gap-2" size="sm"
                    onClick={() => { arriveMut.mutate(activeApt); setDetailOpen(false); }}
                    disabled={arriveMut.isPending}>
                    <UserCheck className="h-3.5 w-3.5" /> Check in
                  </Button>
                )}
                {activeApt.status === "arrived" && (
                  <Button className="w-full gap-2 border-green-500/40 text-green-700 dark:text-green-400 hover:bg-green-500/10"
                    variant="outline" size="sm"
                    onClick={() => { completeMut.mutate(activeApt); setDetailOpen(false); }}
                    disabled={completeMut.isPending}>
                    <CheckCircle2 className="h-3.5 w-3.5" /> Complete
                  </Button>
                )}
                {["scheduled", "booked", "confirmed", "arrived"].includes(activeApt.status ?? "") && (
                  <Button variant="outline" size="sm"
                    className="w-full gap-2 border-orange-500/30 text-orange-700 dark:text-orange-400 hover:bg-orange-500/10"
                    disabled={noShowMut.isPending}
                    onClick={() => { noShowMut.mutate(activeApt); }}>
                    <UserX className="h-3.5 w-3.5" /> Mark No Show
                  </Button>
                )}
                {["scheduled", "booked", "confirmed", "arrived"].includes(activeApt.status ?? "") && (
                  <Button variant="outline" size="sm"
                    className="w-full gap-2 border-red-500/30 text-red-700 dark:text-red-400 hover:bg-red-500/10"
                    onClick={() => { setCancelOpen(true); }}>
                    <XCircle className="h-3.5 w-3.5" /> Cancel Appointment
                  </Button>
                )}
              </div>
            </>
            );
          })()}
        </SheetContent>
      </Sheet>

      <BookAppointmentDialog open={bookOpen} onOpenChange={setBookOpen} />

      {/* ── Cancel Appointment Dialog ──────────────────────────────────── */}
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Cancel Appointment</DialogTitle>
            <DialogDescription>Appointment {String(activeApt?.id ?? "").slice(0, 8)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label>Reason</Label>
              <Textarea value={cancelReason} onChange={e => setCancelReason(e.target.value)}
                placeholder="Reason for cancellation..." rows={2} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>Back</Button>
            <Button variant="destructive" disabled={cancelMut.isPending} onClick={() => cancelMut.mutate()}>
              {cancelMut.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Cancel Appointment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </motion.div>
  );
}

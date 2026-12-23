import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  ShieldCheck, Plus, Loader2, Building2, ListChecks, Tag,
  RefreshCw, CheckCircle2, XCircle, Clock, KeyRound,
  Database, FileText, Users, CalendarCheck, FlaskConical, Pill, Receipt, BedDouble,
  Pencil, Check, X, ClipboardList, CalendarRange,
} from "lucide-react";
import { api } from "@/lib/api-client";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { useToast } from "@/hooks/use-toast";
import { motion } from "framer-motion";
import { motionTransitions } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { HMO, Service, CoverageRule } from "@/components/hmo/hmo-shared";
import { AddCoverageRuleDialog } from "@/components/hmo/AddCoverageRuleDialog";
import { HMOWorkspacePanel } from "@/components/hmo/HMOWorkspacePanel";
import { PatientHMOWorkspacePanel } from "@/components/hmo/PatientHMOWorkspacePanel";
import { HmoTerms } from "@/components/hmo/HmoTerms";
import { SearchSelect } from "@/components/shared/SearchSelect";
import { useFind } from "@/components/shared/FindBox";
import { ServicePayerPricesPanel } from "@/components/hmo/ServicePayerPricesPanel";
import HMODesk from "@/pages/HMODesk";
import { ClaimsFormsByDay } from "@/components/hmo/ClaimsFormsByDay";
import { MonthEndClaims } from "@/components/hmo/MonthEndClaims";

// ─── Types ────────────────────────────────────────────────────────────────────

const CATEGORIES = ["immunisation", "consultation", "lab", "pharmacy", "ward", "procedure", "imaging", "misc"] as const;

function ageFromDob(dob?: string | null): string {
  if (!dob) return "—";
  const diffMs = Date.now() - new Date(dob).getTime();
  const years = Math.floor(diffMs / (365.25 * 24 * 3600 * 1000));
  return `${years}y`;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function HMOAdmin() {
  const qc = useQueryClient();
  const { toast } = useToast();

  // ── Patients (HMO Dashboard roster) ─────────────────────────────────────────
  const [patientHmoFilter, setPatientHmoFilter] = useState("");
  const [patientSearch, setPatientSearch] = useState("");
  // The period they were attended to; no dates = everyone under cover.
  const [seenFrom, setSeenFrom] = useState("");
  const [seenTo, setSeenTo] = useState("");
  const lagosDay = (back = 0) => new Date(Date.now() - back * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  const seenSet = (from: string, to: string) => { setSeenFrom(from); setSeenTo(to); };
  const dated = !!(seenFrom || seenTo);

  const { data: coveredPatientsData, isLoading: coveredPatientsLoading, refetch: refetchCoveredPatients } = useQuery({
    queryKey: ["hmo-patients", patientHmoFilter, patientSearch, seenFrom, seenTo],
    enabled: !seenFrom || !seenTo || seenFrom <= seenTo,
    queryFn: () => api.hospital.coverage.patients({
      hmo_id: patientHmoFilter || undefined,
      search: patientSearch || undefined,
      date_from: seenFrom || undefined,
      date_to: seenTo || undefined,
      limit: dated ? 1000 : undefined,
    }),
    staleTime: 30_000,
  });
  const coveredPatients: any[] = coveredPatientsData?.patients ?? [];
  const [selectedPatient, setSelectedPatient] = useState<any | null>(null);

  // ── HMOs ─────────────────────────────────────────────────────────────────────
  const [hmoOpen, setHmoOpen] = useState(false);
  const [hmoForm, setHmoForm] = useState({ name: "", code: "", contact_phone: "", contact_email: "", notes: "" });

  const { data: hmosData, isLoading: hmosLoading, refetch: refetchHmos } = useQuery({
    queryKey: ["hmos"],
    queryFn: () => api.hospital.coverage.hmos(),
    staleTime: 60_000,
  });
  const hmos: HMO[] = hmosData?.hmos ?? hmosData ?? [];
  // HMOs switched off: not offered anywhere, kept here so one can be switched on again
  const [showOff, setShowOff] = useState(false);
  const offQ = useQuery({ queryKey: ["hmos", "off"], queryFn: () => api.hospital.coverage.hmos(true), enabled: showOff });
  const listed: HMO[] = showOff ? ((offQ.data?.hmos ?? []) as HMO[]).filter((h) => h.is_active === false) : hmos;
  // an HMO opens on its terms: what it pays for each service, and what it does not cover (client, 17 Dec 2026)
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("tab") ?? "desk");
  const [inBook, setInBook] = useState<string>("");
  const findHmo = useFind("Search the HMOs by name or code");
  const openTerms = (id: number | string) => { setInBook(String(id)); setSelectedHmoId(String(id)); setTab("rules"); };

  const hmoMut = useMutation({
    mutationFn: () => api.hospital.coverage.createHmo(hmoForm),
    onSuccess: () => {
      toast({ title: "HMO created", description: hmoForm.name });
      setHmoOpen(false);
      setHmoForm({ name: "", code: "", contact_phone: "", contact_email: "", notes: "" });
      void qc.invalidateQueries({ queryKey: ["hmos"] });
    },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  // ── Services ──────────────────────────────────────────────────────────────────
  const [serviceOpen, setServiceOpen] = useState(false);
  const [serviceForm, setServiceForm] = useState({ service_code: "", name: "", category: "misc", base_price: "" });

  const { data: servicesData, isLoading: servicesLoading, refetch: refetchServices } = useQuery({
    queryKey: ["services-catalog"],
    queryFn: () => api.hospital.coverage.services(),
    staleTime: 60_000,
  });
  const services: Service[] = servicesData?.services ?? servicesData ?? [];
  // An unpriced service quotes to ₦0 through calculate_coverage, so this is a
  // functional gap worth counting, not a cosmetic one.
  const unpricedCount = services.filter((s: any) => !Number(s.base_price)).length;
  const [termsHmo, setTermsHmo] = useState("");      // the catalogue as one HMO sees it
  const [pricesService, setPricesService] = useState<any | null>(null);

  const serviceMut = useMutation({
    mutationFn: () => api.hospital.coverage.createService({
      ...serviceForm,
      base_price: parseFloat(serviceForm.base_price) || 0,
    }),
    onSuccess: () => {
      toast({ title: "Service created" });
      setServiceOpen(false);
      setServiceForm({ service_code: "", name: "", category: "misc", base_price: "" });
      void qc.invalidateQueries({ queryKey: ["services-catalog"] });
    },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const [editingServiceId, setEditingServiceId] = useState<number | string | null>(null);
  const [editPrice, setEditPrice] = useState("");
  const updateServiceMut = useMutation({
    mutationFn: (id: number | string) => api.hospital.coverage.updateService(id, { base_price: parseFloat(editPrice) || 0 }),
    onSuccess: () => {
      toast({ title: "Price updated" });
      setEditingServiceId(null);
      void qc.invalidateQueries({ queryKey: ["services-catalog"] });
    },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  // ── Coverage Rules ────────────────────────────────────────────────────────────
  const [ruleOpen, setRuleOpen] = useState(false);
  const [selectedHmoId, setSelectedHmoId] = useState<string>("");
  const [selectedHmo, setSelectedHmo] = useState<HMO | null>(null);

  const { data: rulesData, isLoading: rulesLoading, refetch: refetchRules } = useQuery({
    queryKey: ["coverage-rules", selectedHmoId],
    queryFn: () => api.hospital.coverage.listRules(selectedHmoId || undefined),
    enabled: true,
    staleTime: 30_000,
  });
  const rules: CoverageRule[] = rulesData?.rules ?? [];

  // ─── Approvals ────────────────────────────────────────────────────────────────
  const [approvalFilter, setApprovalFilter] = useState("requested");
  const [resolveOpen, setResolveOpen] = useState(false);
  const [activeAuth, setActiveAuth] = useState<any>(null);
  const [resolveForm, setResolveForm] = useState({ status: "approved", approval_code: "", notes: "" });

  const { data: authsData, isLoading: authsLoading, refetch: refetchAuths } = useQuery({
    queryKey: ["coverage-authorizations", approvalFilter],
    queryFn: () => api.hospital.coverage.listAuthorizations(approvalFilter !== "all" ? approvalFilter : undefined),
    staleTime: 30_000,
  });
  const authorizations: any[] = authsData?.authorizations ?? [];

  // Own unfiltered query for the tab badge — `authorizations` above is already
  // server-scoped to `approvalFilter`, so deriving the badge from it would
  // always read 0 on every tab except the one it happens to match.
  const { data: requestedAuthsData } = useQuery({
    queryKey: ["coverage-authorizations", "requested"],
    queryFn: () => api.hospital.coverage.listAuthorizations("requested"),
    staleTime: 30_000,
  });
  const requestedCount = requestedAuthsData?.authorizations?.length ?? 0;

  const resolveMut = useMutation({
    mutationFn: () => api.hospital.coverage.resolveAuthorization(activeAuth.id, resolveForm),
    onSuccess: () => {
      toast({ title: resolveForm.status === "approved" ? "Authorization approved" : "Authorization rejected" });
      setResolveOpen(false);
      setResolveForm({ status: "approved", approval_code: "", notes: "" });
      void qc.invalidateQueries({ queryKey: ["coverage-authorizations"] });
    },
    onError: (e: any) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  // ─── Hope Sync ───────────────────────────────────────────────────────────────
  const [syncResults, setSyncResults] = useState<Record<string, { ok: boolean; synced?: number; skipped?: number; error?: string; at: string }>>({});
  const [syncingEntity, setSyncingEntity] = useState<string | null>(null);

  const HOPE_ENTITIES = [
    { key: "patients",     label: "Patients",      icon: Users },
    { key: "appointments", label: "Appointments",   icon: CalendarCheck },
    { key: "admissions",   label: "Admissions",     icon: BedDouble },
    { key: "lab",          label: "Lab Results",    icon: FlaskConical },
    { key: "pharmacy",     label: "Pharmacy",       icon: Pill },
    { key: "billing",      label: "Billing",        icon: Receipt },
  ] as const;

  const syncMut = useMutation({
    mutationFn: (entity: string) => {
      setSyncingEntity(entity);
      return api.hospital.hope.sync(entity as any, 200);
    },
    onSuccess: (data: any, entity) => {
      setSyncResults(r => ({
        ...r,
        [entity]: { ok: true, synced: data.synced ?? data.inserted ?? 0, skipped: data.skipped ?? 0, at: new Date().toLocaleTimeString() },
      }));
      setSyncingEntity(null);
      toast({ title: `${entity} sync complete`, description: `${data.synced ?? data.inserted ?? 0} records synced` });
    },
    onError: (e: any, entity) => {
      setSyncResults(r => ({
        ...r,
        [entity]: { ok: false, error: e.message, at: new Date().toLocaleTimeString() },
      }));
      setSyncingEntity(null);
      toast({ title: `${entity} sync failed`, description: e.message, variant: "destructive" });
    },
  });

  // ─── Render ──────────────────────────────────────────────────────────────────

  return (
    <motion.div className="space-y-6" {...motionTransitions.fadeInUp}>
      {/* Header */}
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight">HMO Desk & Coverage</h1>
          <ShowMeHow only={["hmo-services"]} />
        </div>
        <p className="text-sm text-muted-foreground">
          Today's HMO patients and their claims forms; HMOs, service pricing, coverage rules and approvals
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4 h-auto flex-wrap">
          <TabsTrigger value="desk" className="gap-2" data-tour-id="hmo-desk-tab">
            <ClipboardList className="h-4 w-4" /> HMO Desk
          </TabsTrigger>
          <TabsTrigger value="forms" className="gap-2" data-tour-id="hmo-claims-forms-tab">
            <FileText className="h-4 w-4" /> Claims forms
          </TabsTrigger>
          <TabsTrigger value="month" className="gap-2" data-tour-id="hmo-month-tab">
            <CalendarRange className="h-4 w-4" /> Month-end claims
          </TabsTrigger>
          <TabsTrigger value="patients" className="gap-2">
            <Users className="h-4 w-4" /> Patients
          </TabsTrigger>
          <TabsTrigger value="hmos" className="gap-2">
            <Building2 className="h-4 w-4" /> HMOs
          </TabsTrigger>
          <TabsTrigger value="rules" className="gap-2">
            <ListChecks className="h-4 w-4" /> HMO terms and cover
          </TabsTrigger>
          <TabsTrigger value="services" className="gap-2">
            <Tag className="h-4 w-4" /> Service Catalog
          </TabsTrigger>
          <TabsTrigger value="approvals" className="gap-2" data-tour-id="hmo-approvals-tab">
            <KeyRound className="h-4 w-4" /> Approvals
            {requestedCount > 0 && (
              <span className="ml-1 rounded-full bg-orange-500 px-1.5 py-0.5 text-xs font-bold text-white">
                {requestedCount}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="hope" className="gap-2">
            <Database className="h-4 w-4" /> Hope Sync
          </TabsTrigger>
        </TabsList>

        {/* ── HMO Desk: today's HMO patients, claims forms, signatures ─────────── */}
        <TabsContent value="desk">
          <HMODesk embedded />
        </TabsContent>

        {/* ── Patients Tab (HMO Dashboard roster) ──────────────────────────────── */}
        <TabsContent value="forms"><ClaimsFormsByDay /></TabsContent>
        <TabsContent value="month"><MonthEndClaims /></TabsContent>
        <TabsContent value="patients" className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-wrap gap-1.5">
              {([["Everyone", "", ""], ["Today", lagosDay(), lagosDay()], ["Yesterday", lagosDay(1), lagosDay(1)], ["Last 7 days", lagosDay(6), lagosDay()]] as const).map(([label, a, b]) => (
                <Button key={label} size="sm" variant={seenFrom === a && seenTo === b ? "default" : "outline"} onClick={() => seenSet(a, b)}>{label}</Button>
              ))}
            </div>
            <label className="space-y-1 text-xs text-muted-foreground">Attended from<Input type="date" className="w-40" value={seenFrom} max={lagosDay()}
              onChange={(e) => seenSet(e.target.value, !seenTo || e.target.value > seenTo ? e.target.value : seenTo)} /></label>
            <label className="space-y-1 text-xs text-muted-foreground">to<Input type="date" className="w-40" value={seenTo} min={seenFrom || undefined} max={lagosDay()}
              onChange={(e) => setSeenTo(e.target.value)} /></label>
            <Input
              placeholder="Name, MRN or card number"
              value={patientSearch}
              onChange={e => setPatientSearch(e.target.value)}
              className="w-64"
            />
            <Select value={patientHmoFilter || "__all"} onValueChange={v => setPatientHmoFilter(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-56">
                <SelectValue placeholder="Filter by HMO…" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all">All HMOs</SelectItem>
                {hmos.map(h => <SelectItem key={h.id} value={String(h.id)}>{h.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={() => void refetchCoveredPatients()} className="gap-2">
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
            <p className="ml-auto text-sm text-muted-foreground">
              {Number(coveredPatientsData?.total ?? coveredPatients.length).toLocaleString()} patient{coveredPatientsData?.total === 1 ? "" : "s"} {dated ? "attended to" : "under cover"}
              {Number(coveredPatientsData?.total ?? 0) > coveredPatients.length ? ` · showing ${coveredPatients.length}, search to find the rest` : ""}
            </p>
          </div>

          {coveredPatientsLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : coveredPatients.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
              <Users className="mx-auto mb-3 h-8 w-8 opacity-30" />
              {dated ? "No HMO patient was attended to in these dates" : patientSearch || patientHmoFilter ? "No HMO patient matches" : "No patients currently attached to an HMO"}
            </div>
          ) : (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{dated ? "Last attended" : "Date of Registration"}</TableHead>
                      <TableHead>Patient Name</TableHead>
                      <TableHead>MRN</TableHead>
                      <TableHead>Insurance No.</TableHead>
                      <TableHead>Age/Gender</TableHead>
                      <TableHead>HMO</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {coveredPatients.map(p => (
                      <TableRow key={p.patient_id} className="cursor-pointer hover:bg-muted/30" onClick={() => setSelectedPatient(p)}>
                        <TableCell className="text-xs text-muted-foreground">
                          {(dated ? p.last_visit : p.registered_at) ? new Date(dated ? p.last_visit : p.registered_at).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—"}
                          {dated && p.visits > 1 && <div>{p.visits} visits</div>}
                        </TableCell>
                        <TableCell className="text-sm font-medium">{p.patient_name ?? `#${p.patient_id}`}</TableCell>
                        <TableCell className="font-mono text-xs"><Mrn v={p.mrn} /></TableCell>
                        <TableCell className="text-xs">{p.membership_id ?? "—"}</TableCell>
                        <TableCell className="text-xs text-muted-foreground capitalize">
                          {ageFromDob(p.date_of_birth)} / {p.gender ?? "—"}
                        </TableCell>
                        <TableCell className="text-sm">{p.hmo_name ?? "—"}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className={cn("text-xs capitalize",
                            p.status === "active" ? "border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400" : "border-slate-500/30 bg-slate-500/10 text-slate-700 dark:text-slate-400")}>
                            {p.status}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ── HMOs Tab ───────────────────────────────────────────────────────── */}
        <TabsContent value="hmos" className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-60 flex-1" data-tour-id="hmo-search">{findHmo.box}</div>
            <p className="text-sm text-muted-foreground">{hmos.length} registered HMO{hmos.length !== 1 ? "s" : ""}. Click one to see what it pays for each service.</p>
            <div className="flex gap-2">
              <Button variant={showOff ? "default" : "outline"} size="sm" aria-pressed={showOff} onClick={() => setShowOff((o) => !o)}>Switched off</Button>
              <Button variant="outline" size="sm" onClick={() => void refetchHmos()} className="gap-2">
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
              <Button size="sm" onClick={() => setHmoOpen(true)} className="gap-2">
                <Plus className="h-3.5 w-3.5" /> Add HMO
              </Button>
            </div>
          </div>

          {hmosLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : hmos.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
              <ShieldCheck className="mx-auto mb-3 h-8 w-8 opacity-30" />
              No HMOs configured yet
            </div>
          ) : (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>HMO Name</TableHead>
                      <TableHead>Code</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead>Email</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {showOff && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">Not billed in a long time, so not offered and their patients pay for themselves. To use one again: Details, then press Inactive.</TableCell></TableRow>}
                    {findHmo.only(listed).length === 0 && <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">{offQ.isFetching && showOff ? "Loading…" : "No HMO matches."}</TableCell></TableRow>}
                    {findHmo.only(listed).map(h => (
                      <TableRow key={h.id} className="cursor-pointer hover:bg-muted/30" onClick={() => openTerms(h.id)}>
                        <TableCell className="font-medium">{h.name}</TableCell>
                        <TableCell className="font-mono text-xs">{h.code ?? "—"}</TableCell>
                        <TableCell className="text-sm">{h.contact_phone ?? "—"}</TableCell>
                        <TableCell className="text-sm">{h.contact_email ?? "—"}</TableCell>
                        <TableCell>
                          {h.is_active !== false ? (
                            <Badge variant="outline" className="bg-green-500/10 text-green-700 dark:text-green-400 border-green-500/30 text-xs">
                              <CheckCircle2 className="mr-1 h-3 w-3" /> Active
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="bg-slate-500/10 text-slate-700 dark:text-slate-400 border-slate-500/30 text-xs">
                              <XCircle className="mr-1 h-3 w-3" /> Inactive
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right"><Button size="sm" variant="outline" className="h-8 text-xs"
                          onClick={(e) => { e.stopPropagation(); setSelectedHmo(h); }}>Details</Button></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ── HMO terms and cover ─────────────────────────────────────────────── */}
        <TabsContent value="rules" className="space-y-4">
          <div className="grid items-start gap-4 lg:grid-cols-[260px_1fr]" data-tour-id="hmo-terms">
            <div className="space-y-2">
              {findHmo.box}
              <ul className="max-h-[65vh] divide-y overflow-y-auto rounded-md border bg-card">
                {findHmo.only(hmos).map((h) => (
                  <li key={h.id}>
                    <button type="button" className={cn("w-full px-3 py-2 text-left text-sm hover:bg-muted/60", String(h.id) === inBook && "bg-primary/10 font-semibold")}
                      onClick={() => openTerms(h.id)}>{h.name}{h.code && <span className="block font-mono text-xs font-normal text-muted-foreground">{h.code}</span>}</button>
                  </li>
                ))}
                {findHmo.only(hmos).length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">No HMO matches.</li>}
              </ul>
            </div>
            <div className="min-w-0 space-y-3">
              {(() => {
                const h = hmos.find((x) => String(x.id) === inBook);
                return h ? (<>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="text-lg font-semibold">{h.name}</h3>
                    <Button size="sm" variant="outline" className="ml-auto h-8 text-xs" onClick={() => setSelectedHmo(h)}>Contacts, plans and price list</Button>
                  </div>
                  <HmoTerms key={inBook} hmoId={inBook} hmoName={h.name} />
                </>) : (
                  <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
                    <ListChecks className="mx-auto mb-3 h-8 w-8 opacity-30" />
                    Choose an HMO on the left to see every service, what that HMO pays for it, and what it does not cover.
                  </div>
                );
              })()}
            </div>
          </div>
          <div className="flex items-center gap-3 border-t pt-4">
            <p className="text-sm"><span className="font-semibold">Special cover rules{selectedHmoId ? ` for ${hmos.find((h) => String(h.id) === selectedHmoId)?.name ?? "this HMO"}` : ""}</span>
              <span className="text-muted-foreground"> (part payment, limits, approval needed). Most HMOs need none.</span></p>
            {selectedHmoId && <Button size="sm" variant="ghost" onClick={() => setSelectedHmoId("")}>Show all HMOs</Button>}
            <Button variant="outline" size="sm" onClick={() => void refetchRules()}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
            <Button size="sm" onClick={() => setRuleOpen(true)} className="gap-2">
              <Plus className="h-3.5 w-3.5" /> Add Rule
            </Button>
          </div>

          {rulesLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : rules.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
              No special rules: the terms above apply as they are
            </div>
          ) : (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>HMO</TableHead>
                      <TableHead>Service</TableHead>
                      <TableHead>Coverage</TableHead>
                      <TableHead>Value</TableHead>
                      <TableHead>Approval</TableHead>
                      <TableHead>Limit</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rules.map(r => {
                      const hmo     = hmos.find(h => h.id === r.hmo_id);
                      const service = services.find(s => s.id === r.service_id);
                      return (
                        <TableRow key={r.id}>
                          <TableCell className="text-sm">{hmo?.name ?? `HMO ${r.hmo_id}`}</TableCell>
                          <TableCell className="text-sm">{service?.name ?? `Service ${r.service_id}`}</TableCell>
                          <TableCell className="capitalize text-xs">{r.coverage_type}</TableCell>
                          <TableCell className="text-sm font-medium">
                            {r.coverage_type === "percent"
                              ? `${r.coverage_value}%`
                              : r.coverage_type === "fixed"
                              ? `₦${Number(r.coverage_value).toLocaleString()}`
                              : "—"}
                          </TableCell>
                          <TableCell>
                            {r.requires_approval ? (
                              <Badge variant="outline" className="text-xs bg-orange-500/10 text-orange-700 dark:text-orange-400 border-orange-500/30">Required</Badge>
                            ) : (
                              <span className="text-xs text-muted-foreground">No</span>
                            )}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground capitalize">
                            {r.limit_type !== "none"
                              ? `${r.limit_value ? `₦${Number(r.limit_value).toLocaleString()} ` : ""}${r.limit_type.replace(/_/g, " ")}`
                              : "—"}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ── Service Catalog Tab ────────────────────────────────────────────── */}
        <TabsContent value="services" className="space-y-4">
          <div className="max-w-md space-y-1">
            <Label className="text-xs">Whose terms</Label>
            <SearchSelect label="Whose terms" value={termsHmo} onChange={setTermsHmo} searchPlaceholder="Search an HMO"
              options={[{ value: "", label: "Our own list (all HMOs)" }, ...hmos.map((h: any) => ({ value: String(h.id), label: h.name, also: h.code ?? "" }))]} />
          </div>
          {termsHmo ? <HmoTerms hmoId={termsHmo} hmoName={hmos.find((h: any) => String(h.id) === termsHmo)?.name ?? "The HMO"} /> : <>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted-foreground">
                {services.length} services
                {unpricedCount > 0 && (
                  <span className="ml-2 text-amber-600">· {unpricedCount} unpriced</span>
                )}
              </p>
              {/* Stated plainly because it changes what the coverage engine can
                  do: a service at ₦0 quotes to ₦0, so an unpriced row is not a
                  cosmetic gap. */}
              {unpricedCount > 0 && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  A service with no price quotes as ₦0 for every HMO. Prices came across
                  from the legacy tariff where it recorded one.
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => void refetchServices()}>
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
              <Button size="sm" onClick={() => setServiceOpen(true)} className="gap-2">
                <Plus className="h-3.5 w-3.5" /> Add Service
              </Button>
            </div>
          </div>

          {servicesLoading ? (
            <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : services.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
              <Tag className="mx-auto mb-3 h-8 w-8 opacity-30" />
              No services in catalog yet
            </div>
          ) : (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Service Name</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead>HMO Rates</TableHead>
                      <TableHead>Base Price</TableHead>
                      <TableHead className="w-16"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {services.map(s => (
                      <TableRow key={s.id}>
                        <TableCell className="font-mono text-xs">{s.service_code}</TableCell>
                        <TableCell className="font-medium">{s.name}</TableCell>
                        <TableCell className="capitalize text-xs">{s.category ?? "—"}</TableCell>
                        <TableCell>
                          {/* Hope priced per payer; migration 188 flattened it.
                              Migration 198 rebuilt the grid, so a service can
                              now carry many rates behind one list price. */}
                          <button onClick={() => setPricesService(s)} className="text-sm text-primary hover:underline">
                            {Number((s as any).payer_rate_count ?? 0) > 0 ? `${(s as any).payer_rate_count} HMO rates` : "Add an HMO rate"}
                          </button>
                        </TableCell>
                        <TableCell className="text-sm">
                          {editingServiceId === s.id ? (
                            <Input type="number" min="0" className="h-7 w-28 text-sm" autoFocus
                              value={editPrice} onChange={e => setEditPrice(e.target.value)} />
                          ) : (
                            <span className={cn(!s.base_price && "text-amber-600")}>
                              {s.base_price ? `₦${Number(s.base_price).toLocaleString()}` : "Not priced"}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {editingServiceId === s.id ? (
                            <div className="flex gap-1">
                              <Button size="icon" variant="ghost" className="h-7 w-7" disabled={updateServiceMut.isPending}
                                onClick={() => updateServiceMut.mutate(s.id)}>
                                {updateServiceMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5 text-green-600" />}
                              </Button>
                              <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditingServiceId(null)}>
                                <X className="h-3.5 w-3.5 text-muted-foreground" />
                              </Button>
                            </div>
                          ) : (
                            <Button size="icon" variant="ghost" className="h-7 w-7"
                              onClick={() => { setEditingServiceId(s.id); setEditPrice(String(s.base_price ?? "")); }}>
                              <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
          </>}
        </TabsContent>

        {/* ── Approvals Tab ─────────────────────────────────────────────────── */}
        <TabsContent value="approvals" className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex gap-2">
              {["requested", "approved", "rejected", "all"].map(s => (
                <button key={s} onClick={() => setApprovalFilter(s)}
                  className={cn("rounded-full border px-3 py-1 text-xs capitalize transition-colors",
                    approvalFilter === s ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
                  {s === "all" ? "All" : s}
                </button>
              ))}
            </div>
            <Button variant="outline" size="sm" onClick={() => void refetchAuths()} className="gap-2">
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
          </div>
          <Card>
            <CardContent className="p-0">
              {authsLoading ? (
                <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Patient</TableHead>
                      <TableHead>Service</TableHead>
                      <TableHead>HMO</TableHead>
                      <TableHead>Requested</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Approval Code</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {authorizations.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                          <KeyRound className="mx-auto mb-2 h-6 w-6 opacity-30" />
                          No {approvalFilter !== "all" ? approvalFilter : ""} authorization requests
                        </TableCell>
                      </TableRow>
                    ) : authorizations.map(auth => (
                      <TableRow key={auth.id}>
                        <TableCell className="text-sm">
                          {auth.patient_name ?? `#${auth.patient_id}`}
                          {auth.mrn && <span className="text-xs text-muted-foreground font-mono ml-2"><Mrn v={auth.mrn} /></span>}
                        </TableCell>
                        <TableCell className="text-sm">{auth.service_name ?? `Service #${auth.service_id}`}</TableCell>
                        <TableCell className="text-sm">{auth.hmo_name ?? "—"}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {auth.requested_at ? new Date(auth.requested_at).toLocaleDateString() : "—"}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className={cn("text-xs capitalize",
                            auth.status === "approved" ? "border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400" :
                            auth.status === "rejected" ? "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400" :
                            "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400")}>
                            {auth.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{auth.authorization_code ?? "—"}</TableCell>
                        <TableCell>
                          {auth.status === "requested" && (
                            <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1"
                              onClick={() => { setActiveAuth(auth); setResolveOpen(true); }}>
                              <KeyRound className="h-3 w-3" /> Resolve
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
        </TabsContent>

        {/* ── Hope Sync Tab ─────────────────────────────────────────────────── */}
        <TabsContent value="hope" className="space-y-4">
          <div>
            <p className="text-sm text-muted-foreground">
              Pull data from the Hope legacy HMS into ROY. Read-only — no changes are written back.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {HOPE_ENTITIES.map(({ key, label, icon: Icon }) => {
              const result = syncResults[key];
              const isSyncing = syncingEntity === key;
              return (
                <Card key={key}>
                  <CardContent className="pt-5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted">
                          <Icon className="h-4 w-4 text-muted-foreground" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold">{label}</p>
                          {result ? (
                            result.ok ? (
                              <p className="text-xs text-green-700 dark:text-green-400">
                                {result.synced ?? 0} synced · {result.at}
                              </p>
                            ) : (
                              <p className="text-xs text-red-700 dark:text-red-400 truncate max-w-[120px]">
                                Error: {result.error}
                              </p>
                            )
                          ) : (
                            <p className="text-xs text-muted-foreground">Not synced yet</p>
                          )}
                        </div>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-3 w-full gap-2"
                      disabled={isSyncing || syncMut.isPending}
                      onClick={() => syncMut.mutate(key)}
                    >
                      {isSyncing
                        ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Syncing…</>
                        : <><RefreshCw className="h-3.5 w-3.5" /> Sync Now</>
                      }
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Sync All Entities</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground mb-3">
                Triggers a sequential sync for all 6 entities. May take 30–60 seconds.
              </p>
              <Button
                variant="outline"
                disabled={syncMut.isPending}
                className="gap-2"
                onClick={() => {
                  const entities = HOPE_ENTITIES.map(e => e.key);
                  const run = (idx: number) => {
                    if (idx >= entities.length) return;
                    syncMut.mutate(entities[idx], { onSettled: () => run(idx + 1) });
                  };
                  run(0);
                }}
              >
                <Database className="h-4 w-4" />
                Sync All from Hope
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {pricesService && (
        <ServicePayerPricesPanel service={pricesService} onClose={() => setPricesService(null)} />
      )}

      {/* ── Resolve Authorization Dialog ──────────────────────────────────── */}
      <Dialog open={resolveOpen} onOpenChange={setResolveOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Resolve Authorization</DialogTitle>
            <DialogDescription>
              {activeAuth?.service_name} · Patient {activeAuth?.patient_name ?? activeAuth?.patient_id}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label>Decision *</Label>
              <Select value={resolveForm.status} onValueChange={v => setResolveForm(f => ({ ...f, status: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="approved">Approved</SelectItem>
                  <SelectItem value="rejected">Rejected</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {resolveForm.status === "approved" && (
              <div className="space-y-1">
                <Label>HMO Approval Code</Label>
                <Input
                  value={resolveForm.approval_code}
                  onChange={e => setResolveForm(f => ({ ...f, approval_code: e.target.value }))}
                  placeholder="e.g. AUTH-2024-0001"
                />
              </div>
            )}
            <div className="space-y-1">
              <Label>Notes</Label>
              <Textarea
                value={resolveForm.notes}
                onChange={e => setResolveForm(f => ({ ...f, notes: e.target.value }))}
                placeholder="Reason or additional notes..."
                rows={2}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveOpen(false)}>Cancel</Button>
            <Button
              disabled={resolveMut.isPending}
              className={resolveForm.status === "rejected" ? "bg-destructive hover:bg-destructive/90" : ""}
              onClick={() => resolveMut.mutate()}
            >
              {resolveMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {resolveForm.status === "approved" ? "Approve" : "Reject"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={hmoOpen} onOpenChange={setHmoOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add HMO</DialogTitle>
            <DialogDescription>Register a new Health Maintenance Organisation</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label>HMO Name *</Label>
              <Input
                value={hmoForm.name}
                onChange={e => setHmoForm(f => ({ ...f, name: e.target.value }))}
                placeholder="e.g. AXA Mansard"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Code</Label>
                <Input
                  value={hmoForm.code}
                  onChange={e => setHmoForm(f => ({ ...f, code: e.target.value }))}
                  placeholder="e.g. AXA"
                />
              </div>
              <div className="space-y-1">
                <Label>Phone</Label>
                <Input
                  value={hmoForm.contact_phone}
                  onChange={e => setHmoForm(f => ({ ...f, contact_phone: e.target.value }))}
                  placeholder="+234…"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Email</Label>
              <Input
                type="email"
                value={hmoForm.contact_email}
                onChange={e => setHmoForm(f => ({ ...f, contact_email: e.target.value }))}
                placeholder="claims@hmo.com"
              />
            </div>
            <div className="space-y-1">
              <Label>Notes</Label>
              <Input
                value={hmoForm.notes}
                onChange={e => setHmoForm(f => ({ ...f, notes: e.target.value }))}
                placeholder="Optional notes…"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHmoOpen(false)}>Cancel</Button>
            <Button disabled={!hmoForm.name.trim() || hmoMut.isPending} onClick={() => hmoMut.mutate()}>
              {hmoMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Create HMO
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AddCoverageRuleDialog open={ruleOpen} onOpenChange={setRuleOpen} hmos={hmos} services={services} />

      {selectedHmo && (
        <HMOWorkspacePanel hmo={selectedHmo} hmos={hmos} services={services} onClose={() => setSelectedHmo(null)} />
      )}

      {selectedPatient && (
        <PatientHMOWorkspacePanel
          patient={selectedPatient}
          hmos={hmos}
          onClose={() => setSelectedPatient(null)}
          onViewProvider={(hmoId) => {
            const provider = hmos.find(h => h.id === hmoId);
            if (provider) { setSelectedPatient(null); setSelectedHmo(provider); }
          }}
        />
      )}

      {/* ── Add Service Dialog ─────────────────────────────────────────────── */}
      <Dialog open={serviceOpen} onOpenChange={setServiceOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add Service</DialogTitle>
            <DialogDescription>Add a billable service to the catalog</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Code *</Label>
                <Input
                  value={serviceForm.service_code}
                  onChange={e => setServiceForm(f => ({ ...f, service_code: e.target.value }))}
                  placeholder="e.g. CONS-001"
                />
              </div>
              <div className="space-y-1">
                <Label>Category</Label>
                <Select value={serviceForm.category} onValueChange={v => setServiceForm(f => ({ ...f, category: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CATEGORIES.map(c => <SelectItem key={c} value={c} className="capitalize">{c}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label>Service Name *</Label>
              <Input
                value={serviceForm.name}
                onChange={e => setServiceForm(f => ({ ...f, name: e.target.value }))}
                placeholder="e.g. General Consultation"
              />
            </div>
            <div className="space-y-1">
              <Label>Base Price (₦)</Label>
              <Input
                type="number"
                min={0}
                value={serviceForm.base_price}
                onChange={e => setServiceForm(f => ({ ...f, base_price: e.target.value }))}
                placeholder="e.g. 10000"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setServiceOpen(false)}>Cancel</Button>
            <Button
              disabled={!serviceForm.service_code.trim() || !serviceForm.name.trim() || serviceMut.isPending}
              onClick={() => serviceMut.mutate()}
            >
              {serviceMut.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Add Service
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </motion.div>
  );
}

/**
 * Scancare › Recent studies: what the X-ray / CT / ultrasound consoles sent to the image server, newest first, each
 * with its patient and the scan order it belongs to.
 *
 * 11 Dec 2026: laid out and worked like the Worklist - status, a main button for the next step (Write report /
 * Verify / View report), Images, and a ⋯ menu. A row opens the same side panel. Images that arrived without a scan
 * order (the client was scanned without being booked on Synbot) get "Write report" too: it books the order from the
 * study, linked to the images, and opens the report.
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, EyeOff, FileText, History, ImageIcon, Loader2, MoreHorizontal, PenLine, ScanLine, Search, ShieldCheck, Trash2, TriangleAlert, UserPlus, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { openImages } from "@/components/radiology/PatientImages";
import { ViewReportButton } from "@/components/reports/ResultReport";
import { FixPatientDialog } from "@/components/radiology/FixPatientDialog";
import { ModalityBadge, StageBadge } from "@/components/radiology/radiology-shared";
import { brand } from "@/lib/identity";
import { RemoveFromRecordDialog, useCanRemoveRecords } from "@/components/patient/RemoveFromRecord";
import { HiddenStudiesButton, HideStudyDialog } from "@/components/radiology/HiddenStudies";

export type RecentStudy = {
  id: string; study_uid: string; date?: string; time?: string; description: string; accession: string; modalities: string[];
  images: number | null; patient_id?: string; patient_name?: string; received?: string;
  app_patient?: { id: number; mrn: string; name: string } | null;
  order?: { id: number; status: string; test_name?: string; modality?: string; has_report: boolean; verified: boolean; linked: boolean } | null;
};

/** Orthanc's "20261210T101112" (or a study date "20261210") as a Date. */
export function receivedAt(s: RecentStudy): Date | null {
  const v = s.received || s.date;
  if (!v || v.length < 8) return null;
  const iso = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` + (v.length >= 15 ? `T${v.slice(9, 11)}:${v.slice(11, 13)}:${v.slice(13, 15)}` : "T00:00:00");
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

export function useRecentStudies(enabled = true) {
  return useQuery({
    queryKey: ["pacs-recent", 300],
    queryFn: () => api.hospital.radiology.imageServerRecent(300) as Promise<{ studies: RecentStudy[] }>,
    enabled,
    retry: false,
    refetchInterval: 60_000,
  });
}

const PERIODS = [
  { key: "today", label: "Today", days: 0 },
  { key: "7", label: "Last 7 days", days: 7 },
  { key: "30", label: "Last 30 days", days: 30 },
  { key: "all", label: "All recent", days: null },
] as const;

const DICOM_TO_MODALITY: Record<string, string> = { CR: "xray", DX: "xray", DR: "xray", US: "ultrasound", CT: "ct", MR: "mri", MG: "mammography", RF: "fluoroscopy" };

type OpenOrder = (order: { id: number | string; patient_name?: string; patient_mrn?: string }, tab?: string, mode?: "view" | "edit") => void;

/** The study's order as the stage badge reads it. */
const stageOf = (o: NonNullable<RecentStudy["order"]>) => ({
  status: o.status, pacs_study_uid: o.linked ? "linked" : "images", report: o.has_report ? "yes" : null, verified_at: o.verified ? "yes" : null,
});

export function RecentStudies({ onOpenOrder }: {
  /** open the scan order's panel (tab "report", mode "edit" to write it) */
  onOpenOrder: OpenOrder;
}) {
  const { data, isLoading, error } = useRecentStudies();
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["key"]>("7");
  const [needsReport, setNeedsReport] = useState(false);
  const [search, setSearch] = useState("");
  const canHide = useCanRemoveRecords("scan");      // admin and management
  const toReport = (s: RecentStudy) => !!s.app_patient && (!s.order || !s.order.has_report) && s.order?.status !== "cancelled";

  const rows = useMemo(() => {
    const all = data?.studies ?? [];
    const days = PERIODS.find((p) => p.key === period)?.days;
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    if (days) from.setDate(from.getDate() - days);
    const t = search.trim().toLowerCase();
    return all.filter((s) => {
      const at = receivedAt(s);
      if (days !== null && days !== undefined && (!at || at < from)) return false;
      if (needsReport && !toReport(s)) return false;
      if (!t) return true;
      return [s.app_patient?.name, s.patient_name, s.app_patient?.mrn, s.patient_id, s.description, s.order?.test_name]
        .some((v) => String(v ?? "").toLowerCase().includes(t));
    });
  }, [data, period, needsReport, search]);

  if ((error as any)?.status === 403) {
    return <p className="py-10 text-center text-sm text-muted-foreground">{brand("Recent studies are for Scancare staff and administrators.")}</p>;
  }
  if (error) return <p className="py-10 text-center text-sm text-muted-foreground">The image server could not be reached.</p>;

  const awaiting = (data?.studies ?? []).filter(toReport).length;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Period" className="inline-flex h-9 rounded-md border bg-background p-0.5">
          {PERIODS.map((p) => (
            <button key={p.key} type="button" role="radio" aria-checked={period === p.key} onClick={() => setPeriod(p.key)}
              className={cn("rounded-[5px] px-3 text-sm font-medium", period === p.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
              {p.label}
            </button>
          ))}
        </div>
        <Button size="sm" variant={needsReport ? "default" : "outline"} className="h-9" onClick={() => setNeedsReport((v) => !v)}>
          Awaiting a report{awaiting ? ` (${awaiting})` : ""}
        </Button>
        {canHide && <HiddenStudiesButton />}
        <div className="relative ml-auto w-full sm:w-72">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 pl-8" placeholder="Patient, MRN or study…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : rows.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">No images received in this period.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[96px]">Received</TableHead>
                  <TableHead>Patient</TableHead>
                  <TableHead>Study</TableHead>
                  <TableHead className="w-[70px] text-right">Images</TableHead>
                  <TableHead className="w-[170px]">Status</TableHead>
                  <TableHead className="w-[1%] whitespace-nowrap text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((s) => <StudyRow key={s.id} s={s} onOpenOrder={onOpenOrder} />)}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function StudyRow({ s, onOpenOrder }: { s: RecentStudy; onOpenOrder: OpenOrder }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [booking, setBooking] = useState(false);
  const [fixing, setFixing] = useState(false);
  // admin and management (client, 29 Dec 2026): Remove scan takes the order and its report off the record;
  // Take off the list hides the study (the images stay on the image server)
  const canRemove = useCanRemoveRecords("scan");
  const [removing, setRemoving] = useState(false);
  const [hiding, setHiding] = useState(false);
  const at = receivedAt(s);
  const o = s.order;
  const p = s.app_patient;
  const who = p ? { patient_name: p.name, patient_mrn: p.mrn } : null;
  const open = (tab?: string, mode?: "view" | "edit") => { if (o && who) onOpenOrder({ ...who, id: o.id }, tab, mode); };

  // Images with no scan order: book it from the study, then open the report
  const bookAndWrite = async () => {
    if (!p) return;
    setBooking(true);
    try {
      const r = await api.hospital.radiology.orderFromStudy({ study_uid: s.study_uid, patient_id: p.id, modalities: s.modalities,
        description: s.description || undefined, study_date: s.date });
      void qc.invalidateQueries({ queryKey: ["pacs-recent"] });
      void qc.invalidateQueries({ queryKey: ["radiology-orders"] });
      if (!r.existing) toast({ title: `Scan order #${r.order_id} booked from the images`, description: "It is on Not yet billed for the cashier." });
      onOpenOrder({ ...who!, id: r.order_id }, "report", "edit");
    } catch (e: any) {
      toast({ title: "Could not book the order", description: e?.message, variant: "destructive" });
    }
    setBooking(false);
  };

  let primary: React.ReactNode = null;
  if (!p) {
    primary = (
      <Button size="sm" variant="outline" className="h-8 gap-1 border-amber-500/50 text-amber-800 dark:text-amber-300"
        title="This patient is not on file: find them or register them" onClick={() => setFixing(true)}>
        <UserPlus className="h-3.5 w-3.5" />Fix
      </Button>
    );
  } else if (!o) {
    primary = (
      <Button size="sm" className="h-8 gap-1" disabled={booking} onClick={bookAndWrite}>
        {booking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PenLine className="h-3.5 w-3.5" />}Write report
      </Button>
    );
  } else if (!o.has_report) {
    primary = <Button size="sm" className="h-8 gap-1" onClick={() => open("report", "edit")}><PenLine className="h-3.5 w-3.5" />Write report</Button>;
  } else if (!o.verified) {
    primary = <Button size="sm" className="h-8 gap-1 bg-green-600 hover:bg-green-700" onClick={() => open("report")}><ShieldCheck className="h-3.5 w-3.5" />Verify</Button>;
  } else {
    primary = <ViewReportButton kind="scan" orderIds={[o.id]} className="h-8" label="View report" />;
  }

  const modality = DICOM_TO_MODALITY[(s.modalities[0] ?? "").toUpperCase()] ?? o?.modality ?? "other";
  return (
    <TableRow onClick={o && who ? () => open("report") : undefined}
      className={cn("transition-colors hover:bg-muted/50", o && who && "cursor-pointer")}>
      <TableCell className="whitespace-nowrap text-sm">
        {at ? at.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—"}
        <div className="text-xs text-muted-foreground">{at ? at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : ""}</div>
      </TableCell>
      <TableCell>
        <div className="text-sm font-medium leading-tight">{p?.name ?? s.patient_name ?? "Unknown"}</div>
        <div className="font-mono text-xs text-muted-foreground">{p?.mrn ?? s.patient_id ?? ""}</div>
      </TableCell>
      <TableCell className="text-sm">
        <div className="flex min-w-0 items-center gap-1.5">
          <ModalityBadge modality={o?.modality ?? modality} />
          <span className="truncate font-medium">{o?.test_name ?? (s.description && s.description.toLowerCase() !== "study" ? s.description : "Study")}</span>
        </div>
        {o && <div className="text-xs text-muted-foreground">Order #{o.id}{o.linked ? "" : " · matched by date"}</div>}
      </TableCell>
      <TableCell className="text-right tabular-nums">{s.images ?? "—"}</TableCell>
      <TableCell>
        {!p ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400"><TriangleAlert className="h-3.5 w-3.5" />Patient not on file</span>
        ) : o ? (
          <StageBadge order={stageOf(o)} />
        ) : (
          <Badge variant="outline" className="border-red-500/30 bg-red-500/15 text-xs text-red-700 dark:text-red-300">Awaiting report · no order</Badge>
        )}
      </TableCell>
      <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
          {primary}
          <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => void openImages(s as any, undefined, { beside: true })}>
            <ImageIcon className="h-3.5 w-3.5" />Images
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" className="h-8 w-8 p-0" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              {o && who && <DropdownMenuItem onClick={() => open("detail")}><ScanLine className="mr-2 h-4 w-4" />Open details</DropdownMenuItem>}
              {o && who && o.has_report && !o.verified && (
                <DropdownMenuItem onClick={() => open("report", "edit")}><FileText className="mr-2 h-4 w-4" />Modify report</DropdownMenuItem>
              )}
              {o && who && <DropdownMenuItem onClick={() => open("history")}><History className="mr-2 h-4 w-4" />Previous studies</DropdownMenuItem>}
              <DropdownMenuItem onClick={() => void openImages(s as any)}><ExternalLink className="mr-2 h-4 w-4" />Images in a new tab</DropdownMenuItem>
              {p ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => navigate(`/hospital/patients/${p.mrn}`)}><UserRound className="mr-2 h-4 w-4" />Patient record</DropdownMenuItem>
                </>
              ) : (
                <DropdownMenuItem onClick={() => setFixing(true)}><UserPlus className="mr-2 h-4 w-4" />Find or register the patient</DropdownMenuItem>
              )}
              {canRemove && (
                <>
                  <DropdownMenuSeparator />
                  {o && <DropdownMenuItem className="text-red-600 focus:text-red-700" onSelect={() => setTimeout(() => setRemoving(true), 0)}>
                    <Trash2 className="mr-2 h-4 w-4" />Remove scan (order and report)</DropdownMenuItem>}
                  <DropdownMenuItem className="text-red-600 focus:text-red-700" onSelect={() => setTimeout(() => setHiding(true), 0)}>
                    <EyeOff className="mr-2 h-4 w-4" />Take off this list</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <FixPatientDialog study={fixing ? s : null} onClose={() => setFixing(false)} />
          {removing && o && <RemoveFromRecordDialog kind="scan" id={o.id} label={`${o.test_name ?? `Scan #${o.id}`}${p ? ` for ${p.name}` : ""}`}
            onClose={() => setRemoving(false)} onRemoved={() => void qc.invalidateQueries({ queryKey: ["pacs-recent"] })} />}
          {hiding && <HideStudyDialog study={{ id: s.id, patient_name: p?.name ?? s.patient_name, description: o?.test_name ?? s.description }} hasOrder={!!o} onClose={() => setHiding(false)} />}
        </div>
      </TableCell>
    </TableRow>
  );
}

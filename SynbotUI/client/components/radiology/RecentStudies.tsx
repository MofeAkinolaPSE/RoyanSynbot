/**
 * Scancare › Recent studies (walkthrough, 10 Dec 2026): what the X-ray / CT consoles sent to the image server, newest
 * first, each with its patient and the scan order it belongs to - so a radiologist sees what has come in and goes
 * straight to the images or the report. The Worklist stays the day-to-day list of orders; this is the uploads view.
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, FileText, ImageIcon, Loader2, PanelRightOpen, PenLine, Search, TriangleAlert, UserRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { openImages } from "@/components/radiology/PatientImages";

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

function ReportState({ s }: { s: RecentStudy }) {
  const o = s.order;
  if (!s.app_patient) return <span className="inline-flex items-center gap-1 text-sm text-amber-700 dark:text-amber-400"><TriangleAlert className="h-4 w-4" />Patient ID not recognised</span>;
  if (!o) return <span className="text-sm text-muted-foreground">No scan order found</span>;
  if (o.verified) return <span className="inline-flex items-center gap-1 text-sm text-green-700 dark:text-green-400"><CheckCircle2 className="h-4 w-4" />Reported &amp; verified</span>;
  if (o.has_report) return <span className="text-sm font-medium text-amber-700 dark:text-amber-400">Reported - to verify</span>;
  return <span className="text-sm font-semibold text-red-700 dark:text-red-400">Awaiting report</span>;
}

export function RecentStudies({ onOpenOrder }: {
  /** open the scan order's panel (tab "report", mode "edit" to write it) */
  onOpenOrder: (order: { id: number | string; patient_name?: string; patient_mrn?: string }, tab?: string, mode?: "view" | "edit") => void;
}) {
  const navigate = useNavigate();
  const { data, isLoading, error } = useRecentStudies();
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["key"]>("7");
  const [needsReport, setNeedsReport] = useState(false);
  const [search, setSearch] = useState("");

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
      if (needsReport && (!s.order || s.order.has_report)) return false;
      if (!t) return true;
      return [s.app_patient?.name, s.patient_name, s.app_patient?.mrn, s.patient_id, s.description, s.order?.test_name]
        .some((v) => String(v ?? "").toLowerCase().includes(t));
    });
  }, [data, period, needsReport, search]);

  if ((error as any)?.status === 403) {
    return <p className="py-10 text-center text-sm text-muted-foreground">Recent studies are for Scancare staff and administrators.</p>;
  }
  if (error) return <p className="py-10 text-center text-sm text-muted-foreground">The image server could not be reached.</p>;

  const awaiting = (data?.studies ?? []).filter((s) => s.order && !s.order.has_report).length;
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
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/40 text-left text-xs font-semibold text-muted-foreground">
                    <th className="px-3 py-2.5">Received</th>
                    <th className="px-3 py-2.5">Patient</th>
                    <th className="px-3 py-2.5">Study</th>
                    <th className="px-3 py-2.5 text-right">Images</th>
                    <th className="px-3 py-2.5">Report</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => {
                    const at = receivedAt(s);
                    const o = s.order;
                    const who = s.app_patient ? { id: o?.id ?? 0, patient_name: s.app_patient.name, patient_mrn: s.app_patient.mrn } : null;
                    return (
                      <tr key={s.id} onClick={o && who ? () => onOpenOrder({ ...who, id: o.id }, "report") : undefined}
                        className={cn("border-b last:border-0 align-top hover:bg-muted/30", o && who && "cursor-pointer")}>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          {at ? at.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—"}
                          <div className="text-xs text-muted-foreground">{at ? at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : ""}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium">{s.app_patient?.name ?? s.patient_name ?? "Unknown"}</div>
                          <div className="font-mono text-xs text-muted-foreground">{s.app_patient?.mrn ?? s.patient_id ?? ""}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {s.modalities.map((m) => <Badge key={m} variant="outline" className="text-[11px]">{m}</Badge>)}
                            <span>{o?.test_name ?? (s.description || "Study")}</span>
                          </div>
                          {o && <div className="text-xs text-muted-foreground">Order #{o.id}{o.linked ? "" : " · matched by date"}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{s.images ?? "—"}</td>
                        <td className="px-3 py-2.5"><ReportState s={s} /></td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                            {o && who && (
                              <Button size="sm" variant={o.has_report ? "default" : "outline"} className="h-8 gap-1" title="The patient's scan panel, as on the Worklist: details, images and report, history"
                                onClick={() => onOpenOrder({ ...who, id: o.id }, "report")}>
                                <PanelRightOpen className="h-3.5 w-3.5" />Open
                              </Button>
                            )}
                            <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => void openImages(s as any, undefined, { beside: true })}>
                              <ImageIcon className="h-3.5 w-3.5" />Images
                            </Button>
                            {o && who && !o.has_report && (
                              <Button size="sm" className="h-8 gap-1" onClick={() => onOpenOrder({ ...who, id: o.id }, "report", "edit")}>
                                <PenLine className="h-3.5 w-3.5" />Write report
                              </Button>
                            )}
                            {o && who && o.has_report && !o.verified && (
                              <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => onOpenOrder({ ...who, id: o.id }, "report")}>
                                <FileText className="h-3.5 w-3.5" />Verify
                              </Button>
                            )}
                            {s.app_patient ? (
                              <Button size="sm" variant="ghost" className="h-8 gap-1" title="Open the patient's record"
                                onClick={() => navigate(`/hospital/patients/${s.app_patient!.mrn}`)}>
                                <UserRound className="h-3.5 w-3.5" />Record
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" className="h-8 gap-1" title="Correct the Patient ID on the Image server tab"
                                onClick={() => navigate("/hospital/radiology?tab=images")}>
                                <ExternalLink className="h-3.5 w-3.5" />Fix ID
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}


import { useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import {
  Activity, FileText, Pill, FlaskConical, ScanLine, Receipt, Droplets, ClipboardList, BellRing,
  Scissors, Stethoscope, HeartPulse, Loader2, Image as ImageIcon, Syringe, PackageCheck, ShoppingBasket,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { openImages } from "@/components/radiology/PatientImages";
import { OpenScannedNote } from "@/components/patient/ScannedNotes";
import { cleanNoteText } from "@/lib/note-text";

type Item = {
  kind: string; at: string; title: string; detail?: string | null; by?: string | null;
  status?: string | null; ref?: Record<string, any> | null;
};

const KIND: Record<string, { icon: any; tone: string; group: string }> = {
  vitals:       { icon: HeartPulse,    tone: "text-teal-600 bg-teal-500/10",     group: "vitals" },
  note:         { icon: Stethoscope,   tone: "text-blue-600 bg-blue-500/10",     group: "notes" },
  nursing_note: { icon: FileText,      tone: "text-rose-600 bg-rose-500/10",     group: "notes" },
  diagnosis:    { icon: ClipboardList, tone: "text-indigo-600 bg-indigo-500/10", group: "notes" },
  prescription: { icon: Pill,          tone: "text-violet-600 bg-violet-500/10", group: "drugs" },
  dispensed:    { icon: PackageCheck,  tone: "text-violet-600 bg-violet-500/10", group: "drugs" },
  dose:         { icon: Syringe,       tone: "text-violet-600 bg-violet-500/10", group: "drugs" },
  lab:          { icon: FlaskConical,  tone: "text-amber-600 bg-amber-500/10",   group: "labs" },
  lab_result:   { icon: FlaskConical,  tone: "text-amber-700 bg-amber-500/15",   group: "labs" },
  scan:         { icon: ScanLine,      tone: "text-sky-600 bg-sky-500/10",       group: "scans" },
  scan_report:  { icon: ScanLine,      tone: "text-sky-700 bg-sky-500/15",       group: "scans" },
  charge:       { icon: Receipt,       tone: "text-slate-600 bg-slate-500/10",   group: "charges" },
  fluid:        { icon: Droplets,      tone: "text-cyan-600 bg-cyan-500/10",     group: "vitals" },
  care_plan:    { icon: ClipboardList, tone: "text-rose-600 bg-rose-500/10",     group: "notes" },
  requisition:  { icon: ShoppingBasket, tone: "text-violet-600 bg-violet-500/10", group: "drugs" },
  prompt:       { icon: BellRing,      tone: "text-orange-600 bg-orange-500/10", group: "notes" },
  surgery:      { icon: Scissors,      tone: "text-red-600 bg-red-500/10",       group: "surgery" },
};

const FILTERS: { key: string; label: string }[] = [
  { key: "all", label: "All" }, { key: "vitals", label: "Vitals" }, { key: "notes", label: "Notes" },
  { key: "drugs", label: "Drugs" }, { key: "labs", label: "Labs" }, { key: "scans", label: "Scans" },
  { key: "surgery", label: "Surgery" },
  { key: "charges", label: "Charges" },
];

function dayLabel(d: Date): string {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(d); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - that.getTime()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

const itemKey = (i: Item) => `${i.kind}:${i.ref?.result_id ?? i.ref?.id ?? ""}:${i.at}`;

/**
 * Everything done on a stay, newest first: vitals, notes, drugs, labs, scans and
 * charges. Refreshes on its own (and when the ward saves something), and marks
 * what arrived since the page was opened.
 */
export function StayActivity({ encounterId, patientMrn, live = true, withoutNotes = false }: {
  /** One visit, or the several records an earlier day was stored as. */
  encounterId: number | string | (number | string)[]; patientMrn?: string;
  /** Off for a past visit: nothing new will arrive. */
  live?: boolean;
  /** Where the notes are already written out above. */
  withoutNotes?: boolean;
}) {
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const seen = useRef<Set<string> | null>(null);

  const ids = Array.isArray(encounterId) ? encounterId : [encounterId];
  const qs = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["stay-activity", String(id)],
      queryFn: () => api.hospital.queue.activity(id),
      refetchInterval: live ? 15_000 : (false as const),
      staleTime: live ? 0 : 300_000,
    })),
  });
  const loading = qs.some((x) => x.isLoading);
  const fetching = qs.some((x) => x.isFetching);
  useRealtimeChannel("encounter_updates", () => { qs.forEach((x) => void x.refetch()); }, live);

  const stamp = qs.map((x) => x.dataUpdatedAt).join();
  const items: Item[] = useMemo(() => qs.flatMap((x) => (x.data?.items ?? []) as Item[])
    .filter((i) => !withoutNotes || !["note", "nursing_note"].includes(i.kind))
    .sort((a, b) => String(b.at).localeCompare(String(a.at))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [stamp, withoutNotes]);
  // What was there when the page opened; anything after that is marked new.
  if (seen.current === null && !loading) seen.current = new Set(items.map(itemKey));

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: items.length };
    for (const i of items) {
      const g = KIND[i.kind]?.group ?? "notes";
      c[g] = (c[g] ?? 0) + 1;
    }
    return c;
  }, [items]);

  const shown = filter === "all" ? items : items.filter((i) => (KIND[i.kind]?.group ?? "notes") === filter);
  const days: { label: string; rows: Item[] }[] = [];
  for (const i of shown) {
    const label = dayLabel(new Date(i.at));
    const last = days[days.length - 1];
    if (last && last.label === label) last.rows.push(i); else days.push({ label, rows: [i] });
  }

  if (loading) {
    return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {FILTERS.filter((f) => f.key === "all" || counts[f.key]).map((f) => (
          <button key={f.key} type="button" onClick={() => setFilter(f.key)}
            className={cn("rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
              filter === f.key ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
            {f.label}<span className="ml-1 tabular-nums opacity-70">{counts[f.key] ?? 0}</span>
          </button>
        ))}
        {live && fetching && <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin self-center text-muted-foreground" />}
      </div>

      {shown.length === 0 ? (
        <p className="rounded-md border border-dashed py-8 text-center text-sm text-muted-foreground">
          {items.length === 0 ? live ? "Nothing has been recorded yet." : "Nothing else was recorded that day." : "Nothing of this kind yet."}
        </p>
      ) : days.map((d) => (
        <div key={d.label}>
          <p className="sticky top-0 z-10 bg-background/95 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{d.label}</p>
          <ol className="relative ml-3 border-l pl-4">
            {d.rows.map((i) => {
              const k = itemKey(i);
              const meta = KIND[i.kind] ?? { icon: Activity, tone: "text-muted-foreground bg-muted", group: "notes" };
              const Icon = meta.icon;
              const isNew = seen.current !== null && !seen.current.has(k);
              const long = (i.detail ?? "").length > 160 || (i.detail ?? "").split("\n").length > 3;
              return (
                <li key={k} className={cn("relative mb-2 rounded-md px-2 py-1.5", isNew && "bg-emerald-500/10 ring-1 ring-emerald-500/40")}>
                  <span className={cn("absolute -left-[27px] top-1.5 flex h-5 w-5 items-center justify-center rounded-full ring-2 ring-background", meta.tone)}>
                    <Icon className="h-3 w-3" />
                  </span>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {new Date(i.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <span className="text-sm font-medium">{i.title}</span>
                    {i.status && (
                      <Badge variant="outline" className={cn("h-4 px-1.5 text-[10px] capitalize",
                        i.status === "critical" && "border-red-500/50 bg-red-500/10 text-red-700")}>
                        {i.status.replace(/_/g, " ")}
                      </Badge>
                    )}
                    {isNew && <Badge className="h-4 bg-emerald-600 px-1.5 text-[10px]">new</Badge>}
                  </div>
                  {i.detail && (
                    <button type="button" className="block w-full text-left" disabled={!long}
                            onClick={() => setOpen((o) => ({ ...o, [k]: !o[k] }))}>
                      <p className={cn("whitespace-pre-wrap text-sm leading-relaxed text-foreground", long && !open[k] && "line-clamp-3")}>{cleanNoteText(i.detail)}</p>
                      {long && <span className="text-[11px] text-primary">{open[k] ? "Show less" : "Show more"}</span>}
                    </button>
                  )}
                  <div className="flex items-center gap-2">
                    {i.ref?.document_id && <OpenScannedNote id={i.ref.document_id} className="mt-1 h-6" />}
                    {i.by && <span className="text-[11px] text-muted-foreground">by {i.by}</span>}
                    {(i.kind === "scan_report" || (i.kind === "scan" && !["ordered", "scheduled"].includes(String(i.status)))) && patientMrn && (
                      <Button size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-[11px]" onClick={() => void openImages(undefined, patientMrn)}>
                        <ImageIcon className="h-3 w-3" /> Images
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}

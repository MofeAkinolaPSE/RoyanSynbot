import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight, Download, History, Loader2, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PrescriptionDetail } from "@/components/pharmacy/PrescriptionDetail";
import { PickBox, PrintTogetherBar, ViewReportButton } from "@/components/reports/ResultReport";
import { EncounterStoryPanel } from "@/components/patient/EncounterStoryPanel";
import { PANEL_WIDTH } from "@/components/shared/panel-shared";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { downloadCsv, today } from "@/lib/books-api";
import { cn } from "@/lib/utils";

export type HistoryDept = "pharmacy" | "lab" | "radiology" | "theatre" | "immunisation" | "clinics";

const WORDS: Record<HistoryDept, { one: string; many: string; item: string; detail: string; who: string }> = {
  pharmacy: { one: "prescription", many: "prescriptions", item: "Drugs", detail: "Dose", who: "Prescribed by" },
  lab: { one: "test", many: "tests", item: "Test", detail: "Result", who: "Ordered by" },
  radiology: { one: "scan", many: "scans", item: "Scan", detail: "Impression", who: "Referred by" },
  theatre: { one: "operation", many: "operations", item: "Procedure", detail: "Details", who: "Surgeon" },
  immunisation: { one: "vaccine", many: "vaccines", item: "Vaccine", detail: "Details", who: "Given by" },
  clinics: { one: "visit", many: "visits", item: "Clinic", detail: "Reason", who: "Doctor" },
};
const PAGE = 50;

export function historyDate(v?: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  const dayOnly = d.getUTCHours() === 0 && d.getUTCMinutes() === 0;   // Hope kept only the day for these
  return d.toLocaleString("en-GB", dayOnly ? { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }
    : { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * Everything a department has done, Hope's ten years included (client, 17 Dec 2026). A row opens that patient's history
 * here; each entry opens the story of the visit around it: what was found, ordered, given and paid.
 */
export function DepartmentHistory({ dept, specialty }: { dept: HistoryDept; specialty?: string }) {
  const w = WORDS[dept];
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(0);
  const [patient, setPatient] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { const t = setTimeout(() => { setSearch(text.trim()); setPage(0); }, 350); return () => clearTimeout(t); }, [text]);

  const filters = { search: search || undefined, date_from: from || undefined, date_to: to || undefined, specialty };
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ["dept-history", dept, filters, page],
    queryFn: () => api.hospital.clinical.deptHistory(dept, { ...filters, limit: PAGE, offset: page * PAGE }),
    placeholderData: keepPreviousData,
  });
  const rows: any[] = data?.rows ?? [];

  const csv = async () => {
    setSaving(true);
    try {
      const all = await api.hospital.clinical.deptHistory(dept, { ...filters, limit: 5000 });
      saveCsv(dept, all.rows, `${dept}-history-${today()}`);
      if (all.more) toast({ title: "The file holds the newest 5,000", description: "Choose shorter dates to get the rest." });
    } catch (e: any) { toast({ title: "Could not make the file", description: e?.message, variant: "destructive" }); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="relative w-full sm:w-80">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 pl-8" placeholder={`Patient, MRN, card number or ${w.item.toLowerCase()}`} value={text} onChange={(e) => setText(e.target.value)} aria-label="Search the history" />
        </div>
        <label className="text-xs">From<Input type="date" className="h-9 w-[150px]" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} /></label>
        <label className="text-xs">To<Input type="date" className="h-9 w-[150px]" value={to} onChange={(e) => { setTo(e.target.value); setPage(0); }} /></label>
        {(text || from || to) && <Button variant="ghost" size="sm" className="h-9 gap-1" onClick={() => { setText(""); setFrom(""); setTo(""); }}><X className="h-3.5 w-3.5" /> Clear</Button>}
        <Button variant="outline" size="sm" className="h-9 gap-1.5 sm:ml-auto" disabled={saving || rows.length === 0} onClick={() => void csv()}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} CSV
        </Button>
      </div>

      <div className={cn("rounded-lg border bg-card", isFetching && !isLoading && "opacity-70")}>
        {isLoading ? <p className="flex items-center justify-center gap-2 py-14 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> Opening the history…</p>
          : error ? <p className="py-12 text-center text-sm text-destructive">The history could not be opened. {(error as any)?.message}</p>
          : (
            <Table>
              <TableHeader><TableRow>
                <TableHead className="w-[170px]">Date</TableHead><TableHead className="w-[220px]">Patient</TableHead><TableHead>{w.item}</TableHead>
                <TableHead className="hidden lg:table-cell">{w.detail}</TableHead><TableHead className="hidden w-[170px] md:table-cell">{w.who}</TableHead><TableHead className="w-8" />
              </TableRow></TableHeader>
              <TableBody>
                {rows.length === 0 && <TableRow><TableCell colSpan={6} className="py-12 text-center text-muted-foreground">No {w.many} match.</TableCell></TableRow>}
                {rows.map((r) => (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => setPatient(r)}>
                    <TableCell className="align-top text-sm">{historyDate(r.at)}</TableCell>
                    <TableCell className="align-top">
                      <button type="button" className="text-left text-sm font-medium hover:underline" onClick={() => setPatient(r)}>{r.patient_name || "Unnamed"}</button>
                      <p className="font-mono text-xs text-muted-foreground"><Mrn v={r.mrn} /></p>
                    </TableCell>
                    <TableCell className="align-top text-sm"><span className="line-clamp-3">{r.item}</span></TableCell>
                    <TableCell className="hidden align-top text-xs text-muted-foreground lg:table-cell"><span className="line-clamp-2">{r.detail || "—"}</span></TableCell>
                    <TableCell className="hidden align-top text-xs text-muted-foreground md:table-cell">{r.who_name ?? "—"}</TableCell>
                    <TableCell className="align-top"><ChevronRight className="h-4 w-4 text-muted-foreground" /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
      </div>
      {(page > 0 || data?.more) && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Newer</Button>
          <span className="text-muted-foreground">Page {page + 1}</span>
          <Button variant="outline" size="sm" disabled={!data?.more} onClick={() => setPage((p) => p + 1)}>Older</Button>
        </div>
      )}
      {patient && <PatientDeptHistory dept={dept} patient={patient} onClose={() => setPatient(null)} />}
    </div>
  );
}

/** For pages laid out without tabs: the same history behind a button in the page header. */
export function HistoryButton({ dept, specialty, title }: { dept: HistoryDept; specialty?: string; title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setOpen(true)}><History className="h-4 w-4" /> History</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92vh] max-w-[min(1200px,96vw)] overflow-y-auto">
          <DialogHeader><DialogTitle className="flex items-center gap-2 text-base"><History className="h-4 w-4 text-primary" /> {title}</DialogTitle></DialogHeader>
          {open && <DepartmentHistory dept={dept} specialty={specialty} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function saveCsv(dept: HistoryDept, rows: any[], name: string) {
  const w = WORDS[dept];
  downloadCsv(`${name}.csv`, rows.map((r) => ({ ...r, date: r.at ? String(r.at).slice(0, 16).replace("T", " ") : "", source: r.from_hope ? "Hope" : "Roy" })), [
    { key: "date", label: "Date" }, { key: "patient_name", label: "Patient" }, { key: "mrn", label: "MRN" }, { key: "card_number", label: "Card number" },
    { key: "item", label: w.item }, { key: "detail", label: w.detail }, { key: "who_name", label: w.who }, { key: "status", label: "Status" }, { key: "source", label: "Recorded in" }]);
}

/** One patient's history in one department; each entry opens the visit around it. */
export function PatientDeptHistory({ dept, patient, onClose }: { dept: HistoryDept; patient: any; onClose: () => void }) {
  const [story, setStory] = useState<number | null>(null);
  if (story) return <EncounterStoryPanel encounterId={story} patientName={patient.patient_name} patientMrn={patient.mrn} onClose={() => setStory(null)} />;
  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className={cn(PANEL_WIDTH.default, "flex flex-col overflow-y-auto p-0")}>
        <SheetHeader className="border-b px-5 pb-4 pt-5">
          <SheetTitle className="text-base">{patient.patient_name}</SheetTitle>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="outline" className="font-mono"><Mrn v={patient.mrn} /></Badge>
            {patient.card_number && <Badge variant="outline">Card {patient.card_number}</Badge>}
            <a className="font-medium text-primary hover:underline" href={`#/hospital/patients/${patient.mrn}`}>Open the full record</a>
          </div>
        </SheetHeader>
        <div className="p-5"><PatientHistoryList dept={dept} patientId={patient.patient_id} patientName={patient.patient_name} highlight={patient.id} onStory={setStory} /></div>
      </SheetContent>
    </Sheet>
  );
}

/** The list itself, also used inside the department side panels. */
export function PatientHistoryList({ dept, patientId, patientName, highlight, onStory }: {
  dept: HistoryDept; patientId: number | string; patientName?: string; highlight?: string; onStory: (encounterId: number) => void;
}) {
  const w = WORDS[dept];
  const [rx, setRx] = useState<string | null>(null);        // a prescription opened in full
  const [picked, setPicked] = useState<string[]>([]);       // lab results ticked to print as one report (30 Dec 2026)
  const { data, isLoading, error } = useQuery({
    queryKey: ["dept-history", dept, "patient", String(patientId)],
    queryFn: () => api.hospital.clinical.deptHistory(dept, { patient_id: Number(patientId), limit: 300 }),
    enabled: !!patientId,
  });
  const rows: any[] = data?.rows ?? [];
  if (isLoading) return <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Opening the history…</p>;
  if (error) return <p className="py-6 text-sm text-destructive">The history could not be opened.</p>;
  if (!rows.length) return <p className="py-8 text-center text-sm text-muted-foreground">No earlier {w.many} for this patient.</p>;
  // results written in Roy print as a report; several can be ticked and printed together
  const printable = dept === "lab" ? rows.filter((r) => !String(r.id).startsWith("h")) : [];
  const latestDay = String(printable[0]?.at ?? "").slice(0, 10);
  const sameDay = latestDay ? printable.filter((r) => String(r.at ?? "").startsWith(latestDay)) : [];
  const pick = (id: string, on: boolean) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold"><History className="h-4 w-4 text-primary" /> {rows.length}{data?.more ? "+" : ""} {rows.length === 1 ? w.one : w.many}</p>
        <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => saveCsv(dept, rows, `${dept}-${(patientName ?? "patient").replace(/\s+/g, "-").toLowerCase()}`)}><Download className="h-3.5 w-3.5" /> CSV</Button>
      </div>
      {printable.length > 1 && (
        <PrintTogetherBar picked={picked} onClear={() => setPicked([])}
          quick={sameDay.length > 1 ? { label: `Tick the ${sameDay.length} from ${historyDate(sameDay[0].at).split(",")[0]}`, onPick: () => setPicked(sameDay.map((r) => String(r.id))) } : null} />
      )}
      <ol className="space-y-2">
        {rows.map((r) => (
          <li key={r.id} className={cn("rounded-md border bg-card p-3", r.id === highlight && "border-primary bg-primary/5", dept === "pharmacy" && "cursor-pointer transition-colors hover:border-primary/60 hover:bg-primary/5")}
            onClick={dept === "pharmacy" ? () => setRx(r.id) : undefined}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-sm font-semibold">{historyDate(r.at)}</span>
              <span className="text-xs capitalize text-muted-foreground">{String(r.status ?? "").replace(/_/g, " ")}</span>
            </div>
            {dept === "pharmacy" && r.from_hope
              ? <ul className="mt-1 list-disc pl-5 text-sm">{String(r.item).split(", ").map((d, i) => <li key={i}>{d}</li>)}</ul>
              : <p className="mt-1 text-sm">{r.item}</p>}
            {r.detail && <p className="mt-0.5 whitespace-pre-line text-xs text-muted-foreground">{r.detail}</p>}
            {r.who_name && <p className="mt-0.5 text-xs text-muted-foreground">{w.who} {r.who_name}</p>}
            {dept === "lab" && !String(r.id).startsWith("h") && <ViewReportButton kind="lab" orderIds={[r.id]} className="mr-3 mt-2 h-7 text-xs" />}
            {dept === "lab" && printable.length > 1 && !String(r.id).startsWith("h") && <PickBox checked={picked.includes(String(r.id))} onChange={(on) => pick(String(r.id), on)} />}
            {dept === "radiology" && <ViewReportButton kind="scan" orderIds={[r.id]} className="mr-3 mt-2 h-7 text-xs" />}
            {dept === "pharmacy" && <button type="button" onClick={(e) => { e.stopPropagation(); setRx(r.id); }} className="mr-4 mt-2 text-xs font-medium text-primary hover:underline">Open the details</button>}
            {r.encounter_id && (
              <button type="button" onClick={(e) => { e.stopPropagation(); onStory(Number(r.encounter_id)); }} className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                What happened on this visit <ChevronRight className="h-3 w-3" />
              </button>
            )}
          </li>
        ))}
      </ol>
      {dept === "pharmacy" && <PrescriptionDetail id={rx} patientName={patientName} onClose={() => setRx(null)} onStory={(id) => { setRx(null); onStory(id); }} />}
    </div>
  );
}

/**
 * The notes doctors wrote on paper and somebody uploaded, on the patient's record (PCE) and in the consultation: one row a page,
 * read in a window over the record, with the next and previous page beside it (client, 18 Dec 2026).
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ExternalLink, Eye, FileImage, Loader2, Upload, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const KIND: Record<string, string> = { physician_note: "Doctor's note", nursing_note: "Nursing note", consent_form: "Signed consent form",
  outside_result: "Result from outside", referral: "Referral letter", other: "Document" };
const day = (v?: string | null) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" }) : "");
const title = (d: any) => KIND[d.kind] ?? "Document";
const about = (d: any) => [d.written_by && `written by ${d.written_by}`, day(d.document_date ?? d.created_at), d.uploaded_by_name && `uploaded by ${d.uploaded_by_name}`].filter(Boolean).join(" · ");

export function useUploadedNotes(patientId?: number | string | null) {
  const q = useQuery({ queryKey: ["patient-documents-index", Number(patientId)], queryFn: () => api.hospital.clinical.listPatientDocuments(Number(patientId)),
    enabled: !!Number(patientId), staleTime: 15_000, refetchOnMount: "always" });
  const docs: any[] = ((q.data as any)?.documents ?? []).filter((d: any) => d.has_file);
  return docs.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

export function UploadedNoteViewer({ docs, at, onAt }: { docs: any[]; at: number | null; onAt: (i: number | null) => void }) {
  const d = at == null ? null : docs[at];
  const [full, setFull] = useState(false);
  const file = useQuery({ queryKey: ["uploaded-note-file", d?.id], queryFn: () => api.hospital.clinical.scannedNoteFile(d.id), enabled: !!d, staleTime: 600_000, retry: 1 });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setFull(false);
    if (!d || !file.data) { setUrl(null); return; }
    const u = URL.createObjectURL(file.data as Blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [d?.id, file.data]);      // eslint-disable-line react-hooks/exhaustive-deps
  const pdf = d?.mime_type === "application/pdf";
  return (
    <Dialog open={!!d} onOpenChange={(o) => { if (!o) onAt(null); }}>
      <DialogContent className="flex h-[94vh] max-w-5xl flex-col gap-3">
        {d && <>
          <DialogHeader>
            <DialogTitle>{title(d)}</DialogTitle>
            <DialogDescription>{about(d)}{d.comment ? ` · ${d.comment}` : ""}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            {docs.length > 1 && <>
              <Button size="sm" variant="outline" disabled={at === 0} onClick={() => onAt(at! - 1)}><ChevronLeft className="h-4 w-4" /> Newer</Button>
              <span className="text-sm tabular-nums text-muted-foreground">{at! + 1} of {docs.length}</span>
              <Button size="sm" variant="outline" disabled={at === docs.length - 1} onClick={() => onAt(at! + 1)}>Older <ChevronRight className="h-4 w-4" /></Button>
            </>}
            {url && !pdf && <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setFull((x) => !x)}>
              {full ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />} {full ? "Fit the window" : "Enlarge"}</Button>}
            {url && <Button size="sm" variant="outline" className="gap-1.5" onClick={() => window.open(url, "_blank")}><ExternalLink className="h-4 w-4" /> Open in a new tab</Button>}
          </div>
          <div className="min-h-0 flex-1 overflow-auto rounded-md border bg-muted/40">
            {file.isError ? <p className="p-4 text-sm text-red-600">{(file.error as any)?.message ?? "The page could not be opened"}</p>
              : !url ? <div className="flex h-full items-center justify-center"><Loader2 className="h-6 w-6 animate-spin" /></div>
              : pdf ? <iframe title={title(d)} src={url} className="h-full w-full" />
              : <img src={url} alt={title(d)} onClick={() => setFull((x) => !x)}
                  className={cn("mx-auto", full ? "max-w-none cursor-zoom-out" : "h-full w-full cursor-zoom-in object-contain")} style={full ? { width: "160%" } : undefined} />}
          </div>
        </>}
      </DialogContent>
    </Dialog>
  );
}

export function UploadedNotes({ patientId, encounterId, onUpload, showEmpty, className }: {
  patientId?: number | string | null;
  /** The visit now open: its pages are marked. */
  encounterId?: number | string | null;
  onUpload?: () => void; showEmpty?: boolean; className?: string;
}) {
  const docs = useUploadedNotes(patientId);
  const [at, setAt] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  if (!docs.length && !showEmpty) return null;
  return (
    <section data-tour-id="uploaded-notes" className={cn("rounded-lg border bg-card", className)}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <FileImage className="h-4 w-4 text-primary" />
        <p className="flex-1 text-sm font-semibold">Uploaded notes ({docs.length})</p>
        {onUpload && <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={onUpload}><Upload className="h-3.5 w-3.5" /> Upload doctor's note</Button>}
      </div>
      {!docs.length && <p className="border-t px-3 py-2 text-sm text-muted-foreground">No paper note has been uploaded for this patient.</p>}
      {(all ? docs : docs.slice(0, 5)).map((d, i) => (
        <button key={d.id} type="button" onClick={() => setAt(i)} className="flex w-full items-center gap-3 border-t px-3 py-2 text-left text-sm hover:bg-muted/60">
          <span className="min-w-0 flex-1">
            <span className="font-medium">{title(d)}</span>
            {encounterId != null && String(d.encounter_id) === String(encounterId) && <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">This visit</span>}
            <span className="block truncate text-xs text-muted-foreground">{about(d)}{d.comment ? ` · ${d.comment}` : ""}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1 font-medium text-primary"><Eye className="h-4 w-4" /> View</span>
        </button>
      ))}
      {docs.length > 5 && <button type="button" onClick={() => setAll((x) => !x)} className="w-full border-t px-3 py-2 text-sm font-medium text-primary hover:bg-muted/60">{all ? "Show fewer" : `Show all ${docs.length}`}</button>}
      <UploadedNoteViewer docs={docs} at={at} onAt={setAt} />
    </section>
  );
}

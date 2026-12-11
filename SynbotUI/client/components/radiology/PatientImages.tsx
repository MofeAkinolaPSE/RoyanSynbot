/**
 * A patient's X-ray / CT images (ScanCare PACS, Dec 2026).
 *
 * The consoles send every study to the app's image server, tagged with the Patient ID the radiographer typed: the
 * MRN. This lists that patient's studies, newest first, including old ones fetched from the previous server, and
 * opens them in the viewer in a new tab. On a Scancare order it marks the study that belongs to the order (linked,
 * or with the order number as its accession number) and lets radiology link one.
 */
import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, ImageIcon, Link2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthProvider";
import { api, type PacsStudy } from "@/lib/api-client";
import { apiUrl } from "@/lib/api-base";

const VIEW_ROLES = ["admin", "management", "ops", "doctor", "nurse", "radiology", "physiotherapist"];
const LINK_ROLES = ["admin", "management", "radiology", "doctor"];

const day = (d?: string) => (d && d.length === 8 ? new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`) : null);
const fmt = (d?: string) => day(d)?.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) ?? "date not recorded";

/** Open one study (or all of a patient's, by MRN) in the viewer. The tab opens first so the browser does not block it. */
/*  beside (11 Dec 2026): a window of its own over the left of the screen, clear of the side panel, so the images and
 *  the report (or the report being written) sit side by side; the same window is reused for the next study. */
export async function openImages(study?: PacsStudy, mrn?: string, opts?: { beside?: boolean }) {
  const tab = opts?.beside ? openBeside() : window.open("about:blank", "_blank");
  try {
    const s = await api.hospital.radiology.viewerSession();
    const qs = study ? `study=${encodeURIComponent(study.study_uid)}` : `patient=${encodeURIComponent(mrn ?? "")}`;
    const url = apiUrl(`${s.viewer_path}?${qs}`);
    if (tab) tab.location.href = url; else window.open(url, "_blank");
  } catch (e: any) {
    tab?.close();
    toast.error(e?.message || "The images could not be opened");
  }
}

/** The viewer window, placed over the left of the screen and leaving the right-hand side panel (~680px) clear. */
function openBeside(): Window | null {
  const panel = Math.min(720, Math.round(window.outerWidth * 0.45));
  const width = Math.max(600, window.outerWidth - panel);
  const features = `popup=yes,left=${window.screenX},top=${window.screenY},width=${width},height=${window.outerHeight}`;
  const w = window.open("about:blank", "scancare-viewer", features);
  w?.focus();
  return w;
}

export function PatientImages({ patientId, orderId, compact, waiting }: {
  patientId?: number | string; orderId?: number | string; compact?: boolean;
  /** The scan has started: poll the image server and link the study as soon as it arrives (walkthrough, 8 Dec 2026). */
  waiting?: boolean;
}) {
  const qc = useQueryClient();
  const { roles } = useAuth();
  const allowed = roles.some((r) => VIEW_ROLES.includes(r));
  const canLink = !!orderId && roles.some((r) => LINK_ROLES.includes(r));
  const key = ["patient-images", orderId ? `o${orderId}` : `p${patientId}`];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.hospital.radiology.images(orderId ? { order_id: orderId } : { patient_id: patientId }),
    enabled: allowed && !!(orderId || patientId),
    staleTime: 30_000,
    retry: false,
    refetchInterval: waiting ? 10_000 : false,
  });
  const link = useMutation({
    mutationFn: (uid: string | null) => api.hospital.radiology.linkImages(orderId!, uid),
    onSuccess: () => { toast.success("Images linked to this order"); void qc.invalidateQueries({ queryKey: key }); },
    onError: (e: any) => toast.error(e?.message || "Could not link"),
  });

  // Started scan: the first study that arrives for this MRN on the order's day is attached to the order by itself.
  const studiesNow = q.data?.studies ?? [];
  const linked = studiesNow.some((s) => s.this_order);
  const arrived = studiesNow.find((s) => s.same_day);
  useEffect(() => {
    if (waiting && canLink && !linked && arrived && !link.isPending) link.mutate(arrived.study_uid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, canLink, linked, arrived?.study_uid]);

  if (!allowed) return null;
  const waitingBanner = waiting && !linked && (
    <p className="mb-1.5 flex items-center gap-2 rounded-md border border-dashed border-primary/40 bg-primary/5 p-2 text-xs text-primary">
      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for images from the image server (matched by MRN{q.data?.mrn ? ` ${q.data.mrn}` : ""})...
    </p>
  );
  if (q.isLoading) return <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Looking for images...</p>;
  if (q.isError) return <p className="text-xs text-muted-foreground">Images are not available right now: {(q.error as any)?.message}</p>;
  const studies = q.data?.studies ?? [];
  const mrn = q.data?.mrn;
  if (!studies.length)
    return waitingBanner || (
      <p className="text-xs text-muted-foreground">
        No images yet for {mrn ? <span className="font-mono">{mrn}</span> : "this patient"}. They appear here once the X-ray or CT
        machine sends them with this MRN as the Patient ID.
      </p>
    );
  const shown = compact ? studies.slice(0, 5) : studies;
  return (
    <div className="space-y-1.5">
      {waitingBanner}
      {shown.map((s) => (
        <div key={s.id} className={`flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs ${s.this_order ? "border-primary/50 bg-primary/5" : ""}`}>
          <ImageIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-foreground">
              {s.description || "Study"} {s.modalities.length > 0 && <span className="text-muted-foreground">· {s.modalities.join(", ")}</span>}
            </div>
            <div className="text-muted-foreground">
              {fmt(s.date)}{s.images ? ` · ${s.images} image${s.images === 1 ? "" : "s"}` : ""}{s.institution ? ` · ${s.institution}` : ""}
            </div>
          </div>
          {s.this_order && <Badge variant="outline" className="border-primary/40 text-primary">This order</Badge>}
          {!s.this_order && s.same_day && <Badge variant="outline">Same day as the order</Badge>}
          {canLink && !s.this_order && (
            <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" disabled={link.isPending}
                    onClick={() => link.mutate(s.study_uid)} title="Mark these images as the ones taken for this order">
              <Link2 className="h-3 w-3" />Link to order
            </Button>
          )}
          <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => void openImages(s, undefined, { beside: true })}>
            <ExternalLink className="h-3 w-3" />View images
          </Button>
        </div>
      ))}
      {compact && studies.length > shown.length && (
        <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => void openImages(undefined, mrn, { beside: true })}>
          All {studies.length} studies in the viewer
        </Button>
      )}
    </div>
  );
}

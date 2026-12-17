import { Mrn } from "@/components/shared/Mrn";
/**
 * Radiology > Image server (ScanCare PACS, Dec 2026): the app's own image server, for admin and management.
 *
 *  - Status: is it running, how many studies, when the last one arrived, and the three settings every X-ray / CT
 *    console needs (this server's IP, the port, our AE title).
 *  - Old images: register the old PACS server (or a console) as a source, test it, see what it holds for a date
 *    range, and fetch it in the background.
 *  - Not matched: studies whose Patient ID is no patient's MRN (mistyped, or not registered yet), with a fix: find
 *    the patient or register them (FixPatientDialog).
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, DownloadCloud, ExternalLink, Loader2, PlugZap, Server, Trash2, UserPlus, XCircle } from "lucide-react";
import { FixPatientDialog, type UnknownStudy } from "@/components/radiology/FixPatientDialog";
import { openImages } from "@/components/radiology/PatientImages";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api-client";

const fmtDate = (d?: string) => (d && d.length >= 8 ? `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}` : "-");
const fmtWhen = (d?: string) => (d && d.length >= 15 ? `${fmtDate(d)} ${d.slice(9, 11)}:${d.slice(11, 13)}` : fmtDate(d));

export function ImageServerCard() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["pacs-status"], queryFn: () => api.hospital.radiology.imageServer(), refetchInterval: 30_000 });
  const sources = useQuery({ queryKey: ["pacs-sources"], queryFn: () => api.hospital.radiology.imageSources(), enabled: !!status.data?.online });
  const jobs = useQuery({ queryKey: ["pacs-jobs"], queryFn: () => api.hospital.radiology.imageServerJobs(), enabled: !!status.data?.online,
    refetchInterval: (q) => ((q.state.data?.jobs ?? []).some((j) => j.state === "Running" || j.state === "Pending") ? 3000 : 30_000) });
  const unmatched = useQuery({ queryKey: ["pacs-unmatched"], queryFn: () => api.hospital.radiology.imageServerUnmatched(), enabled: !!status.data?.online });
  const recent = useQuery({ queryKey: ["pacs-recent"], queryFn: () => api.hospital.radiology.imageServerRecent(), enabled: !!status.data?.online,
    refetchInterval: 30_000 });
  const refresh = () => ["pacs-status", "pacs-sources", "pacs-jobs", "pacs-unmatched", "pacs-recent"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));

  const s = status.data;
  return (
    <div className="space-y-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold"><Server className="h-4 w-4" />Image server (X-ray / CT images)</div>
        {status.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : s?.online
          ? <Badge variant="outline" className="border-emerald-500/40 text-emerald-600"><CheckCircle2 className="mr-1 h-3 w-3" />Running</Badge>
          : <Badge variant="outline" className="border-red-500/40 text-red-600"><XCircle className="mr-1 h-3 w-3" />Not reachable</Badge>}
      </div>
      {s && !s.online && <p className="text-xs text-red-600">{s.problem}</p>}

      {s && (
        <div className="grid gap-3 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-muted/40 p-3">
            <div className="mb-1 font-medium text-foreground">Set every X-ray / CT console to send to:</div>
            <div>Address (IP): <span className="font-mono font-semibold">{s.server_ip || "this server's IP"}</span></div>
            <div>Port: <span className="font-mono font-semibold">{s.dicom_port}</span></div>
            <div>AE title: <span className="font-mono font-semibold">{s.ae_title}</span></div>
            <p className="mt-1 text-muted-foreground">The radiographer types the patient's MRN as the Patient ID, so images land on the right record.</p>
          </div>
          {s.online && (
            <div className="rounded-lg bg-muted/40 p-3">
              <div>Studies: <span className="font-semibold">{s.studies ?? 0}</span> · images: <span className="font-semibold">{s.images ?? 0}</span> · patients: <span className="font-semibold">{s.patients ?? 0}</span></div>
              <div>Space used: <span className="font-semibold">{s.disk_mb ?? 0} MB</span></div>
              <div>Last study received: <span className="font-semibold">{s.last_received ? fmtWhen(s.last_received) : "none yet"}</span></div>
            </div>
          )}
        </div>
      )}

      {s?.online && <Received data={recent.data?.studies ?? []} loading={recent.isLoading} />}
      {s?.online && <Sources data={sources.data} onChange={refresh} />}
      {s?.online && (jobs.data?.jobs?.length ?? 0) > 0 && (
        <div className="space-y-1 text-xs">
          <div className="font-medium">Fetches of old images</div>
          {jobs.data!.jobs.slice(0, 6).map((j) => (
            <div key={j.id} className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className={j.state === "Success" ? "text-emerald-600" : j.state === "Failure" ? "text-red-600" : ""}>
                {j.state === "Success" ? "Done" : j.state === "Failure" ? "Failed" : `${j.progress}%`}
              </Badge>
              <span className="text-muted-foreground">started {fmtWhen(j.created)}</span>
              {j.error && <span className="text-red-600">{j.error}{j.details ? ` - ${j.details}` : ""}</span>}
            </div>
          ))}
        </div>
      )}
      {s?.online && <Unmatched data={unmatched.data?.studies ?? []} onChange={refresh} />}
    </div>
  );
}

function Sources({ data, onChange }: { data?: { sources: Array<{ name: string; ae_title: string; host: string; port: number }>; our_ae_title: string }; onChange: () => void }) {
  const blank = { name: "", ae_title: "", host: "", port: "104" };
  const [f, setF] = useState(blank);
  const [range, setRange] = useState<Record<string, { from: string; to: string; method: "C-MOVE" | "C-GET" }>>({});
  const [found, setFound] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: () => api.hospital.radiology.saveImageSource({ ...f, port: Number(f.port) }),
    onSuccess: () => { toast.success("Source saved"); setF(blank); onChange(); },
    onError: (e: any) => toast.error(e?.message || "Could not save"),
  });
  const del = useMutation({ mutationFn: (n: string) => api.hospital.radiology.deleteImageSource(n), onSuccess: onChange });
  const test = useMutation({
    mutationFn: (n: string) => api.hospital.radiology.testImageSource(n),
    onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message, { duration: 12000 })),
  });
  const r = (n: string) => range[n] ?? { from: "", to: "", method: "C-MOVE" as const };
  const search = useMutation({
    mutationFn: (n: string) => api.hospital.radiology.searchImageSource(n, { date_from: r(n).from || undefined, date_to: r(n).to || undefined }),
    onSuccess: (x, n) => setFound({ ...found, [n]: `${x.count} stud${x.count === 1 ? "y" : "ies"} found` }),
    onError: (e: any) => toast.error(e?.message || "The search failed", { duration: 12000 }),
  });
  const fetchAll = useMutation({
    mutationFn: (n: string) => api.hospital.radiology.fetchImageSource(n, { date_from: r(n).from || undefined, date_to: r(n).to || undefined, method: r(n).method }),
    onSuccess: (x) => { toast.success(x.count ? `Fetching ${x.count} studies in the background` : x.message || "Nothing to fetch"); onChange(); },
    onError: (e: any) => toast.error(e?.message || "The fetch failed", { duration: 12000 }),
  });
  const list = data?.sources ?? [];
  return (
    <div className="space-y-2">
      <div className="text-xs font-medium">Old images: sources to fetch from (the old PACS server, or a console that keeps its studies)</div>
      {list.length === 0 && <p className="text-xs text-muted-foreground">None yet. Add the old server with the IP, port and AE title their IT gives you.</p>}
      {list.map((m) => (
        <div key={m.name} className="space-y-2 rounded-lg border p-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{m.name}</span>
            <span className="font-mono text-muted-foreground">{m.ae_title} @ {m.host}:{m.port}</span>
            <div className="ml-auto flex gap-1">
              <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled={test.isPending} onClick={() => test.mutate(m.name)}>
                <PlugZap className="h-3 w-3" />Test connection
              </Button>
              <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => del.mutate(m.name)} title="Remove this source"><Trash2 className="h-3 w-3" /></Button>
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div><Label className="text-xs">From</Label><Input type="date" className="h-8 w-36 text-xs" value={r(m.name).from} onChange={(e) => setRange({ ...range, [m.name]: { ...r(m.name), from: e.target.value } })} /></div>
            <div><Label className="text-xs">To</Label><Input type="date" className="h-8 w-36 text-xs" value={r(m.name).to} onChange={(e) => setRange({ ...range, [m.name]: { ...r(m.name), to: e.target.value } })} /></div>
            <div>
              <Label className="text-xs">How</Label>
              <select className="h-8 rounded-md border bg-background px-2 text-xs" value={r(m.name).method}
                      onChange={(e) => setRange({ ...range, [m.name]: { ...r(m.name), method: e.target.value as "C-MOVE" | "C-GET" } })}>
                <option value="C-MOVE">It sends them to us (C-MOVE)</option>
                <option value="C-GET">We pull them (C-GET)</option>
              </select>
            </div>
            <Button size="sm" variant="outline" className="h-8 text-xs" disabled={search.isPending} onClick={() => search.mutate(m.name)}>See what it has</Button>
            <Button size="sm" className="h-8 gap-1 text-xs" disabled={fetchAll.isPending} onClick={() => fetchAll.mutate(m.name)}><DownloadCloud className="h-3 w-3" />Fetch into the app</Button>
            {found[m.name] && <span className="text-muted-foreground">{found[m.name]}</span>}
          </div>
          <p className="text-muted-foreground">Leave both dates empty for everything. "It sends them to us" needs their server to know our AE title ({data?.our_ae_title}), this server's IP and port.</p>
        </div>
      ))}
      <div className="grid gap-2 rounded-lg border border-dashed p-2 text-xs sm:grid-cols-5">
        <Input className="h-8 text-xs" placeholder="Name, e.g. OLD_PACS" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "_") })} />
        <Input className="h-8 text-xs" placeholder="Their AE title" value={f.ae_title} onChange={(e) => setF({ ...f, ae_title: e.target.value })} />
        <Input className="h-8 text-xs" placeholder="IP, e.g. 172.16.1.50" value={f.host} onChange={(e) => setF({ ...f, host: e.target.value.trim() })} />
        <Input className="h-8 text-xs" placeholder="Port, e.g. 104" value={f.port} onChange={(e) => setF({ ...f, port: e.target.value.replace(/\D/g, "") })} />
        <Button size="sm" className="h-8 text-xs" disabled={!f.name || !f.ae_title || !f.host || !f.port || save.isPending} onClick={() => save.mutate()}>Add source</Button>
      </div>
    </div>
  );
}

function Unmatched({ data, onChange }: { data: any[]; onChange: () => void }) {
  const [fixing, setFixing] = useState<UnknownStudy | null>(null);
  const [mrn, setMrn] = useState<Record<string, string>>({});
  const fix = useMutation({
    mutationFn: (id: string) => api.hospital.radiology.imageServerFixId(id, mrn[id] ?? ""),
    onSuccess: (r) => { toast.success(`Moved to ${r.mrn}`); onChange(); },
    onError: (e: any) => toast.error(e?.message || "Could not fix"),
  });
  if (!data.length) return null;
  return (
    <div className="space-y-1 text-xs">
      <div className="font-medium">Not matched to a patient ({data.length})</div>
      <p className="text-muted-foreground">The Patient ID on these studies is no patient's MRN (a typing mistake, or a patient not registered yet). Press Fix to find or register them, or type the right MRN to move them.</p>
      <FixPatientDialog study={fixing} onClose={() => setFixing(null)} />
      {data.slice(0, 50).map((s) => (
        <div key={s.id} className="flex flex-wrap items-center gap-2 rounded border p-1.5">
          <span className="font-mono">{s.patient_id || "(no ID)"}</span>
          <span>{s.patient_name}</span>
          <span className="text-muted-foreground">{fmtDate(s.date)} · {s.description || "study"} {s.modalities?.length ? `· ${s.modalities.join(", ")}` : ""}</span>
          <Button size="sm" className="ml-auto h-7 gap-1 px-2 text-xs" onClick={() => setFixing(s)}><UserPlus className="h-3 w-3" />Fix</Button>
          <Input className="h-7 w-36 text-xs" placeholder="Correct MRN" value={mrn[s.id] ?? ""} onChange={(e) => setMrn({ ...mrn, [s.id]: e.target.value })} />
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!mrn[s.id] || fix.isPending} onClick={() => fix.mutate(s.id)}>Move</Button>
          <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={() => void openImages(s)}><ExternalLink className="h-3 w-3" />View</Button>
        </div>
      ))}
    </div>
  );
}

/** Every study the machines have sent, newest first, with its patient and a View button (walkthrough, 9 Dec 2026). */
function Received({ data, loading }: { data: any[]; loading: boolean }) {
  const [all, setAll] = useState(false);
  const [fixing, setFixing] = useState<UnknownStudy | null>(null);
  if (loading) return <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading the studies received...</p>;
  if (!data.length) return <p className="text-xs text-muted-foreground">No studies received yet.</p>;
  const shown = all ? data : data.slice(0, 10);
  return (
    <div className="space-y-1 text-xs">
      <div className="font-medium">Studies received ({data.length}{data.length >= 100 ? "+" : ""}), newest first</div>
      <FixPatientDialog study={fixing} onClose={() => setFixing(null)} />
      {shown.map((s) => (
        <div key={s.id} className={`flex flex-wrap items-center gap-2 rounded border p-1.5 ${s.app_patient ? "" : "border-amber-500/50 bg-amber-500/5"}`}>
          <span className="w-28 shrink-0 text-muted-foreground">{fmtWhen((s.received || "").replace(/-/g, ""))}</span>
          {s.app_patient
            ? <span className="font-medium">{s.app_patient.name} <span className="font-mono font-normal text-muted-foreground"><Mrn v={s.app_patient.mrn} /></span></span>
            : <span><Badge variant="outline" className="mr-1 border-amber-500/50 text-amber-700">Not matched</Badge><span className="font-mono">{s.patient_id || "(no ID)"}</span> {s.patient_name}</span>}
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {s.description || "study"}{s.modalities?.length ? ` · ${s.modalities.join(", ")}` : ""}{s.images ? ` · ${s.images} image${s.images === 1 ? "" : "s"}` : ""} · taken {fmtDate(s.date)}
          </span>
          {!s.app_patient && <Button size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setFixing(s)}><UserPlus className="h-3 w-3" />Fix</Button>}
          <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => void openImages(s)}><ExternalLink className="h-3 w-3" />View images</Button>
        </div>
      ))}
      {data.length > 10 && <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${data.length}`}</Button>}
    </div>
  );
}

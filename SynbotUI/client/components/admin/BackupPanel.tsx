/**
 * Settings › Backups (administrators). User, 10 Dec 2026: the daily data dump is made and saved on the server by
 * itself at a set time, a second copy goes to another disk, and the PACS images are copied every night.
 * Modelled on ACE's Data Backup panel; here nobody has to download anything for the backup to exist - the screen
 * shows that it worked, where it went, and what is wrong when it did not. "Save to this computer" is for taking a
 * copy off the premises (a fire or theft takes the server and both its disks).
 *
 * BackupAlert is the banner across the top of every page for administrators, shown only when something is wrong.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Database, HardDrive, HardDriveDownload, Images, Loader2, Play, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api-client";
import { useAuth } from "@/components/AuthProvider";
import { brand } from "@/lib/identity";

const GB = 1 << 30;
const size = (b?: number | null) => (b == null ? "" : b >= GB ? `${(b / GB).toFixed(2)} GB` : b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
const when = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "never");
const ago = (v?: string | null) => {
  if (!v) return "";
  const h = (Date.now() - new Date(v).getTime()) / 36e5;
  return h < 1 ? "less than an hour ago" : h < 48 ? `${Math.round(h)} hours ago` : `${Math.round(h / 24)} days ago`;
};
const num = (n?: number | null) => (n == null ? "" : n.toLocaleString("en-GB"));

function useBackups(enabled = true) {
  return useQuery({
    queryKey: ["admin-backups"],
    queryFn: () => api.adminBackups.summary(),
    enabled,
    retry: false,
    // every 5 s while a backup is being made, so the progress moves; otherwise every 5 minutes
    refetchInterval: (q) => ((q.state.data as any)?.items ?? []).some((b: any) => b.status === "RUNNING") ? 5_000 : 300_000,
  });
}

/** Save a dump off the server: Chrome / Edge ask where (pick the external drive) and stream it to disk. */
async function saveToComputer(b: any) {
  const picker = (window as any).showSaveFilePicker;
  let handle: any = null;
  if (typeof picker === "function") {
    try {
      handle = await picker({ suggestedName: b.file_name, types: [{ description: brand("Royan database backup"), accept: { "application/octet-stream": [".dump"] } }] });
    } catch (e: any) {
      if (e?.name === "AbortError") return false;
    }
  }
  const res = await api.adminBackups.download(b.id);
  if (handle && res.body) {
    const w = await handle.createWritable();
    await res.body.pipeTo(w);
    toast.success("Backup saved", { description: `${b.file_name} · ${size(b.size_bytes)}` });
    return true;
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = b.file_name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  toast.success("Backup saved to your Downloads folder", { description: `${b.file_name} - copy it to the external drive.` });
  return true;
}

function Tick({ ok, warn }: { ok: boolean; warn?: boolean }) {
  if (ok) return <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="OK" />;
  if (warn) return <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-label="Warning" />;
  return <XCircle className="h-4 w-4 shrink-0 text-destructive" aria-label="Problem" />;
}

function Place({ label, disk, set, help }: { label: string; disk: any; set: boolean; help: string }) {
  const free = disk?.space?.free;
  return (
    <div className="flex items-start gap-2 text-sm">
      <Tick ok={set} warn={!set && label.startsWith("Second")} />
      <div className="min-w-0">
        <div className="font-medium text-foreground">{label}</div>
        {set ? (
          <div className="text-xs text-muted-foreground">
            <span className="font-mono">{disk.host}</span>
            {free != null && <> · {size(free)} free of {size(disk.space.total)}</>}
          </div>
        ) : <div className="text-xs text-muted-foreground">{help}</div>}
      </div>
    </div>
  );
}

function StatusCard({ icon: Icon, title, last, running, next, children, onRun, busy, canRun, runLabel }: any) {
  const ok = !!last && Date.now() - new Date(last.started_at).getTime() < 26 * 36e5;
  return (
    <div className={`rounded-xl border-2 p-4 ${ok ? "border-success/40 bg-success/5" : "border-destructive/40 bg-destructive/5"}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Icon className="h-5 w-5 text-primary" />
          <h3 className="text-base font-semibold text-foreground">{title}</h3>
        </div>
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${ok ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive"}`}>
          <Tick ok={ok} />{ok ? "Backed up" : "Needs attention"}
        </span>
      </div>
      <p className="mt-2 text-sm text-foreground">
        Last good backup: <b>{when(last?.started_at)}</b>{last && <span className="text-muted-foreground"> ({ago(last.started_at)})</span>}
      </p>
      {running && (
        <p className="mt-1 flex items-center gap-1.5 text-sm text-primary">
          <Loader2 className="h-4 w-4 animate-spin" />
          Being made now{running.files_total ? ` - ${num(running.files_total)} images checked, ${num(running.files_copied)} new copied` : running.size_bytes ? ` - ${size(running.size_bytes)} so far` : "…"}
        </p>
      )}
      <p className="mt-1 text-xs text-muted-foreground">Next: {next}</p>
      <div className="mt-3 space-y-2">{children}</div>
      <div className="mt-3">
        <Button size="sm" variant="outline" className="gap-1.5" onClick={onRun} disabled={!canRun || busy || !!running}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}{runLabel}
        </Button>
      </div>
    </div>
  );
}

export function BackupPanel() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useBackups();
  const [form, setForm] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-backups"] });
  useEffect(() => { if (location.hash === "#backups") document.getElementById("backups")?.scrollIntoView(); }, [data]);

  if (isLoading) return <p className="text-sm text-muted-foreground">Checking the backups…</p>;
  if (error) return <p className="text-sm text-muted-foreground">{(error as any)?.status === 403 ? "Only administrators can manage backups." : "Backups are unavailable right now."}</p>;
  if (!data) return null;
  const s = form ?? data.settings;
  const set = (k: string, v: any) => setForm({ ...s, [k]: v });
  const items: any[] = data.items ?? [];
  const runningDb = items.find((b) => b.what === "DATABASE" && b.status === "RUNNING");
  const runningPacs = items.find((b) => b.what === "PACS" && b.status === "RUNNING");
  const nextAt = `${when(data.next_due)} (${data.timezone})`;
  const disks = data.disks ?? {};

  const save = async () => {
    setBusy("save");
    try {
      await api.adminBackups.saveSettings({ db_enabled: !!s.db_enabled, pacs_enabled: !!s.pacs_enabled, run_hour: Number(s.run_hour), keep_last: Number(s.keep_last) });
      setForm(null);
      refresh();
      toast.success("Backup schedule saved");
    } catch (e: any) { toast.error("Could not save the schedule", { description: e?.message }); }
    setBusy(null);
  };
  const run = async (what: "DATABASE" | "PACS") => {
    setBusy(what);
    try {
      await api.adminBackups.run(what);
      refresh();
      toast.success(what === "DATABASE" ? "Database backup started - it takes a few minutes" : "PACS image copy started");
    } catch (e: any) { toast.error("Could not start the backup", { description: e?.message }); }
    setBusy(null);
  };
  const download = async (b: any) => {
    setBusy(b.id);
    try { if (await saveToComputer(b)) refresh(); } catch (e: any) { toast.error("Download failed", { description: e?.message }); }
    setBusy(null);
  };

  return (
    <div className="space-y-5">
      {data.problems?.length > 0 && (
        <ul className="space-y-1.5" aria-label="Backup problems">
          {data.problems.map((p: any, i: number) => (
            <li key={i} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${p.level === "red" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-warning/40 bg-warning/10 text-warning"}`}>
              <Tick ok={false} warn={p.level !== "red"} /><span>{p.text}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <StatusCard icon={Database} title="Database (all records)" last={data.last_database} running={runningDb}
          next={s.db_enabled ? nextAt : "switched off"} onRun={() => run("DATABASE")} busy={busy === "DATABASE"} canRun
          runLabel="Back up the database now">
          <Place label="Saved on the server" disk={disks.main} set help="" />
          <Place label="Second copy, another disk" disk={disks.copy} set={!!disks.copy?.set}
            help="Not set up - set BACKUP_COPY_DIR in deploy/.env (e.g. F:\RoyanBackups\db)." />
          {data.last_database && <p className="text-xs text-muted-foreground">Size {size(data.last_database.size_bytes)} · checksum <span className="font-mono">{String(data.last_database.sha256 ?? "").slice(0, 12)}…</span></p>}
        </StatusCard>
        <StatusCard icon={Images} title="PACS images (X-ray / CT)" last={data.last_pacs} running={runningPacs}
          next={!disks.pacs?.set ? "no backup disk set" : s.pacs_enabled ? nextAt : "switched off"} onRun={() => run("PACS")}
          busy={busy === "PACS"} canRun={!!disks.pacs?.set} runLabel="Copy new images now">
          <Place label="Backup disk" disk={disks.pacs} set={!!disks.pacs?.set}
            help="Not set up - plug in a USB drive or network folder (NOT the F: images disk) and set PACS_BACKUP_DIR in deploy/.env." />
          {data.last_pacs && <p className="text-xs text-muted-foreground">Last run: {num(data.last_pacs.files_copied)} new image(s) copied, {num(data.last_pacs.files_total)} on the backup disk in all.</p>}
        </StatusCard>
      </div>

      <div className="rounded-xl border bg-card p-4">
        <h3 className="mb-3 text-base font-semibold text-foreground">Schedule</h3>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="bk-hour">Every day at</Label>
            <select id="bk-hour" className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={s.run_hour} onChange={(e) => set("run_hour", e.target.value)}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bk-keep">Database copies to keep</Label>
            <select id="bk-keep" className="h-10 w-full rounded-md border bg-background px-2 text-sm" value={s.keep_last} onChange={(e) => set("keep_last", e.target.value)}>
              {[7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>last {n} days</option>)}
            </select>
          </div>
          <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
            <span className="text-sm">Back up the database</span>
            <Switch checked={!!s.db_enabled} onCheckedChange={(v) => set("db_enabled", v)} aria-label="Back up the database every night" />
          </label>
          <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
            <span className="text-sm">Copy PACS images</span>
            <Switch checked={!!s.pacs_enabled} onCheckedChange={(v) => set("pacs_enabled", v)} aria-label="Copy PACS images every night" />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            If the server is off at that hour, the backup is made as soon as it is back on.
            {data.settings.updated_by && <> Last changed by {data.settings.updated_by}, {when(data.settings.updated_at)}.</>}
          </p>
          {form && (
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
              <Button size="sm" onClick={save} disabled={busy === "save"}>{busy === "save" ? "Saving…" : "Save schedule"}</Button>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border bg-card p-4">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-foreground">Backup history</h3>
          {data.offsite_due && <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-semibold text-warning">No copy taken off the premises this week</span>}
        </div>
        <p className="mb-3 text-xs text-muted-foreground">
          The backups above live inside the server. Once a week, save the newest database backup to an external drive kept somewhere else - a fire or theft takes the server and its disks together.
          Last taken off: {when(data.last_offsite)}.
        </p>
        {items.length === 0 ? <p className="text-sm text-muted-foreground">No backups yet - the first is made at {nextAt}, or press “Back up the database now”.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">When</th>
                  <th className="py-2 pr-3 font-medium">What</th>
                  <th className="py-2 pr-3 font-medium">Result</th>
                  <th className="py-2 pr-3 font-medium">Size</th>
                  <th className="py-2 pr-3 font-medium">Saved to</th>
                  <th className="py-2 text-right font-medium">Take a copy</th>
                </tr>
              </thead>
              <tbody>
                {items.map((b) => (
                  <tr key={b.id} className="border-b last:border-0 align-top">
                    <td className="py-2 pr-3 whitespace-nowrap">{when(b.started_at)}<div className="text-xs text-muted-foreground">{b.kind === "SCHEDULED" ? "on schedule" : `by ${b.requested_by ?? "admin"}`}</div></td>
                    <td className="py-2 pr-3">{b.what === "DATABASE" ? "Database" : "PACS images"}</td>
                    <td className="py-2 pr-3">
                      <span className="inline-flex items-center gap-1.5">
                        {b.status === "RUNNING" ? <Loader2 className="h-4 w-4 animate-spin text-primary" /> : <Tick ok={b.status === "READY" && !b.warning} warn={b.status === "READY"} />}
                        {b.status === "RUNNING" ? "Being made…" : b.status === "READY" ? "Done" : "Failed"}
                      </span>
                      {(b.error || b.warning) && <div className="max-w-xs text-xs text-muted-foreground">{b.error || b.warning}</div>}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">{b.what === "PACS" ? `${num(b.files_copied)} new of ${num(b.files_total)}` : size(b.size_bytes)}{b.what === "PACS" && b.size_bytes ? <div className="text-xs text-muted-foreground">{size(b.size_bytes)}</div> : null}</td>
                    <td className="py-2 pr-3">
                      {(b.saved_to ?? []).map((t: any) => (
                        <div key={t.where} className="flex items-center gap-1 text-xs"><Tick ok={t.ok} /><span className="font-mono">{t.path}</span></div>
                      ))}
                    </td>
                    <td className="py-2 text-right">
                      {b.what === "DATABASE" && b.status === "READY" && (
                        <Button size="sm" variant={b.download_count ? "outline" : "default"} className="gap-1.5" onClick={() => download(b)} disabled={busy === b.id}>
                          {busy === b.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <HardDriveDownload className="h-4 w-4" />}Save to this computer
                        </Button>
                      )}
                      {b.download_count > 0 && <div className="mt-1 text-xs text-muted-foreground">saved {b.download_count}× · {b.last_downloaded_by}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <details className="rounded-xl border bg-card p-4 text-sm">
        <summary className="cursor-pointer font-semibold text-foreground"><HardDrive className="mr-1.5 inline h-4 w-4" />How to restore from a backup</summary>
        <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-muted-foreground">
          <li>Database: put the <span className="font-mono">.dump</span> file in the server's dump-inbox folder and run <span className="font-mono">bash restore_full.sh FILE.dump</span> in <span className="font-mono">/opt/royan/RoyanSynbot/deploy</span>. It saves the current database first, so it can be undone.</li>
          <li>PACS images: the backup disk holds the image files in the same folders Orthanc uses. Copy them back into the PACS images folder with the image server stopped, then start it - or send them back into Orthanc from the backup folder.</li>
          <li>Check a backup restores at least once a quarter, on a spare machine. A backup that has never been restored is a guess.</li>
        </ol>
      </details>
    </div>
  );
}

/** Banner across the top of every page for administrators - only when a backup needs attention. */
export function BackupAlert() {
  const { roles } = useAuth();
  const admin = roles.includes("admin");
  const { data } = useBackups(admin);
  const [hidden, setHidden] = useState<string>(() => sessionStorage.getItem("roy_backup_alert_hidden") ?? "");
  if (!admin || !data) return null;
  const red = (data.problems ?? []).filter((p: any) => p.level === "red");
  if (!red.length) return null;
  const key = red.map((p: any) => p.text).join("|");
  if (hidden === key) return null;
  const hide = () => { sessionStorage.setItem("roy_backup_alert_hidden", key); setHidden(key); };
  return (
    <div role="alert" className="mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive sm:mx-6">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 basis-40">
        <b>Backups:</b> {red[0].text}{red.length > 1 && ` (+${red.length - 1} more)`}
      </span>
      <Link to="/settings#backups" className="rounded-md bg-destructive px-2.5 py-1 text-xs font-semibold text-destructive-foreground hover:opacity-90">Open backups</Link>
      <button type="button" aria-label="Hide until I sign in again" onClick={hide} className="rounded p-1 hover:bg-destructive/10"><X className="h-4 w-4" /></button>
    </div>
  );
}

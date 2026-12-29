/**
 * Settings › Data packs (29 Dec 2026, services/packs.py): the reference lists that ship with this version of the app.
 * Check says what installing would do; Install adds what is missing and updates only rows the hospital has not changed.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Package } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, type DataPack, type PackCounts, type PackRunResult } from "@/lib/api-client";

const sum = (c: Record<string, PackCounts>, k: keyof PackCounts) => Object.values(c).reduce((n, x) => n + (x[k] ?? 0), 0);

export function packSummary(lists: Record<string, PackCounts>): string {
  const parts = [[sum(lists, "added"), "added"], [sum(lists, "updated"), "updated"], [sum(lists, "same"), "already the same"],
    [sum(lists, "kept"), "kept as the hospital has them"]] as [number, string][];
  return parts.filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`).join(", ") || "nothing to do";
}

export function DataPacksPanel() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["data-packs"], queryFn: api.hospitalSettings.packs, retry: false });
  if (isLoading) return <p className="text-sm text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" /> Loading the packs…</p>;
  if (error) return <p className="text-sm text-destructive">The packs could not be read: {(error as Error).message}</p>;
  const list = data?.packs ?? [];
  if (!list.length) return <p className="text-sm text-muted-foreground">This version of the app ships no data packs.</p>;
  return <div className="space-y-3">{list.map((p) => <PackRow key={p.key} pack={p} onDone={() => qc.invalidateQueries({ queryKey: ["data-packs"] })} />)}</div>;
}

function PackRow({ pack, onDone }: { pack: DataPack; onDone: () => void }) {
  const [check, setCheck] = useState<PackRunResult | null>(null);
  const run = useMutation({
    mutationFn: (dry: boolean) => api.hospitalSettings.installPack(pack.key, dry),
    onSuccess: (out) => {
      if (out.dry_run) { setCheck(out); return; }
      setCheck(null); onDone();
      toast.success(`${pack.name} ${out.version} installed: ${packSummary(out.lists)}.`);
    },
    onError: (e: any) => toast.error(e?.message || "The pack could not be installed"),
  });
  const got = pack.installed;
  const current = got?.version === pack.version;
  return (
    <div className="rounded-lg border p-4">
      <div className="flex flex-wrap items-start gap-3">
        <Package className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{pack.name}</span>
            <Badge variant="outline">{pack.version}</Badge>
            {got ? (current ? <Badge className="gap-1"><CheckCircle2 className="h-3 w-3" /> Installed</Badge>
              : <Badge variant="secondary">{got.version} installed, {pack.version} available</Badge>) : <Badge variant="secondary">Not installed</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{pack.about}</p>
          <p className="mt-1 text-xs text-muted-foreground">{pack.lists.map((l) => `${l.label} (${l.rows})`).join(" · ")}</p>
          {got && <p className="mt-1 text-xs text-muted-foreground">Last installed {new Date(got.at).toLocaleString("en-GB")}{got.by ? ` by ${got.by}` : ""}: {packSummary(got.result)}.</p>}
          {check && <p className="mt-2 rounded-md bg-muted/50 px-3 py-2 text-sm">Installing now would give: {packSummary(check.lists)}. Nothing has changed yet.</p>}
        </div>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate(true)}>Check</Button>
          <Button size="sm" disabled={run.isPending} onClick={() => run.mutate(false)}>
            {run.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}{got ? (current ? "Install again" : "Update") : "Install"}
          </Button>
        </div>
      </div>
    </div>
  );
}

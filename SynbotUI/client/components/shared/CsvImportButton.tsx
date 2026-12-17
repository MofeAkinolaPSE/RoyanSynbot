import { useRef, useState } from "react";
import { FileUp, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { parseCsv } from "@/lib/csv";

/**
 * Loads a list from a CSV file: read in the browser and sent in parts, so a long list goes through the upload limit of
 * the hospital's gateway. `save` gets one part and answers with counts, which are added up and shown.
 */
export function CsvImportButton({ label, title, about, columns, required, per = 1000, save, words, onDone }: {
  label: string; title: string; about: string; columns: string[]; required: string[]; per?: number;
  save: (rows: Record<string, string>[]) => Promise<Record<string, any>>;
  /** count from the server -> how it is said, e.g. { saved: "saved" } */
  words: Record<string, string>;
  onDone?: () => void;
}) {
  const { toast } = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Record<string, string>[] | null>(null);
  const [name, setName] = useState("");
  const [at, setAt] = useState<number | null>(null);
  const [sum, setSum] = useState<Record<string, number> | null>(null);
  const [error, setError] = useState("");
  const busy = at !== null;

  const read = async (f: File) => {
    setSum(null); setError("");
    const all = parseCsv(await f.text());
    const heads = Object.keys(all[0] ?? {});
    const missing = required.filter((c) => !heads.includes(c));
    if (!all.length || missing.length) {
      toast({ title: "This is not the right file", description: all.length ? `It has no column called ${missing.join(", ")}.` : "It is empty.", variant: "destructive" });
      return;
    }
    const good = all.filter((r) => required.every((c) => r[c]));
    setName(f.name);
    setRows(good.map((r) => Object.fromEntries(columns.filter((c) => r[c]).map((c) => [c, r[c]]))));
  };
  const go = async () => {
    if (!rows) return;
    const total: Record<string, number> = {};
    setError("");
    try {
      for (let i = 0; i < rows.length; i += per) {
        setAt(i);
        const r = await save(rows.slice(i, i + per));
        for (const k of Object.keys(words)) total[k] = (total[k] ?? 0) + Number(r?.[k] ?? 0);
      }
      setSum(total);
      onDone?.();
    } catch (e: any) {
      setError(`Stopped: ${e?.message ?? "the server did not answer"}. What went in is kept. Press Load to go on: nothing is added twice.`);
    } finally { setAt(null); }
  };

  return (
    <>
      <Button type="button" variant="outline" className="gap-1.5" onClick={() => file.current?.click()}><FileUp className="h-4 w-4" /> {label}</Button>
      <input ref={file} type="file" accept=".csv,text/csv" className="hidden" aria-label={label}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void read(f); }} />
      <Dialog open={!!rows} onOpenChange={(o) => { if (!o && !busy) setRows(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{about}</DialogDescription></DialogHeader>
          <div className="rounded-md border px-3 py-2 text-sm">
            <p><b>{(rows ?? []).length.toLocaleString()}</b> rows in {name}</p>
            {!sum && rows?.slice(0, 3).map((r, i) => <p key={i} className="truncate text-xs text-muted-foreground">{columns.slice(0, 3).map((c) => r[c]).filter(Boolean).join(" · ")}</p>)}
            {sum && <p className="mt-1 font-medium">{Object.entries(words).map(([k, w]) => `${(sum[k] ?? 0).toLocaleString()} ${w}`).join(", ")}.</p>}
            {error && <p className="mt-1 text-red-600">{error}</p>}
          </div>
          <DialogFooter>
            <Button variant={sum ? "default" : "outline"} disabled={busy} onClick={() => setRows(null)}>{sum ? "Done" : "Cancel"}</Button>
            {!sum && <Button disabled={busy} className="gap-1.5" onClick={() => void go()}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{busy ? `${Math.min((at ?? 0) + per, rows?.length ?? 0).toLocaleString()} of ${(rows?.length ?? 0).toLocaleString()}` : "Load"}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

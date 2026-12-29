import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, Loader2, Plus, RotateCcw, Save, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/components/AuthProvider";
import { api } from "@/lib/api-client";
import { askConfirm } from "@/lib/ask";
import { useToast } from "@/hooks/use-toast";

type Row = { name: string; unit: string; reference_range: string; options: string; section: string };
const blank = (): Row => ({ name: "", unit: "", reference_range: "", options: "", section: "" });
const toRow = (a: any): Row => ({ name: a.name ?? "", unit: a.unit ?? "", reference_range: a.reference_range ?? "", options: (a.options ?? []).join(", "), section: a.section ?? "" });

/**
 * The lines a test's result form opens with - what is measured, the unit, the normal range, and the answers to choose
 * from - edited by the lab (12 Dec 2026). Every save is a new version: results already recorded keep the lines they
 * were entered with. "Back to the original lines" undoes the lab's changes.
 */
export function TemplateEditor({ testName, catalogId, onSaved }: { testName: string; catalogId?: number | string; onSaved?: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { roles } = useAuth();
  const canSet = roles.some((r) => ["admin", "lab", "lab_tech", "laboratory", "management"].includes(r));
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const { data, isLoading, error } = useQuery<any>({
    queryKey: ["lab-template-editor", testName],
    queryFn: () => api.hospital.lab.templateEditor(testName, catalogId),
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (!data || dirty) return;
    setRows(data.lines?.length ? data.lines.map(toRow) : [{ ...blank(), name: testName }]);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [data]);

  const change = (fn: (rs: Row[]) => Row[]) => { setDirty(true); setRows(fn); };
  const set = (i: number, k: keyof Row, v: string) => change((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const move = (i: number, by: number) => change((rs) => { const n = [...rs]; const [r] = n.splice(i, 1); n.splice(i + by, 0, r); return n; });
  const done = (title: string, description?: string) => {
    setDirty(false);
    for (const k of ["lab-template-editor", "lab-templates-overview", "lab-parameters"]) void qc.invalidateQueries({ queryKey: [k] });
    toast({ title, description });
    onSaved?.();
  };

  const save = useMutation({
    mutationFn: () => api.hospital.lab.createTemplate({
      test_name: testName, catalog_id: catalogId ? Number(catalogId) : undefined,
      analytes: rows.filter((r) => r.name.trim()).map((r) => ({
        name: r.name.trim(), unit: r.unit.trim() || undefined, reference_range: r.reference_range.trim() || undefined,
        options: r.options.split(",").map((o) => o.trim()).filter(Boolean), section: r.section.trim() || undefined,
      })),
    }),
    // a changed range reaches the results already written and verified too (client, 29 Dec 2026)
    onSuccess: (r: any) => done("Saved", `The next ${testName} result opens with these lines.${r?.past_results_updated
      ? ` The new ranges are now on ${r.past_results_updated} earlier ${testName} result${r.past_results_updated === 1 ? "" : "s"}, with H / L to match; each keeps a note of its old range.` : ""}`),
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const reset = useMutation({
    mutationFn: () => api.hospital.lab.resetTemplate(testName),
    onSuccess: (r: any) => done("Back to the original lines", r?.past_results_updated ? `${r.past_results_updated} earlier result${r.past_results_updated === 1 ? "" : "s"} took these ranges again.` : undefined),
    onError: (e: any) => toast({ title: "Could not undo", description: e?.message, variant: "destructive" }),
  });

  if (isLoading) return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="py-6 text-sm text-destructive">{(error as any)?.message ?? "Could not load this test's lines."}</p>;
  const cols = "grid sm:grid-cols-[minmax(120px,1.4fr)_76px_minmax(90px,1fr)_minmax(110px,1.2fr)_66px] gap-1.5";

  return (
    <section className="space-y-3">
      {data?.check && (
        <div className="flex gap-2 rounded-md border border-amber-400/60 bg-amber-500/10 px-3 py-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span><span className="font-medium">Please check: </span>{data.check} Change it or leave it, then press Save to confirm.</span>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {data?.saved ? `Set by ${data.saved.by ?? "the lab"} on ${new Date(data.saved.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}. ` : "The lab has not changed this test. "}
        Results already recorded keep the lines they were entered with.
      </p>
      <div>
        <div className="space-y-1.5">
          <div className={`${cols} px-0.5 max-sm:hidden text-xs text-muted-foreground`}>
            <span>Line</span><span>Unit</span><span>Normal range</span><span>Answers to choose from</span><span />
          </div>
          {rows.map((r, i) => (
            <div key={i}>
              {r.section && r.section !== rows[i - 1]?.section && <p className="pb-1 pt-2 text-xs font-semibold">{r.section}</p>}
              <div className={`${cols} items-center max-sm:grid-cols-2 max-sm:rounded-md max-sm:border max-sm:p-2`}>
                <Input aria-label="Line" className="h-8 text-xs" value={r.name} onChange={(e) => set(i, "name", e.target.value)} placeholder="Total bilirubin" />
                <Input aria-label="Unit" className="h-8 text-xs" value={r.unit} onChange={(e) => set(i, "unit", e.target.value)} placeholder="mg/dl" />
                <Input aria-label="Normal range" className="h-8 text-xs" value={r.reference_range} onChange={(e) => set(i, "reference_range", e.target.value)} placeholder="0.2 - 1.2" />
                <Input aria-label="Answers to choose from" className="h-8 text-xs" value={r.options} onChange={(e) => set(i, "options", e.target.value)} placeholder="typed" />
                <div className="flex items-center text-muted-foreground">
                  <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="p-0.5 hover:text-foreground disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
                  <button type="button" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(i, 1)} className="p-0.5 hover:text-foreground disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
                  <button type="button" aria-label="Remove line" onClick={() => change((rs) => rs.filter((_, j) => j !== i))} className="p-0.5 hover:text-destructive"><X className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      {!canSet && <p className="text-sm text-muted-foreground">Only the laboratory and management can change these lines.</p>}
      <div className={canSet ? "flex flex-wrap items-center gap-2" : "hidden"}>
        <Button type="button" size="sm" variant="outline" className="gap-1" onClick={() => change((rs) => [...rs, { ...blank(), section: rs[rs.length - 1]?.section ?? "" }])}>
          <Plus className="h-3.5 w-3.5" /> Add line
        </Button>
        {data?.saved && (
          <Button type="button" size="sm" variant="ghost" className="gap-1" disabled={reset.isPending}
            onClick={async () => { if (await askConfirm(`Back to the original lines?\nThe lab's changes to ${testName} are switched off. Results already recorded do not change.`)) reset.mutate(); }}>
            <RotateCcw className="h-3.5 w-3.5" /> Back to the original lines
          </Button>
        )}
        <Button type="button" size="sm" className="ml-auto gap-1.5" disabled={save.isPending || !rows.some((r) => r.name.trim()) || (!dirty && !data?.check)} onClick={() => save.mutate()}>
          {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        For a test answered by choosing, type the answers with commas between them, for example <b>Negative, Positive</b>, and put the normal answer
        under Normal range.
      </p>
    </section>
  );
}

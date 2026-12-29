/** The kinds of emergency and what the board suggests for each, kept by management on the medical director's word. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { brand } from "@/lib/identity";

type Draft = { code: string; label: string; active: boolean; ask: string[]; check: string; labs: string; scans: string };
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

export function EmergencyTypesEditor() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [d, setD] = useState<Draft | null>(null);
  const q = useQuery({ queryKey: ["emergency-types"], queryFn: () => api.hospital.emergency.types() });
  const types = q.data?.types ?? [];
  const pick = (code: string) => {
    const t = types.find((x) => x.code === code), s = t?.suggest ?? {};
    setD(code === "+" ? { code: "", label: "", active: true, ask: [], check: "", labs: "", scans: "" }
      : t ? { code, label: t.label, active: t.active, ask: s.ask ?? [], check: (s.check ?? []).join("\n"), labs: (s.labs ?? []).join("\n"), scans: (s.scans ?? []).join("\n") } : null);
  };
  const save = useMutation({
    mutationFn: () => api.hospital.emergency.saveType(d!.code || d!.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40),
      { label: d!.label.trim(), active: d!.active, suggest: { ask: d!.ask, check: lines(d!.check), labs: lines(d!.labs), scans: lines(d!.scans) } }),
    onSuccess: () => { toast({ title: "Saved" }); setD(null); void qc.invalidateQueries({ queryKey: ["emergency-types"] }); },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const area = (k: "check" | "labs" | "scans", label: string) => (
    <div><Label htmlFor={`et-${k}`}>{label}</Label><Textarea id={`et-${k}`} rows={5} value={d![k]} onChange={(e) => setD({ ...d!, [k]: e.target.value })} /></div>
  );
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Kinds of emergency</CardTitle><CardDescription>What the board suggests for each. Have the medical director approve these.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        <select aria-label="Kind of emergency" className="h-9 w-full max-w-sm rounded-md border bg-background px-2 text-sm" value={d ? d.code || "+" : ""} onChange={(e) => pick(e.target.value)}>
          <option value="">Choose one to change</option>
          {types.map((t) => <option key={t.code} value={t.code}>{t.label}{t.active ? "" : " (not used)"}</option>)}
          <option value="+">Add a kind</option>
        </select>
        {d && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <div className="max-w-sm"><Label htmlFor="et-label">Name</Label><Input id="et-label" value={d.label} onChange={(e) => setD({ ...d, label: e.target.value })} /></div>
            <div className="grid gap-3 md:grid-cols-3">{area("check", "First steps, one per line")}{area("labs", "Lab tests, as the lab names them")}{area("scans", brand("Scans, as Scancare names them"))}</div>
            <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm"><legend className="mb-1 font-medium">Usually needed</legend>
              {(q.data?.asks ?? []).map((a) => (
                <label key={a.code} className="flex items-center gap-1.5"><input type="checkbox" checked={d.ask.includes(a.code)}
                  onChange={(e) => setD({ ...d, ask: e.target.checked ? [...d.ask, a.code] : d.ask.filter((x) => x !== a.code) })} />{a.label}</label>
              ))}
            </fieldset>
            <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={d.active} onChange={(e) => setD({ ...d, active: e.target.checked })} />In use</label>
            <div className="flex gap-2"><Button type="submit" size="sm" disabled={d.label.trim().length < 2 || save.isPending}>Save</Button><Button type="button" size="sm" variant="outline" onClick={() => setD(null)}>Cancel</Button></div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

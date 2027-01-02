/**
 * Roy fixes (client, 2 Jan 2027): the fixes Roy prepared that wait for a decision, every fix done (who confirmed it, what
 * changed, Undo for 24 hours), the list of fixes Roy has, and, for an admin, On / Suggest only / Off.
 * For admins and the Roy fixes right (backend routers/roy_fixes.py).
 */
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Wand2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { FixCard, type RoyFix } from "@/components/roy/FixCard";

const MODES: { value: "on" | "suggest" | "off"; label: string; about: string }[] = [
  { value: "on", label: "On", about: "Roy prepares fixes; an admin or the Roy fixes right confirms them." },
  { value: "suggest", label: "Suggest only", about: "Roy prepares fixes; nobody can run them." },
  { value: "off", label: "Off", about: "Roy prepares no fixes." },
];

const when = (s?: string | null) => (s ? new Date(s).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

export default function RoyFixes() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["roy-fixes"], queryFn: () => api.admin.royFixes.list(), refetchInterval: 60_000 });
  const setMode = useMutation({
    mutationFn: (m: string) => api.admin.royFixes.setMode(m),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["roy-fixes"] }),
  });
  const d = q.data;

  return (
    <div className="space-y-4 p-4 md:p-6" data-tour-id="roy-fixes-page">
      <div className="flex items-center gap-2">
        <Wand2 className="h-5 w-5 text-violet-600" />
        <h1 className="text-xl font-semibold">Roy fixes</h1>
      </div>
      <p className="max-w-3xl text-sm text-muted-foreground">
        Roy prepares a fix when the records show a problem he knows how to correct: ask him in the chat about the patient or the problem.
        Nothing changes until someone who may fix presses Confirm on what will change. Roy never prescribes, discharges, takes or refunds
        payments, changes amounts, deletes anything or changes who has access.
      </p>

      {q.isLoading && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      {q.error && <p className="text-sm text-red-700">{(q.error as Error).message}</p>}

      {d && (
        <>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Roy fixes are {MODES.find((m) => m.value === d.mode)?.label}</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <p className="text-xs text-muted-foreground">{MODES.find((m) => m.value === d.mode)?.about}</p>
              {d.can_set_mode && (
                <div className="flex flex-wrap gap-2" data-tour-id="roy-fixes-mode">
                  {MODES.map((m) => (
                    <Button key={m.value} size="sm" variant={d.mode === m.value ? "default" : "outline"} className="h-7 text-xs"
                      disabled={setMode.isPending || d.mode === m.value} onClick={() => setMode.mutate(m.value)}>{m.label}</Button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Waiting for a decision ({d.waiting.length})</CardTitle></CardHeader>
            <CardContent>
              {d.waiting.length === 0 ? <p className="text-sm text-muted-foreground">Nothing waiting.</p>
                : <div className="grid gap-2 md:grid-cols-2">{d.waiting.map((f: RoyFix) => (
                    <div key={f.id}>
                      <FixCard fix={f} />
                      <p className="mt-0.5 text-xs text-muted-foreground">Prepared {when(f.proposed_at)}{f.proposed_by ? ` for ${f.proposed_by}` : ""}{f.reason ? `, asked: "${f.reason}"` : ""}</p>
                    </div>
                  ))}</div>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">History</CardTitle></CardHeader>
            <CardContent>
              {d.history.length === 0 ? <p className="text-sm text-muted-foreground">No fix yet.</p>
                : <div className="grid gap-2 md:grid-cols-2">{d.history.map((f: RoyFix) => (
                    <div key={f.id}>
                      <FixCard fix={f} compact />
                      <p className="mt-0.5 text-xs text-muted-foreground">{when(f.decided_at || f.proposed_at)}{f.decided_by ? `, ${f.decided_by}` : ""}</p>
                    </div>
                  ))}</div>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">What Roy can fix</CardTitle></CardHeader>
            <CardContent>
              <ul className="space-y-1 text-sm">
                {d.catalogue.map((c: any) => (
                  <li key={c.key}><span className="font-medium">{c.title}</span>: <span className="text-muted-foreground">{c.about}{c.undoable ? " Can be undone for 24 hours." : ""}</span></li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

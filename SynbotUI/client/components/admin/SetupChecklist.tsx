/**
 * A new client's first-login checklist (29 Dec 2026, services/client_setup.py): the steps that set the app up for a
 * new hospital, each a link to the screen that does it. Only a database made by scripts/new_client_db.py has one;
 * on a hospital already running, pending is false and nothing here shows.
 */
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle, ListChecks, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthProvider";
import { api, type SetupStatus } from "@/lib/api-client";

export function useSetup(admin: boolean) {
  return useQuery({ queryKey: ["client-setup"], queryFn: api.hospitalSettings.setup, enabled: admin, staleTime: 5 * 60_000, retry: false });
}

export function SetupBanner() {
  const { roles } = useAuth();
  const { data } = useSetup(roles.includes("admin"));
  const [hidden, setHidden] = useState(() => sessionStorage.getItem("roy_setup_banner_hidden") === "1");
  if (!data?.pending || hidden) return null;
  const done = data.steps.filter((s) => s.done).length;
  const hide = () => { sessionStorage.setItem("roy_setup_banner_hidden", "1"); setHidden(true); };
  return (
    <div role="status" className="mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm sm:mx-6">
      <ListChecks className="h-4 w-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 basis-40">
        <b>Setting up {data.name || "this hospital"}:</b> {done} of {data.steps.length} steps done.
      </span>
      <Link to="/settings#setup" className="rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground hover:opacity-90">Open the checklist</Link>
      <button type="button" aria-label="Hide until I sign in again" onClick={hide} className="rounded p-1 hover:bg-primary/10"><X className="h-4 w-4" /></button>
    </div>
  );
}

export function SetupChecklist({ status }: { status: SetupStatus }) {
  const qc = useQueryClient();
  const keep = (out: SetupStatus) => qc.setQueryData(["client-setup"], out);
  const mark = useMutation({
    mutationFn: ({ key, done }: { key: string; done: boolean }) => api.hospitalSettings.markSetup(key, done),
    onSuccess: keep,
    onError: (e: any) => toast.error(e?.message || "Could not save that step"),
  });
  const finish = useMutation({
    mutationFn: () => api.hospitalSettings.finishSetup(false),
    onSuccess: (out) => { keep(out); toast.success("Setup finished. The checklist has left the screen."); },
    onError: (e: any) => toast.error(e?.message || "Could not finish the setup"),
  });
  const done = status.steps.filter((s) => s.done).length;
  const all = done === status.steps.length;
  return (
    <div className="space-y-3">
      <ol className="divide-y rounded-lg border">
        {status.steps.map((s, i) => (
          <li key={s.key} className="flex flex-wrap items-center gap-3 p-3">
            <button type="button" disabled={mark.isPending} onClick={() => mark.mutate({ key: s.key, done: !s.done })}
              aria-label={s.done ? `Mark ${s.title} as not done` : `Mark ${s.title} as done`} className="shrink-0 rounded-full">
              {s.done ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <Circle className="h-5 w-5 text-muted-foreground" />}
            </button>
            <div className="min-w-0 flex-1 basis-56">
              <div className={s.done ? "font-medium text-muted-foreground line-through" : "font-medium"}>{i + 1}. {s.title}</div>
              <p className="text-sm text-muted-foreground">{s.about}</p>
            </div>
            <Button asChild size="sm" variant="outline"><Link to={s.href}>Open</Link></Button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{done} of {status.steps.length} done. Each step can be changed again later from the same screen.</p>
        <Button disabled={finish.isPending}
          onClick={() => (all || window.confirm("Some steps are not ticked. Finish the setup anyway?")) && finish.mutate()}>
          Finish setup
        </Button>
      </div>
    </div>
  );
}

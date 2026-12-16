/**
 * "My investigations": the labs and scans the signed-in clinician ordered.
 *
 * Results back: what has come in that I have not opened yet. Opening the report (here, in the
 * doctor's Results tab, anywhere) or pressing "Seen" takes it off, and the count drops.
 * Still out: ordered, not back, oldest first, with anything over a week flagged to chase.
 * Requested today: everything I asked for today and where it is; it starts empty each morning.
 *
 * Clicking a result opens its report, never a workflow side panel.
 */
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, ArrowRight, Check, CheckCheck, CheckCircle2, FlaskConical, Hourglass, ListChecks, ScanLine } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ResultReportDialog } from "@/components/reports/ResultReport";
import { cn } from "@/lib/utils";
import { CHASE_DAYS, useMyInvestigations, type Investigation } from "./use-my-investigations";

type Mode = "back" | "out" | "today";

/** One list of investigations; `mode` decides what a row shows and what clicking it does. */
export function InvestigationList({ rows, mode, empty, limit = 6, loading, onSeen, isBack, actions }: {
  rows: Investigation[]; mode: Mode; empty: string; limit?: number; loading?: boolean;
  onSeen?: (r: Investigation) => void; isBack?: (r: Investigation) => boolean;
  /** Extra buttons per row (e.g. Notify the patient). */
  actions?: (r: Investigation) => React.ReactNode;
}) {
  const [report, setReport] = useState<Investigation | null>(null);
  const [all, setAll] = useState(false);
  // The report stays open even when reading it empties the list (it is then "seen").
  const dialog = report && (
    <ResultReportDialog kind={report.kind} orderIds={[report.id]} open onOpenChange={(v) => { if (!v) setReport(null); }} />
  );
  if (rows.length === 0) {
    return <><p className="px-4 py-5 text-center text-sm text-muted-foreground">{loading ? "Loading…" : empty}</p>{dialog}</>;
  }
  const shown = all ? rows : rows.slice(0, limit);
  return (
    <>
      <ul className="divide-y divide-border">
        {shown.map((r) => {
          const done = isBack ? isBack(r) : mode === "back";
          const overdue = mode === "out" && r.age >= CHASE_DAYS;
          const Icon = r.kind === "lab" ? FlaskConical : ScanLine;
          return (
            <li key={r.key}
              onClick={() => { if (done) setReport(r); }}
              className={cn("flex items-center justify-between gap-2 px-4 py-2 transition-colors",
                done ? "cursor-pointer hover:bg-muted/60" : "hover:bg-muted/30")}>
              <div className="min-w-0">
                <p className="flex items-center gap-1 truncate text-sm font-medium text-foreground">
                  <Icon className={cn("h-3.5 w-3.5 shrink-0", r.kind === "lab" ? "text-amber-600" : "text-sky-600")} />
                  <span className="truncate">{r.label}</span>
                  {r.urgent && <Badge variant="outline" className="h-4 border-red-500/40 px-1 text-[10px] text-red-700">urgent</Badge>}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {r.mrn ? (
                    <Link to={`/hospital/patients/${r.mrn}`} onClick={(e) => e.stopPropagation()} className="hover:text-primary hover:underline">{r.patient}</Link>
                  ) : r.patient}
                  {" · "}{r.status.replace(/_/g, " ")}
                  {mode === "back" && r.summary ? ` · ${r.summary}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {mode === "today" && r.orderedAt && (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {new Date(r.orderedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                )}
                {mode === "today" && done && <Badge className="h-5 bg-emerald-600 px-1.5 text-[10px]">back</Badge>}
                {mode === "out" && (
                  <span className={cn("flex items-center gap-1 text-xs tabular-nums", overdue ? "font-semibold text-red-600" : "text-muted-foreground")}>
                    {overdue && <AlertTriangle className="h-3 w-3" />}
                    {r.age === 0 ? "today" : `${r.age}d`}
                  </span>
                )}
                {actions?.(r)}
                {mode === "back" && onSeen && (
                  <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" title="I have seen this result: take it off the list"
                    onClick={(e) => { e.stopPropagation(); onSeen(r); }}>
                    <Check className="h-3.5 w-3.5" /> Seen
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length > limit && (
        <button type="button" onClick={() => setAll((v) => !v)} className="w-full border-t px-4 py-1.5 text-xs font-medium text-primary hover:bg-primary/5">
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
      {dialog}
    </>
  );
}

/** `hideWhenEmpty`: for staff who only sometimes order (admin, management): no card unless they have orders. */
export function MyInvestigationsCard({ hideWhenEmpty = false }: { hideWhenEmpty?: boolean }) {
  const navigate = useNavigate();
  const { back, out, today, chase, loading, markSeen, isBack } = useMyInvestigations();
  if (hideWhenEmpty && !loading && back.length === 0 && out.length === 0 && today.length === 0) return null;

  const head = (icon: React.ReactNode, label: string, n: number, extra?: React.ReactNode) => (
    <div className="flex items-center gap-1.5 border-b bg-muted/30 px-4 py-2 text-sm font-semibold">
      {icon}{label}<span className="font-normal tabular-nums text-muted-foreground">({n})</span>{extra}
    </div>
  );

  return (
    <Card className={chase > 0 ? "border-red-500/40" : undefined}>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1 space-y-0 pb-2">
        <CardTitle className="text-base font-semibold">My investigations</CardTitle>
        <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={() => navigate("/hospital/doctor?tab=patients")}>
          Open My Dashboard <ArrowRight className="h-3 w-3" />
        </Button>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-0 p-0 lg:grid-cols-3 lg:divide-x">
        <div>
          {head(<CheckCircle2 className={cn("h-4 w-4", back.length ? "text-emerald-600" : "text-muted-foreground")} />, "Results back", back.length,
            back.length > 1 && (
              <Button size="sm" variant="ghost" className="ml-auto h-6 gap-1 px-2 text-xs font-normal" disabled={markSeen.isPending}
                onClick={() => markSeen.mutate(back)} title="Take every result off this list">
                <CheckCheck className="h-3.5 w-3.5" /> All seen
              </Button>
            ))}
          <InvestigationList rows={back} mode="back" loading={loading} empty="Nothing new to read." onSeen={(r) => markSeen.mutate([r])} />
        </div>
        <div>
          {head(<Hourglass className={cn("h-4 w-4", chase ? "text-red-500" : "text-muted-foreground")} />, "Still out", out.length,
            chase > 0 && <span className="ml-auto rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">{chase} to chase</span>)}
          <InvestigationList rows={out} mode="out" loading={loading} empty="Nothing you ordered is still out." />
        </div>
        <div>
          {head(<ListChecks className="h-4 w-4 text-blue-600" />, "Requested today", today.length)}
          <InvestigationList rows={today} mode="today" loading={loading} empty="You have not requested anything today." isBack={isBack} />
        </div>
      </CardContent>
    </Card>
  );
}

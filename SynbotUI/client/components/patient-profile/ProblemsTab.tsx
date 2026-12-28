/**
 * The patient chart's Problems tab: the problem list, active and resolved.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { type RecordDetail } from "@/components/patient/RecordDetailPanel";
import { CellStack, RecordTable } from "@/components/patient/RecordTable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type UseMutationResult } from "@tanstack/react-query";
import { CheckCircle2, ListChecks, Plus } from "lucide-react";
import { type Dispatch, type SetStateAction } from "react";
import { fmtDate } from "./profile-shared";

export interface ProblemsTabProps {
  problems: any[];
  setProblemOpen: Dispatch<SetStateAction<boolean>>;
  setRecordDetail: Dispatch<SetStateAction<RecordDetail>>;
  resolveProblemMut: UseMutationResult<any, any, number, unknown>;
}

export function ProblemsTab({ problems, setProblemOpen, setRecordDetail, resolveProblemMut }: ProblemsTabProps) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{problems.filter(p => p.status === "active").length} active, {problems.filter(p => p.status === "resolved").length} resolved</p>
        <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={() => setProblemOpen(true)}>
          <Plus className="h-3 w-3" /> Add Problem
        </Button>
      </div>
      <RecordTable
        rows={problems}
        rowKey={(p: any) => p.id}
        emptyIcon={<ListChecks className="h-6 w-6" />}
        emptyLabel="No problems recorded"
        accent={(p: any) => (p.status === "active" ? "border-l-blue-500" : undefined)}
        onRowClick={(p: any) => setRecordDetail({
          title: p.description,
          subtitle: p.icd10_code ?? undefined,
          icon: ListChecks,
          badges: [{
            label: p.status,
            tone: p.status === "active" ? ("info" as const) : ("success" as const),
          }],
          rows: [
            ["Status", p.status],
            ["ICD-10", p.icd10_code],
            ["Onset date", p.onset_date ? fmtDate(p.onset_date) : null],
            ["Resolved date", p.resolved_date ? fmtDate(p.resolved_date) : null],
          ],
          blocks: [{ label: "Notes", text: p.notes }],
        })}
        columns={[
          {
            header: "Problem",
            cell: (p: any) => <CellStack primary={p.description} secondary={p.icd10_code} mono />,
          },
          {
            header: "Status",
            width: "w-[110px]",
            cell: (p: any) => (
              <Badge variant="outline" className={cn("text-xs capitalize",
                p.status === "active" ? "border-blue-500/30 text-blue-700 dark:text-blue-400 bg-blue-500/10" :
                p.status === "resolved" ? "border-green-500/30 text-green-700 dark:text-green-400 bg-green-500/10" :
                "border-slate-500/30 text-slate-700 dark:text-slate-400"
              )}>{p.status}</Badge>
            ),
          },
          { header: "Onset", width: "w-[110px]", className: "text-muted-foreground", cell: (p: any) => p.onset_date ? fmtDate(p.onset_date) : "—" },
          { header: "Resolved", width: "w-[110px]", className: "text-muted-foreground", cell: (p: any) => p.resolved_date ? fmtDate(p.resolved_date) : "—" },
          {
            header: "",
            width: "w-[50px]",
            // stopPropagation so resolving does not also open the row
            cell: (p: any) => p.status === "active" ? (
              <Button
                size="sm" variant="ghost"
                className="h-7 px-2 text-xs text-green-600 hover:bg-green-500/10 hover:text-green-500"
                onClick={(e) => { e.stopPropagation(); resolveProblemMut.mutate(p.id); }}
                disabled={resolveProblemMut.isPending}
                title="Mark resolved"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
              </Button>
            ) : null,
          },
        ]}
      />
    </div>
  );
}

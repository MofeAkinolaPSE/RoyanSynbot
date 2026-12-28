/**
 * The patient chart's Specialist tab: the specialists' assessments.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { type RecordDetail } from "@/components/patient/RecordDetailPanel";
import { CellStack, RecordTable } from "@/components/patient/RecordTable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ClipboardCheck, PenLine, Stethoscope } from "lucide-react";
import { type Dispatch, type SetStateAction } from "react";
import { type NavigateFunction } from "react-router-dom";
import { fmtDateTime, specialistNoteRows, whoDid } from "./profile-shared";

export interface SpecialistTabProps {
  specialistNotes: any[];
  navigate: NavigateFunction;
  setRecordDetail: Dispatch<SetStateAction<RecordDetail>>;
}

export function SpecialistTab({ specialistNotes, navigate, setRecordDetail }: SpecialistTabProps) {
  return (
    <div className="space-y-2">
      {specialistNotes.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          <ClipboardCheck className="h-7 w-7 opacity-30" />
          <p>No specialist notes yet</p>
          <Button
            size="sm" variant="outline"
            onClick={() => navigate("/hospital/specialist")}
          >
            Go to Specialist Clinics
          </Button>
        </div>
      ) : (
        <RecordTable
          rows={specialistNotes}
          rowKey={(n: any, i: number) => n.id ?? i}
          emptyLabel="No specialist notes"
          accent={(n: any) => (n.amended_at ? "border-l-amber-500" : undefined)}
          onRowClick={(n: any) => setRecordDetail({
            title: `${(n.specialty ?? n.template_specialty ?? "Specialist").replace(/_/g, " ")} note`,
            subtitle: `${fmtDateTime(n.noted_at)} · ${whoDid(n.noted_by_name, n.noted_by) ?? "—"}`,
            icon: Stethoscope,
            badges: [
              ...(n.amended_at ? [{ label: "Amended", tone: "warning" as const }] : []),
              ...(n.icd10_codes ?? []).map((c: string) => ({ label: c, tone: "info" as const })),
            ],
            rows: [
              ["Encounter", n.encounter_id],
              ["Written by", whoDid(n.noted_by_name, n.noted_by)],
              ["Amended", n.amended_at ? fmtDateTime(n.amended_at) : null],
            ],
            sections: specialistNoteRows(n).length > 0
              ? [{ label: "Full note", rows: specialistNoteRows(n) }]
              : undefined,
          })}
          columns={[
            {
              header: "Specialty",
              width: "w-[150px]",
              cell: (n: any) => (
                <Badge variant="outline" className="text-xs capitalize bg-indigo-500/10 border-indigo-500/30 text-indigo-700 dark:text-indigo-400">
                  {(n.specialty ?? n.template_specialty ?? "specialist").replace(/_/g, " ")}
                </Badge>
              ),
            },
            {
              header: "Summary",
              cell: (n: any) => {
                const rows = specialistNoteRows(n);
                return (
                  <CellStack
                    primary={<span className="line-clamp-2 font-normal">{rows.length > 0 ? String(rows[0][1]) : "—"}</span>}
                    secondary={n.icd10_codes?.length ? n.icd10_codes.join(" · ") : undefined}
                    mono
                  />
                );
              },
            },
            { header: "By", width: "w-[140px]", className: "text-muted-foreground", cell: (n: any) => whoDid(n.noted_by_name, n.noted_by) ?? "—" },
            {
              header: "Amended",
              width: "w-[110px]",
              cell: (n: any) => n.amended_at
                ? <Badge variant="outline" className="gap-1 text-xs border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400"><PenLine className="h-2.5 w-2.5" />Yes</Badge>
                : <span className="text-muted-foreground">—</span>,
            },
            { header: "Date", width: "w-[150px]", className: "text-muted-foreground", cell: (n: any) => fmtDateTime(n.noted_at) },
          ]}
        />
      )}
    </div>
  );
}

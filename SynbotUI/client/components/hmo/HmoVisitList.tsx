import { useState } from "react";
import { BookOpen, FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { naira } from "@/components/billing/billing-shared";
import { DATE_SOURCE_HINT, visitDate } from "@/lib/visit-date";
import { cn } from "@/lib/utils";

const WHAT: [string, string, string][] = [["notes", "note", "notes"], ["labs", "test", "tests"], ["scans", "scan", "scans"], ["drugs", "prescription", "prescriptions"]];

export const openClaimsForm = (encounterId: number | string) => window.open(`#/hospital/encounter/${encounterId}/claims-form`, "_blank");

/** A patient's visits for the HMO team: one row for a visit, whatever was done on it, with everything behind it one click
 *  away and one claims form for all of it (client, 16 Dec 2026). */
export function HmoVisitList({ visits, onOpen, first = 10 }: { visits: any[]; onOpen?: (encounterId: number) => void; first?: number }) {
  const [shown, setShown] = useState(first);
  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {visits.slice(0, shown).map((v) => {
          const did = WHAT.filter(([k]) => v.counts?.[k]).map(([k, one, many]) => `${v.counts[k]} ${v.counts[k] === 1 ? one : many}`);
          return (
            <li key={v.id} className="rounded-lg border bg-card p-2.5">
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="text-sm font-semibold" title={DATE_SOURCE_HINT[v.date_source]}>{visitDate(v)}</p>
                  <p className="text-xs text-muted-foreground">{(v.departments ?? []).join(" · ") || "Visit"}{v.is_migrated ? " · before go-live" : ""}</p>
                  {v.chief_complaint && <p className="mt-0.5 line-clamp-2 text-xs">{v.chief_complaint}</p>}
                  {did.length > 0 && <p className="mt-0.5 text-xs text-muted-foreground">{did.join(", ")}</p>}
                </div>
                <div className="text-right">
                  <Badge variant="outline" className={cn("text-xs", v.private ? "text-muted-foreground" : "border-primary/40 bg-primary/5 text-primary")}>{v.payer ?? "Payer not recorded"}</Badge>
                  {v.billed != null && <p className="mt-1 text-sm font-semibold tabular-nums">{naira(v.billed)}</p>}
                </div>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {onOpen && <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => onOpen(v.main_encounter_id)}><BookOpen className="h-3.5 w-3.5" /> Open visit</Button>}
                <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => openClaimsForm(v.main_encounter_id)}><FileText className="h-3.5 w-3.5" /> Claims form</Button>
              </div>
            </li>
          );
        })}
      </ul>
      {visits.length > shown && <Button size="sm" variant="ghost" className="w-full" onClick={() => setShown((n) => n + 20)}>Show more ({visits.length - shown} earlier)</Button>}
    </div>
  );
}

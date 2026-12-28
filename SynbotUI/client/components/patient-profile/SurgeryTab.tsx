/**
 * The patient chart's Surgery tab: theatre cases.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { Badge } from "@/components/ui/badge";
import { Scissors } from "lucide-react";
import { type Dispatch } from "react";
import { fmtDate } from "./profile-shared";

export interface SurgeryTabProps {
  theatreCases: any[];
  setTheatrePanelCase: Dispatch<any>;
}

export function SurgeryTab({ theatreCases, setTheatrePanelCase }: SurgeryTabProps) {
  return (
    <div className="space-y-3">
      {theatreCases.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          <Scissors className="h-7 w-7 opacity-30" />No surgical cases
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 border-b">
                {["Procedure","Theatre","Surgeon","Urgency","Status","Date"].map(h => (
                  <th key={h} className="px-3 py-2 text-left text-xs font-medium text-muted-foreground">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {theatreCases.map((c: any) => (
                <tr
                  key={c.id}
                  // The theatre panel renders the operative note,
                  // anaesthetic record and post-op notes as documents.
                  // They were previously crammed into value cells,
                  // which is where an operative note reads worst.
                  onClick={() => setTheatrePanelCase(c)}
                  className="border-b last:border-0 cursor-pointer hover:bg-muted/40 transition-colors"
                >
                  <td className="px-3 py-2 font-medium">{c.procedure_name}</td>
                  <td className="px-3 py-2 text-muted-foreground">{c.theatre_name ?? "—"}</td>
                  <td className="px-3 py-2 text-muted-foreground">{c.surgeon_id ?? "—"}</td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className="text-xs capitalize">{c.urgency}</Badge>
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className="text-xs capitalize">{c.status?.replace(/_/g," ")}</Badge>
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">{fmtDate(c.scheduled_date)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * The patient chart's Labs tab: results with their trends and reference ranges.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { AlertTriangle, TrendingUp } from "lucide-react";
import { type Dispatch } from "react";
import { ProfileData, fmtDate } from "./profile-shared";

export interface LabsTabProps {
  data: ProfileData;
  refRanges: any[];
  setLabPanelOrder: Dispatch<any>;
}

export function LabsTab({ data, refRanges, setLabPanelOrder }: LabsTabProps) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">Resulted lab orders with reference ranges</p>
      {(data?.lab_orders ?? []).filter((o: any) => o.status === "resulted" || o.result_summary).length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          <TrendingUp className="h-7 w-7 opacity-30" />No results yet
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 border-b">
                {["Test","Result","Reference","Interp.","Date"].map(h => (
                  <th key={h} className="px-3 py-2 text-left text-xs font-medium text-muted-foreground">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(data?.lab_orders ?? []).filter((o: any) => o.result_summary || o.result_value).map((o: any) => {
                const ref = refRanges.find(r => r.test_name?.toLowerCase() === o.test_name?.toLowerCase());
                const val = parseFloat(o.result_value ?? o.result_summary ?? "");
                const isAbnormal = ref && !isNaN(val) && (val < (ref.normal_low ?? -Infinity) || val > (ref.normal_high ?? Infinity));
                return (
                  <tr
                    key={o.id}
                    onClick={() => setLabPanelOrder(o)}
                    className={cn("border-b last:border-0 cursor-pointer hover:bg-muted/40 transition-colors", isAbnormal && "bg-red-50/50")}
                  >
                    <td className="px-3 py-2 font-medium">{o.test_name}</td>
                    <td className={cn("px-3 py-2 font-semibold", isAbnormal ? "text-red-700" : "text-green-700")}>
                      {o.result_summary ?? o.result_value ?? "—"}
                      {isAbnormal && <AlertTriangle className="inline ml-1 h-3 w-3 text-red-600" />}
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      {ref ? `${ref.normal_low ?? "?"}–${ref.normal_high ?? "?"} ${ref.unit ?? ""}` : o.reference_range ?? "—"}
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant="outline" className="text-xs capitalize">{o.interpretation ?? "—"}</Badge>
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{fmtDate(o.resulted_at ?? o.ordered_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

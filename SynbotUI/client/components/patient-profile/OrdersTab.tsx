/**
 * The patient chart's Orders tab: lab and imaging orders and their reports.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { type RecordDetail } from "@/components/patient/RecordDetailPanel";
import { CellStack, RecordTable } from "@/components/patient/RecordTable";
import { ViewReportButton } from "@/components/reports/ResultReport";
import { plainPreview } from "@/components/shared/RichTextEditor";
import { Badge } from "@/components/ui/badge";
import { FlaskConical, ScanLine } from "lucide-react";
import { type Dispatch, type SetStateAction } from "react";
import { ProfileData, URGENCY_ACCENT, fmtDate, fmtDateTime, isPlaceholderRecord, whoDid } from "./profile-shared";

export interface OrdersTabProps {
  data: ProfileData;
  setRecordDetail: Dispatch<SetStateAction<RecordDetail>>;
  setLabPanelOrder: Dispatch<any>;
  radOrders: any[];
  setRadPanelOrder: Dispatch<any>;
  setRadPanelTab: Dispatch<SetStateAction<string>>;
}

export function OrdersTab({ data, setRecordDetail, setLabPanelOrder, radOrders, setRadPanelOrder, setRadPanelTab }: OrdersTabProps) {
  return (
    <div className="space-y-5">
      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lab Orders</h3>
        <RecordTable
          rows={data?.lab_orders ?? []}
          rowKey={(o: any) => o.id}
          emptyIcon={<FlaskConical className="h-6 w-6" />}
          emptyLabel="No lab orders"
          accent={(o: any) => URGENCY_ACCENT[o.urgency ?? "routine"]}
          onRowClick={(o: any) => {
            const noDetail = isPlaceholderRecord(o.test_name, o.external_source);
            // A placeholder row carries no test name, so the full lab
            // panel would open on nothing. Say why instead.
            if (noDetail) {
              setRecordDetail({
                title: "Lab order",
                subtitle: `Ordered ${fmtDateTime(o.ordered_at)}`,
                rows: [
                  ["Status", o.status?.replace(/_/g, " ")],
                  ["Ordered by", whoDid(o.ordered_by_name, o.ordered_by)],
                ],
                blocks: [{
                  label: "Why there is no detail",
                  text: "This came across from the legacy system as a billing line only — no test name, sample or result was recorded against it there.",
                }],
              });
            } else {
              setLabPanelOrder(o);
            }
          }}
          columns={[
            {
              header: "Test",
              cell: (o: any) => {
                const noDetail = isPlaceholderRecord(o.test_name, o.external_source);
                return (
                  <CellStack
                    muted={noDetail}
                    primary={noDetail ? "No test detail captured" : o.test_name}
                    secondary={noDetail ? "Legacy record — only an internal catalog ID was kept" : undefined}
                  />
                );
              },
            },
            { header: "Result", cell: (o: any) => o.result_summary ?? <span className="text-muted-foreground">—</span> },
            { header: "Urgency", width: "w-[90px]", cell: (o: any) => <Badge variant="outline" className="text-xs uppercase">{o.urgency ?? "—"}</Badge> },
            { header: "Status", width: "w-[120px]", cell: (o: any) => <Badge variant="outline" className="text-xs capitalize">{o.status?.replace(/_/g, " ") ?? "—"}</Badge> },
            { header: "Ordered", width: "w-[110px]", className: "text-muted-foreground", cell: (o: any) => fmtDate(o.ordered_at) },
            { header: "", width: "w-[130px]", cell: (o: any) => (o.result_summary || ["resulted", "verified", "completed"].includes(o.status))
                ? <ViewReportButton kind="lab" orderIds={[o.id]} variant="ghost" /> : null },
          ]}
        />
      </div>

      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Imaging Orders</h3>
        <RecordTable
          rows={radOrders}
          rowKey={(o: any) => o.id}
          emptyIcon={<ScanLine className="h-6 w-6" />}
          emptyLabel="No imaging orders"
          accent={(o: any) => URGENCY_ACCENT[o.urgency ?? "routine"]}
          onRowClick={(o: any) => { setRadPanelOrder(o); setRadPanelTab(o.reported_at ? "report" : "detail"); }}
          columns={[
            {
              header: "Study",
              cell: (o: any) => (
                <CellStack
                  primary={`${o.modality?.toUpperCase() ?? "Imaging"}${o.body_part ? ` — ${o.body_part}` : ""}`}
                  secondary={o.clinical_indication}
                />
              ),
            },
            { header: "Impression", cell: (o: any) => (o.impression ? plainPreview(o.impression) : null) ?? <span className="text-muted-foreground">—</span> },
            { header: "Status", width: "w-[120px]", cell: (o: any) => <Badge variant="outline" className="text-xs capitalize">{o.status?.replace(/_/g, " ") ?? "—"}</Badge> },
            { header: "Ordered", width: "w-[110px]", className: "text-muted-foreground", cell: (o: any) => fmtDate(o.ordered_at) },
            { header: "", width: "w-[130px]", cell: (o: any) => (o.report || o.impression || o.findings)
                ? <ViewReportButton kind="scan" orderIds={[o.id]} variant="ghost" /> : null },
          ]}
        />
      </div>
    </div>
  );
}

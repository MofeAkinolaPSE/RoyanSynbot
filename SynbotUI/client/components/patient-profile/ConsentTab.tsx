/**
 * The patient chart's Consent tab: consents signed, refused or withdrawn, each printable.
 * Moved unchanged out of pages/PatientProfile.tsx (stage 2, Dec 2026): the page passes in exactly what it used.
 */
import { consentPrintUrl, consentTitle } from "@/components/patient/ConsentDialog";
import { type RecordDetail } from "@/components/patient/RecordDetailPanel";
import { CellStack, RecordTable } from "@/components/patient/RecordTable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CheckCircle2, Plus, Printer, ShieldAlert, XCircle } from "lucide-react";
import { type Dispatch, type SetStateAction } from "react";
import { fmtDateTime, whoDid } from "./profile-shared";

export interface ConsentTabProps {
  consents: any[];
  setConsentOpen: Dispatch<SetStateAction<boolean>>;
  setRecordDetail: Dispatch<SetStateAction<RecordDetail>>;
  patientNumId: number;
}

export function ConsentTab({ consents, setConsentOpen, setRecordDetail, patientNumId }: ConsentTabProps) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{consents.length} record{consents.length !== 1 ? "s" : ""}</p>
        <Button size="sm" variant="outline" className="h-7 gap-1.5 text-xs" onClick={() => setConsentOpen(true)}>
          <Plus className="h-3 w-3" /> New consent form
        </Button>
      </div>
      <RecordTable
        rows={consents}
        rowKey={(c: any) => c.id}
        emptyIcon={<ShieldAlert className="h-6 w-6" />}
        emptyLabel="No consent records"
        // A refusal is the row a reader must not miss.
        accent={(c: any) => (c.consented ? undefined : "border-l-red-500")}
        onRowClick={(c: any) => setRecordDetail({
          title: consentTitle(c),
          subtitle: c.signed_at ? fmtDateTime(c.signed_at) : undefined,
          icon: ShieldAlert,
          badges: [c.consented
            ? { label: "Consented", tone: "success" as const }
            : { label: "Refused", tone: "danger" as const }],
          rows: [
            ["Decision", c.consented ? "Consented" : "Refused"],
            ["Signed", c.signed_at ? fmtDateTime(c.signed_at) : null],
            ["Captured by", whoDid(c.captured_by_name, c.captured_by)],
            ["Procedure", c.procedure_name],
            ["Site / side", c.procedure_site],
            ["Explained by", c.explained_by],
            ["Signed by", c.signed_by_name ? `${c.signed_by_name}${c.signer_relationship ? ` (${c.signer_relationship})` : ""}` : null],
            ["Signature", c.signature_url ? "Signed on the screen" : c.consented ? "Agreed, recorded by staff" : "Refused, recorded by staff"],
            ["Witness", c.witness_name],
          ],
          blocks: [{ label: "Risks explained", text: c.risks_explained }, { label: "Benefits", text: c.benefits },
            { label: "Alternatives", text: c.alternatives }, { label: "Notes", text: c.notes }],
        })}
        columns={[
          {
            header: "Type",
            cell: (c: any) => (
              <CellStack
                primary={<span>{consentTitle(c)}</span>}
                secondary={c.witness_name ? `Witness: ${c.witness_name}` : undefined}
              />
            ),
          },
          {
            header: "Decision",
            width: "w-[130px]",
            cell: (c: any) => c.consented
              ? <Badge variant="outline" className="gap-1 text-xs border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400"><CheckCircle2 className="h-2.5 w-2.5" />Consented</Badge>
              : <Badge variant="outline" className="gap-1 text-xs border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400"><XCircle className="h-2.5 w-2.5" />Refused</Badge>,
          },
          { header: "Captured by", width: "w-[150px]", className: "text-muted-foreground", cell: (c: any) => whoDid(c.captured_by_name, c.captured_by) ?? "—" },
          { header: "Signed", width: "w-[150px]", className: "text-muted-foreground", cell: (c: any) => fmtDateTime(c.signed_at) },
          {
            header: "", width: "w-[90px]",
            cell: (c: any) => (
              <Button size="sm" variant="outline" className="h-7 gap-1 text-xs"
                onClick={(e) => { e.stopPropagation(); window.open(consentPrintUrl(patientNumId!, c.id), "_blank"); }}>
                <Printer className="h-3 w-3" /> Form
              </Button>
            ),
          },
        ]}
      />
    </div>
  );
}

/**
 * Pharmacy quality control, on the pharmacy's live batches: expired stock to quarantine and dispose,
 * stock expiring in the next 90 days, batches missing the facts QC needs (expiry date, cost), medication
 * incidents (reported here or on Quality & Safety - one register) and recalls (services/pharmacy_recalls.py:
 * a batch frozen and traced to every patient invoice that took it out).
 *
 * Replaces a page from the pharma product (NAFDAC batch release, temperature logs) that called /qc/*
 * routes this hospital never had.
 */
import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CalendarClock, FileWarning, FlaskConical, Pill, Plus, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { ExpiredStockTab } from "@/components/pharmacy/ExpiredStockTab";
import { NewRecallSheet, RecallsPanel } from "@/components/recalls/RecallWorkspace";
import { MED_ERROR_TYPES, MED_STAGES, MedicationIncidentSheet } from "@/components/quality/MedicationIncidentSheet";
import { api } from "@/lib/api-client";
import { fmtDay } from "./ReportComposer";

type Dict = Record<string, any>;
const M = (v: any) => { const n = Number(v ?? 0); return Math.abs(n) >= 1e6 ? `₦${(n / 1e6).toFixed(1)}M` : `₦${Math.round(n).toLocaleString()}`; };

export default function QualityControl() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const tab = params.get("tab") ?? "expired";
  const setTab = (t: string) => { const p = new URLSearchParams(params); p.set("tab", t); p.delete("recall"); p.delete("new"); setParams(p, { replace: true }); };
  const q = useQuery({ queryKey: ["quality", "pharmacy-qc"], queryFn: () => api.quality.pharmacyQc() });
  const d: Dict = q.data ?? {};
  const rc: Dict = d.recalls ?? {};
  const [reporting, setReporting] = useState(false);
  const [recallFrom, setRecallFrom] = useState<Dict | null>(null);
  const openRecall = (id: number) => { const p = new URLSearchParams(params); p.set("tab", "recalls"); p.set("recall", String(id)); setParams(p, { replace: true }); };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon={FlaskConical} title="Pharmacy Quality Control"
        subtitle="Expiry, batch records, medication incidents and recalls, on the pharmacy's live batches"
        actions={<Button size="sm" data-tour-id="qc-report-incident" onClick={() => setReporting(true)}><Pill className="mr-1 h-4 w-4" />Report medication incident</Button>} />
      <KpiStrip items={[
        { label: "Expired, still on the shelf", value: M(d.expired?.value), icon: AlertTriangle, tone: d.expired?.batches ? "danger" : "default",
          sub: `${d.expired?.batches ?? 0} batches · ${d.expired?.products ?? 0} products`, onClick: () => setTab("expired") },
        { label: "Expiring within 90 days", value: M(d.expiring_90?.value), icon: CalendarClock, tone: d.expiring_90?.batches ? "warning" : "default",
          sub: `${d.expiring_90?.batches ?? 0} batches`, onClick: () => setTab("expiring") },
        { label: "Batches missing QC facts", value: (d.missing?.batches ?? 0).toLocaleString(), icon: FileWarning,
          tone: d.missing?.batches ? "warning" : "default", sub: `${d.missing?.no_expiry ?? 0} no expiry · ${d.missing?.no_cost ?? 0} no cost`, onClick: () => setTab("missing") },
        { label: "Medication incidents open", value: d.medication_incidents_open ?? 0, icon: Pill, tone: d.medication_incidents_open ? "warning" : "default",
          sub: `${d.medication_incidents_summary?.last_30 ?? 0} in the last 30 days · ${d.medication_incidents_summary?.total ?? 0} in all`, onClick: () => setTab("incidents") },
        { label: "Recalls open", value: rc.open ?? 0, icon: ShieldAlert, tone: rc.open ? "danger" : "default",
          sub: rc.open ? `${rc.to_contact ?? 0} patients to contact · ${rc.frozen_batches ?? 0} batches frozen` : "No batch under recall", onClick: () => setTab("recalls") },
      ]} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="expired">Expired stock</TabsTrigger>
          <TabsTrigger value="expiring">Expiring soon</TabsTrigger>
          <TabsTrigger value="missing">Missing expiry / cost</TabsTrigger>
          <TabsTrigger value="incidents">Medication incidents{d.medication_incidents_open ? ` (${d.medication_incidents_open})` : ""}</TabsTrigger>
          <TabsTrigger value="recalls">Recalls{rc.open ? ` (${rc.open})` : ""}</TabsTrigger>
        </TabsList>
        <TabsContent value="expired" className="mt-4"><ExpiredStockTab /></TabsContent>
        <TabsContent value="expiring" className="mt-4">
          <div className="rounded-xl border bg-card">
            <Table>
              <TableHeader><TableRow><TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead className="text-right">Quantity</TableHead>
                <TableHead className="text-right">Value</TableHead><TableHead>Expires</TableHead><TableHead>Supplier</TableHead></TableRow></TableHeader>
              <TableBody>
                {(d.expiring ?? []).length === 0 && <TableRow><TableCell colSpan={6} className="py-6 text-center text-sm text-muted-foreground">Nothing expires in the next 90 days.</TableCell></TableRow>}
                {(d.expiring ?? []).map((b: Dict) => (
                  <TableRow key={b.id}>
                    <TableCell className="font-medium">{b.drug}</TableCell>
                    <TableCell className="font-mono text-xs">{b.batch_number}{b.status && b.status !== "AVAILABLE" && <Badge variant="outline" className="ml-1 border-red-300 text-[10px] text-red-600">recalled</Badge>}</TableCell>
                    <TableCell className="text-right tabular-nums">{Number(b.quantity_on_hand).toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{M(b.value)}</TableCell>
                    <TableCell className={b.days_left <= 30 ? "text-red-600" : "text-amber-600"}>{fmtDay(b.expiry_date)} <span className="text-xs">({b.days_left} days)</span></TableCell>
                    <TableCell className="text-xs">{b.supplier ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
        <TabsContent value="missing" className="mt-4">
          <p className="mb-2 text-xs text-muted-foreground">
            {d.missing?.batches ? `${d.missing.batches} batches (${Number(d.missing.no_expiry_units ?? 0).toLocaleString()} units) are on the shelf with no expiry date or no cost. ` : ""}
            A batch with no expiry date cannot be watched for expiry ("no expiry recorded" is not "does not expire"); a batch with no cost is left out of the stock value and the books' opening stock. Correct them on Pharmacy › Inventory.</p>
          <div className="rounded-xl border bg-card">
            <Table>
              <TableHeader><TableRow><TableHead>Drug</TableHead><TableHead>Batch</TableHead><TableHead className="text-right">Quantity</TableHead><TableHead>Missing</TableHead><TableHead>Received</TableHead></TableRow></TableHeader>
              <TableBody>
                {(d.missing_list ?? []).length === 0 && <TableRow><TableCell colSpan={5} className="py-6 text-center text-sm text-muted-foreground">Every batch on the shelf has an expiry date and a cost.</TableCell></TableRow>}
                {(d.missing_list ?? []).map((b: Dict) => (
                  <TableRow key={b.id}>
                    <TableCell className="font-medium">{b.drug}</TableCell><TableCell className="font-mono text-xs">{b.batch_number}</TableCell>
                    <TableCell className="text-right tabular-nums">{Number(b.quantity_on_hand).toLocaleString()}</TableCell>
                    <TableCell className="space-x-1">{b.no_expiry && <Badge variant="outline" className="border-amber-400 text-amber-600">expiry date</Badge>}{b.no_cost && <Badge variant="outline">unit cost</Badge>}</TableCell>
                    <TableCell className="text-xs">{fmtDay(b.received_at) || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
        <TabsContent value="incidents" className="mt-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">One register with Quality & Safety: an incident reported here is investigated there, and the other way round. Click a row to open it.</p>
            <Button size="sm" onClick={() => setReporting(true)}><Plus className="mr-1 h-4 w-4" />Report medication incident</Button>
          </div>
          <div className="rounded-xl border bg-card">
            <Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Drug · batch</TableHead><TableHead>What happened</TableHead><TableHead>Patient</TableHead><TableHead>Harm</TableHead><TableHead>Status</TableHead><TableHead>Recall</TableHead></TableRow></TableHeader>
              <TableBody>
                {(d.medication_incidents ?? []).length === 0 && <TableRow><TableCell colSpan={7} className="py-6 text-center text-sm text-muted-foreground">No medication incidents recorded.</TableCell></TableRow>}
                {(d.medication_incidents ?? []).map((x: Dict) => (
                  <TableRow key={x.id} className="cursor-pointer" onClick={() => navigate(`/hospital/quality?incident=${x.id}`)}>
                    <TableCell className="text-xs">{fmtDay(x.date)}</TableCell>
                    <TableCell><div className="font-medium">{x.drug_name ?? "—"}</div><div className="font-mono text-[11px] text-muted-foreground">{x.batch_number ?? ""}</div></TableCell>
                    <TableCell className="max-w-md text-sm">
                      <div>{x.description}</div>
                      <div className="text-[11px] text-muted-foreground">{[MED_ERROR_TYPES[x.med_error_type], x.med_stage && `at ${MED_STAGES[x.med_stage]?.toLowerCase()}`, x.reached_patient === true ? "reached the patient" : x.reached_patient === false ? "did not reach the patient" : null, x.ward].filter(Boolean).join(" · ")}</div>
                    </TableCell>
                    <TableCell className="text-xs">{x.patient ? <>{x.patient}<div className="font-mono text-[11px] text-muted-foreground"><Mrn v={x.mrn} /></div></> : "—"}</TableCell>
                    <TableCell className="text-xs capitalize">{String(x.severity).replace(/_/g, " ")}</TableCell>
                    <TableCell><Badge variant="outline" className="capitalize">{String(x.status).replace(/_/g, " ")}</Badge></TableCell>
                    <TableCell className="text-xs" onClick={(e) => e.stopPropagation()}>
                      {x.recall_id ? <button className="font-mono text-primary hover:underline" onClick={() => openRecall(x.recall_id)}>{x.recall_number}</button>
                        : x.batch_id ? <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setRecallFrom(x)}>Recall batch</Button> : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
        <TabsContent value="recalls" className="mt-4 space-y-2">
          {rc.refunds_due > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{M(rc.refunds_due)} is due back to patients on Hope invoices; Finance has been told for each one.</p>}
          {rc.frozen_batches > 0 && <p className="text-xs text-muted-foreground">{rc.frozen_batches} batch record(s) frozen, holding {Number(rc.frozen_units).toLocaleString()} units ({M(rc.frozen_value)} at cost): they can't be dispensed.</p>}
          <RecallsPanel />
        </TabsContent>
      </Tabs>
      <MedicationIncidentSheet open={reporting} onOpenChange={setReporting}
        onRecall={(inc) => { setReporting(false); setRecallFrom(inc); }} />
      <NewRecallSheet open={!!recallFrom} onOpenChange={(o) => !o && setRecallFrom(null)}
        prefill={recallFrom ? { batch_id: recallFrom.batch_id, dispensing_id: recallFrom.dispensing_id ?? undefined, incident_id: recallFrom.id,
          reason: recallFrom.description, label: `${recallFrom.drug_name ?? "The drug"} · from the medication incident` } : undefined}
        onOpened={(id) => { setRecallFrom(null); openRecall(id); }} />
    </div>
  );
}

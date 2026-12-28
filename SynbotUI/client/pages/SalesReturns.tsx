/**
 * Pharmacy > Sales returns (client, 28 Dec 2026): every drug a patient brought back, in one register. The pharmacist
 * starts a return here, finding the drug by patient name, MRN or drug, without opening the prescription. The pharmacist
 * or an admin then confirms it really came back (their own return too); a pharmacy technician's waits for one of them.
 * The return itself (stock, bill, Roy Books) is services/prescription_changes.sales_return.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock, PackageCheck, PackageX, Search, Undo2, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/workspace/PageHeader";
import { KpiStrip } from "@/components/workspace/KpiStrip";
import { Mrn } from "@/components/shared/Mrn";
import { useAuth } from "@/components/AuthProvider";
import { SalesReturnDialog, canRecordReturn } from "@/components/pharmacy/SalesReturnDialog";
import { api } from "@/lib/api-client";

type Dict = Record<string, any>;
const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const when = (v?: string) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export default function SalesReturns() {
  const qc = useQueryClient();
  const { roles, isPharmTech } = useAuth();
  const canRecord = canRecordReturn(roles);
  // an admin or the pharmacist confirms, their own return too; a pharmacy technician's return waits for one of them
  const canCheck = roles.includes("admin") || (roles.includes("pharmacist") && !isPharmTech);
  const [from, setFrom] = useState(isoDay(new Date(Date.now() - 30 * 864e5)));
  const [to, setTo] = useState(isoDay(new Date()));
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "awaiting" | "checked">("all");
  const [starting, setStarting] = useState(false);
  const [checking, setChecking] = useState<Dict | null>(null);

  const reg = useQuery({
    queryKey: ["sales-returns", from, to, search, status],
    queryFn: () => api.hospital.pharmacy.salesReturns({ from, to, q: search.trim() || undefined, status }),
  });
  const t = reg.data?.totals;
  const rows = reg.data?.returns ?? [];
  const refresh = () => void qc.invalidateQueries({ queryKey: ["sales-returns"] });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader icon={Undo2} title="Sales returns"
        subtitle="Drugs patients brought back: what came back, its value, whether it went back on the shelf, and who checked it"
        actions={canRecord && <Button size="sm" data-tour-id="sales-returns-new" onClick={() => setStarting(true)}><Undo2 className="mr-1 h-4 w-4" />New sales return</Button>} />
      <KpiStrip items={[
        { label: "Returns", value: t?.count ?? 0, icon: Undo2, sub: `${reg.data?.from ?? from} to ${reg.data?.to ?? to}`, onClick: () => setStatus("all") },
        { label: "Value returned", value: naira(t?.value), icon: Wallet, sub: "at the price charged" },
        { label: "Not back on the shelf", value: t?.not_restocked ?? 0, icon: PackageX, tone: t?.not_restocked ? "warning" : "default",
          sub: `${naira(t?.not_restocked_value)} opened, damaged or expired · ${t?.restocked ?? 0} back on the shelf` },
        { label: "Awaiting check", value: t?.awaiting_check ?? 0, icon: Clock, tone: t?.awaiting_check ? "warning" : "default",
          sub: "the pharmacist or an admin confirms it came back", onClick: () => setStatus("awaiting") },
      ]} />

      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted-foreground">From<Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-8 w-40" /></label>
        <label className="text-xs text-muted-foreground">To<Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="h-8 w-40" /></label>
        <div className="relative">
          <Search className="absolute left-2 top-2 h-4 w-4 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Patient, MRN or drug" className="h-8 w-60 pl-8" />
        </div>
        <Tabs value={status} onValueChange={(v) => setStatus(v as any)} className="ml-auto">
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="awaiting">Awaiting check{t?.awaiting_check ? ` (${t.awaiting_check})` : ""}</TabsTrigger>
            <TabsTrigger value="checked">Checked</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <div className="rounded-xl border bg-card">
        <Table>
          <TableHeader><TableRow>
            <TableHead>When</TableHead><TableHead>Patient</TableHead><TableHead>Drug</TableHead>
            <TableHead className="text-right">Came back</TableHead><TableHead className="text-right">Value</TableHead>
            <TableHead>Shelf</TableHead><TableHead>Why</TableHead><TableHead>Recorded by</TableHead><TableHead>Bill</TableHead><TableHead>Check</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {reg.isLoading && <TableRow><TableCell colSpan={10} className="py-6 text-center text-sm text-muted-foreground">Loading...</TableCell></TableRow>}
            {reg.isError && <TableRow><TableCell colSpan={10} className="py-6 text-center text-sm text-red-600">{(reg.error as any)?.message}</TableCell></TableRow>}
            {!reg.isLoading && !reg.isError && rows.length === 0 && (
              <TableRow><TableCell colSpan={10} className="py-6 text-center text-sm text-muted-foreground">No sales returns in this period.</TableCell></TableRow>
            )}
            {rows.map((r: Dict) => (
              <TableRow key={r.id}>
                <TableCell className="whitespace-nowrap text-xs">{when(r.processed_at)}</TableCell>
                <TableCell className="text-xs"><div className="font-medium">{r.patient_name}</div><Mrn v={r.mrn} /></TableCell>
                <TableCell className="text-xs"><div className="font-medium">{r.drug_name}</div>
                  <div className="text-muted-foreground">{r.batch_number ? `Batch ${r.batch_number} · ` : ""}given {when(r.dispensed_at)}</div></TableCell>
                <TableCell className="text-right tabular-nums">{r.quantity_returned.toLocaleString()} {r.unit ?? ""}</TableCell>
                <TableCell className="text-right tabular-nums">{naira(r.value)}</TableCell>
                <TableCell>{r.restocked
                  ? <Badge variant="outline" className="border-emerald-300 text-emerald-700"><PackageCheck className="mr-1 h-3 w-3" />Back on shelf</Badge>
                  : <Badge variant="outline" className="border-amber-300 text-amber-700"><PackageX className="mr-1 h-3 w-3" />Not on shelf</Badge>}</TableCell>
                <TableCell className="max-w-[14rem] text-xs">{r.reason}</TableCell>
                <TableCell className="text-xs">{r.processed_by_name}</TableCell>
                <TableCell className="max-w-[14rem] text-xs text-muted-foreground">{r.bill_note || "-"}</TableCell>
                <TableCell className="text-xs">
                  {r.confirmed_at
                    ? <span className="flex items-start gap-1 text-emerald-700"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{r.confirmed_by_name}{r.own_check ? " (own return)" : ""}<br /><span className="text-muted-foreground">{when(r.confirmed_at)}{r.confirm_note ? ` · ${r.confirm_note}` : ""}</span></span></span>
                    : canCheck
                      ? <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setChecking(r)}>Confirm it came back</Button>
                      : <span className="text-muted-foreground">Awaiting check by the pharmacist or an admin</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <StartReturn open={starting} onOpenChange={setStarting} onDone={refresh} />
      <ConfirmReturn row={checking} onClose={() => setChecking(null)} onDone={refresh} />
    </div>
  );
}

/** Find what can still come back (by patient name, MRN or drug), then record it with the usual dialog. */
function StartReturn({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState<Dict | null>(null);
  const qc = useQueryClient();
  const found = useQuery({
    queryKey: ["sales-returnable", term.trim()],
    queryFn: () => api.hospital.pharmacy.salesReturnable(term.trim()),
    enabled: open && term.trim().length >= 2,
  });
  const items = found.data?.items ?? [];
  return (
    <>
      <Dialog open={open && !picked} onOpenChange={(o) => { if (!o) { setTerm(""); } onOpenChange(o); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Undo2 className="h-4 w-4" />New sales return</DialogTitle>
            <DialogDescription>Find the drug the patient brought back: type their name, MRN or the drug. Drugs given in the last 4 months that are still with the patient are shown.</DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input autoFocus value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Patient name, MRN or drug" className="pl-8" />
          </div>
          <div className="max-h-[50vh] space-y-1.5 overflow-y-auto">
            {term.trim().length < 2 && <p className="text-xs text-muted-foreground">Type at least 2 letters.</p>}
            {found.isFetching && <p className="text-xs text-muted-foreground">Looking...</p>}
            {term.trim().length >= 2 && !found.isFetching && items.length === 0 && (
              <p className="text-xs text-muted-foreground">Nothing given that can come back. Drugs given in Hope, and ward drugs given shift by shift, are corrected on the prescription instead.</p>
            )}
            {items.map((it: Dict) => (
              <button key={it.dispensing_id} type="button" onClick={() => setPicked(it)}
                className="flex w-full items-center gap-3 rounded-md border p-2 text-left text-xs hover:bg-muted">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{it.drug_name}</div>
                  <div className="text-muted-foreground">{it.patient_name} · <span className="font-mono">{it.mrn}</span> · given {when(it.dispensed_at)}{it.batch_number ? ` · batch ${it.batch_number}` : ""}</div>
                </div>
                <div className="text-right">
                  <div className="font-medium">{it.left.toLocaleString()} {it.unit ?? ""} with the patient</div>
                  <div className="text-muted-foreground">{it.quantity_dispensed.toLocaleString()} given{it.returned ? `, ${it.returned.toLocaleString()} already back` : ""}</div>
                </div>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      {picked && (
        <SalesReturnDialog rx={{ id: picked.prescription_id, drug_name: picked.drug_name, unit: picked.unit }}
          open={!!picked} max={picked.left} dispensingId={picked.dispensing_id}
          onOpenChange={(o) => { if (!o) setPicked(null); }}
          onDone={() => { setPicked(null); setTerm(""); onOpenChange(false); void qc.invalidateQueries({ queryKey: ["sales-returnable"] }); onDone(); }} />
      )}
    </>
  );
}

function ConfirmReturn({ row, onClose, onDone }: { row: Dict | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const mut = useMutation({
    mutationFn: () => api.hospital.pharmacy.confirmSalesReturn(row!.id, note.trim() || undefined),
    onSuccess: () => { toast.success("Checked: the return is confirmed"); setNote(""); onClose(); onDone(); },
    onError: (e: any) => toast.error(e?.message || "Could not confirm"),
  });
  return (
    <Dialog open={!!row} onOpenChange={(o) => { if (!o) { setNote(""); onClose(); } }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Confirm the return</DialogTitle>
          <DialogDescription>
            {row && <>{row.quantity_returned.toLocaleString()} {row.unit ?? ""} of {row.drug_name} from {row.patient_name}.{" "}
              {row.restocked ? "Check it is back on the shelf." : "Check it is set aside (not for sale)."}</>}
          </DialogDescription>
        </DialogHeader>
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional), e.g. counted, on shelf B3" maxLength={500} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={mut.isPending} onClick={() => mut.mutate()}><CheckCircle2 className="mr-1 h-4 w-4" />Confirm it came back</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

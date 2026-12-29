/**
 * Scancare's daily sales report (client, 17 Dec 2026): what the front desk sold and received on a day, client by
 * client, with the totals for cash, POS and transfer. Print it, or download it for Excel.
 */
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Letterhead } from "@/pages/HospitalInvoice";
import { printReport } from "@/components/reports/ResultReport";
import { downloadCsv } from "@/lib/books-api";
import { api } from "@/lib/api-client";
import { useIdentity, brand } from "@/lib/identity";

type Dict = Record<string, any>;
const money = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const lagosToday = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
const time = (v: any, dated: boolean) => new Date(v).toLocaleString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", ...(dated ? { day: "numeric", month: "short" } : {}) });
const day = (v: string) => new Date(`${v}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

const cell = "border border-gray-400 px-1.5 py-1 align-top";

function Split({ title, rows, unit }: { title: string; rows: Dict[]; unit?: string }) {
  if (!rows?.length) return null;
  return (
    <div className="break-inside-avoid">
      <p className="mb-1 font-semibold">{title}</p>
      <table className="w-full border-collapse text-xs"><tbody>
        {rows.map((r) => (
          <tr key={r.name}><td className={cell}>{r.name}</td><td className={`${cell} w-16 text-right tabular-nums`}>{r.count}{unit ? ` ${unit}` : ""}</td>
            <td className={`${cell} w-28 text-right tabular-nums`}>{money(r.amount)}</td></tr>
        ))}
      </tbody></table>
    </div>
  );
}

export function ScancareDayReport() {
  const { running } = useIdentity();
  const [from, setFrom] = useState(lagosToday());
  const [to, setTo] = useState(lagosToday());
  const sheet = useRef<HTMLDivElement>(null);
  const { data: d, isLoading, error } = useQuery({
    queryKey: ["scancare-daily", from, to], queryFn: () => api.hospital.radiology.scancareDaily(from, to), refetchInterval: 60_000, enabled: !!from && !!to });
  const several = from !== to;
  const t = d?.totals ?? {};
  const csv = () => downloadCsv(`scancare-sales-${from}${several ? `-to-${to}` : ""}.csv`, (d?.sales ?? []).map((r: Dict) => ({ ...r, at: time(r.billed_at, true) })), [
    { key: "at", label: "Time" }, { key: "bill_number", label: "Bill" }, { key: "patient", label: "Client" }, { key: "mrn", label: "MRN" }, { key: "service", label: "Service" },
    { key: "quantity", label: "Quantity" }, { key: "amount", label: "Amount" }, { key: "covered", label: "HMO or scheme pays" }, { key: "payer", label: "Payer" },
    { key: "referred_by", label: "Referred by" }, { key: "status", label: "Bill status" }, { key: "staff", label: "Billed by" }]);
  const facts: [string, any][] = [["Clients", t.clients], ["Bills", t.bills], ["Scans booked", d?.work?.booked], ["Scans reported", d?.work?.reported],
    ["Sold", money(t.sold)], ...(Number(t.discount) > 0 ? [["Discount", money(t.discount)] as [string, any]] : []), ["HMOs and schemes to pay", money(t.hmo)],
    ["Received", money(t.received)], ["Still owed by clients", money(t.owing)], ...(t.voided ? [[`Voided bills (${t.voided})`, money(t.voided_amount)] as [string, any]] : [])];
  return (
    <div className="space-y-3">
      <div className="mt-4 flex flex-wrap items-end gap-3" data-tour-id="scancare-report-dates">
        <label className="space-y-1 text-xs text-muted-foreground">From<Input type="date" className="h-9 w-40" max={lagosToday()} value={from}
          onChange={(e) => { const v = e.target.value; setFrom(v); if (v && (!several || v > to)) setTo(v); }} /></label>
        <label className="space-y-1 text-xs text-muted-foreground">To<Input type="date" className="h-9 w-40" min={from} max={lagosToday()} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" className="gap-1.5" disabled={!d?.sales?.length} onClick={csv}><Download className="h-4 w-4" /> Download for Excel</Button>
          <Button className="gap-1.5" data-tour-id="scancare-report-print" disabled={!d} onClick={() => printReport(sheet.current, brand(`Scancare sales ${from}`))}><Printer className="h-4 w-4" /> Print</Button>
        </div>
      </div>
      {error ? <p className="text-sm text-destructive">{(error as any)?.message}</p> : isLoading || !d ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div> : (
        <div className="overflow-x-auto rounded-md border bg-white p-6 shadow-sm">
          <div ref={sheet} className="mx-auto w-full min-w-[680px] max-w-[900px] space-y-4 bg-white text-sm text-black">
            <Letterhead company={running("imaging")} compact />
            <div className="text-center"><p className="text-base font-bold uppercase">Daily sales report</p><p>{day(from)}{several && ` to ${day(to)}`}</p></div>
            <div className="grid grid-cols-4 gap-px border border-gray-400 bg-gray-400">
              {facts.map(([k, v]) => <div key={k} className="bg-white px-2 py-1.5"><p className="text-xs text-gray-600">{k}</p><p className="font-bold tabular-nums">{v ?? 0}</p></div>)}
            </div>
            <div className="grid grid-cols-2 gap-x-5 gap-y-3">
              <Split title="Money received" rows={d.by_method} />
              <Split title="Received by" rows={d.by_staff} />
              <Split title="Scans and tests" rows={d.by_kind} />
              <Split title="Who pays" rows={d.by_payer} />
              <Split title="Who sent them" rows={d.by_referrer} />
            </div>
            {Number(t.received_older) > 0 && <p className="text-xs text-gray-600">{money(t.received_older)} of the money received was for bills made before this day.</p>}
            <Split title="Each service" rows={d.by_service} />
            <div>
              <p className="mb-1 font-semibold">Every sale ({d.sales.length})</p>
              <table className="w-full border-collapse text-xs">
                <thead><tr className="bg-gray-100 text-left">{["Time", "Bill", "Client", "Service", "Payer", "Sent by", "Amount", "Bill is"].map((h) => <th key={h} className={cell}>{h}</th>)}</tr></thead>
                <tbody>
                  {d.sales.length === 0 && <tr><td className={`${cell} py-4 text-center`} colSpan={8}>Nothing was sold.</td></tr>}
                  {d.sales.map((r: Dict) => (
                    <tr key={r.id}><td className={`${cell} whitespace-nowrap`}>{time(r.billed_at, several)}</td><td className={`${cell} font-mono`}>{r.bill_number}</td>
                      <td className={cell}>{r.patient}<span className="block font-mono text-gray-600">{r.mrn}</span></td><td className={cell}>{r.service}{r.quantity !== 1 && ` × ${r.quantity}`}</td>
                      <td className={cell}>{r.payer}</td><td className={cell}>{r.referred_by}</td><td className={`${cell} text-right tabular-nums`}>{money(r.amount)}</td>
                      <td className={cell}>{({ paid: "Paid", partial: "Part paid", pending: "Not paid", disputed: "Waiting for the HMO", waived: "Waived", written_off: "Written off" } as Dict)[r.status] ?? r.status}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <p className="mb-1 font-semibold">Every receipt ({d.receipts.length})</p>
              <table className="w-full border-collapse text-xs">
                <thead><tr className="bg-gray-100 text-left">{["Time", "Receipt", "Client", "Bill", "Method", "Received by", "Amount"].map((h) => <th key={h} className={cell}>{h}</th>)}</tr></thead>
                <tbody>
                  {d.receipts.length === 0 && <tr><td className={`${cell} py-4 text-center`} colSpan={7}>No money was received.</td></tr>}
                  {d.receipts.map((r: Dict) => (
                    <tr key={r.id}><td className={`${cell} whitespace-nowrap`}>{time(r.received_at, several)}</td><td className={`${cell} font-mono`}>{r.receipt_number}</td><td className={cell}>{r.patient}</td>
                      <td className={`${cell} font-mono`}>{r.bill_number}</td><td className={cell}>{r.method}{r.reference && <span className="block text-gray-600">{r.reference}</span>}</td>
                      <td className={cell}>{r.staff}</td><td className={`${cell} text-right tabular-nums`}>{money(r.amount)}</td></tr>
                  ))}
                  {d.receipts.length > 0 && <tr className="font-bold"><td className={cell} colSpan={6}>Total received</td><td className={`${cell} text-right tabular-nums`}>{money(t.received)}</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

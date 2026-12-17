/**
 * Hospital activity -> the books (finance meeting, 9 Dec 2026). For a period: what the hospital did (bills, payments,
 * drugs dispensed, stock and supplier bills, expenses, payroll) and what each became in the accounts - revenue, cost of
 * sales, expenses, cash, receivables, payables, stock - and anything that has not reached the books, with the reason.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Amount, Loading, ErrorNote, Section, useBooks } from "@/components/books/kit";
import { Dict, fmtDate, monthStart, naira, today, yearStart } from "@/lib/books-api";

const LABEL: Record<string, string> = {
  SALES_INVOICE: "Hospital bills (invoices)", BILLING_HMO: "HMO share of bills", BILL: "Hospital bills", RECEIPT: "Payments received at the cashier",
  CUSTOMER_RECEIPT: "Payments received", PAYMENT: "Payments received at the cashier", CREDIT_NOTE: "Discounts, waivers & credits",
  BILL_DISCOUNT: "Discounts", BILL_WAIVER: "Waivers", BILL_WRITEOFF: "Write-offs", BILL_ADJUSTMENT: "Bill corrections",
  BILL_COVER: "HMO cover decisions", PAYMENT_WAIVER: "Waived at the cashier", PAYMENT_HMO: "Moved to HMO at the cashier",
  CUSTOMER_REFUND: "Refunds to patients", DISPENSING: "Drugs dispensed (cost of drugs)", DISPENSE_RETURN: "Drugs returned", DISPENSE_CHANGE: "Drugs changed after they were given",
  PHARMACY_RECEIPT: "Pharmacy stock received", PHARMACY_OPENING: "Opening pharmacy stock", STORE_REORDER: "Store stock received",
  DEPT_STOCK: "Department stores", SUPPLIER_BILL: "Supplier bills & expenses billed", SUPPLIER_PAYMENT: "Supplier payments",
  DEBIT_NOTE: "Returns to suppliers", CASH_VOUCHER: "Expenses paid / money in & out (vouchers)", PAYROLL: "Payroll (salary cost)",
  PAYROLL_PAYMENT: "Salaries paid", STOCK_ADJUSTMENT: "Stock adjustments", FIXED_ASSET: "Fixed assets", DEPRECIATION_RUN: "Depreciation",
  MANUAL: "Journal entries", MANUAL_JOURNAL: "Journal entries", CLAIM_PAYMENT: "HMO claims paid", BILL_VOID: "Bills voided",
  PAYMENT_VOID: "Receipts voided", SALES_INVOICE_VOID: "Invoices voided", SUPPLIER_BILL_VOID: "Supplier bills voided",
};
const label = (t?: string) => (t ? LABEL[t] ?? t.replace(/_/g, " ").toLowerCase() : "Other");
const n = (v: unknown) => Number(v || 0);

export function ActivityInBooks() {
  const [range, setRange] = useState({ from: today(), to: today(), name: "Today" });
  const { data, isLoading, error } = useBooks<any>(["activity-in-books", range.from, range.to], "/dashboard/activity", { from: range.from, to: range.to });
  const presets: Array<[string, string]> = [["Today", today()], ["This month", monthStart()], ["This year", yearStart()]];
  const t = data?.totals ?? {};
  const problems = (data?.failed?.length ?? 0) + (data?.waiting?.length ?? 0);
  return (
    <Section title="Hospital activity → the books"
             actions={<div className="flex gap-1">{presets.map(([nm, from]) => (
               <Button key={nm} size="sm" variant={range.name === nm ? "default" : "outline"} onClick={() => setRange({ from, to: today(), name: nm })}>{nm}</Button>
             ))}</div>}>
      {isLoading && <Loading />}<ErrorNote error={error} />
      {data && (
        <div className="space-y-3">
          <p className={`text-xs ${data.live_since ? "text-muted-foreground" : "font-medium text-amber-700"}`}>
            {data.live_since
              ? <>Live since {fmtDate(data.live_since)}: every bill, payment, dispense, purchase and expense posts as it happens.{!data.auto_post && " Automatic posting is PAUSED (Setup › Settings)."}</>
              : <>Not live: nothing the hospital does reaches the books until Setup › Settings › Go live now.</>}
          </p>
          <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-7">
            {([["Revenue", t.revenue, "/finance/books/statements?tab=pl"], ["Cost of sales", t.cost_of_sales, "/finance/books/statements?tab=pl"],
               ["Expenses", t.expenses, "/finance/books/statements?tab=opex"], ["Cash in / (out)", t.cash, "/finance/books/banking"],
               ["Receivables +/-", t.receivables, "/finance/books/sales?tab=aging"], ["Payables +/-", t.payables, "/finance/books/purchases?tab=aging"],
               ["Stock +/-", t.stock, "/finance/books/stock"]] as Array<[string, unknown, string]>).map(([k, v, to]) => (
              <Link key={k} to={to} className="rounded-lg border p-2 hover:bg-muted/40">
                <div className="text-xs text-muted-foreground">{k}</div>
                <div className={`font-semibold ${n(v) < 0 ? "text-red-600" : ""}`}>{naira(n(v))}</div>
              </Link>
            ))}
          </div>
          <div className="text-xs font-medium">Gross profit {naira(n(t.revenue) - n(t.cost_of_sales))} · after expenses {naira(n(t.revenue) - n(t.cost_of_sales) - n(t.expenses))}</div>
          {data.money.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing posted in these dates.</p>
          ) : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>What happened</TableHead><TableHead className="text-right">Entries</TableHead><TableHead className="text-right">Revenue</TableHead>
                <TableHead className="text-right">Cost of sales</TableHead><TableHead className="text-right">Expenses</TableHead><TableHead className="text-right">Cash</TableHead>
              </TableRow></TableHeader>
              <TableBody>{data.money.map((r: Dict) => (
                <TableRow key={r.source_type ?? "x"}>
                  <TableCell className="text-sm">{label(r.source_type)}</TableCell>
                  <TableCell className="text-right">{r.entries}</TableCell>
                  <TableCell className="text-right">{n(r.revenue) ? <Amount value={r.revenue} /> : ""}</TableCell>
                  <TableCell className="text-right">{n(r.cost_of_sales) ? <Amount value={r.cost_of_sales} /> : ""}</TableCell>
                  <TableCell className="text-right">{n(r.expenses) ? <Amount value={r.expenses} /> : ""}</TableCell>
                  <TableCell className="text-right">{n(r.cash) ? <Amount value={r.cash} /> : ""}</TableCell>
                </TableRow>
              ))}</TableBody>
            </Table>
          )}
          {problems === 0 ? (
            <p className="flex items-center gap-1.5 text-xs text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" />Everything the hospital recorded in these dates is in the books.</p>
          ) : (
            <div className="space-y-1 rounded-lg border border-amber-400 bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
              <div className="flex items-center justify-between gap-2 font-medium">
                <span className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" />{problems} not in the books yet</span>
                <Button asChild size="sm" variant="outline" className="h-7"><Link to="/finance/books/close">Fix in Close &amp; Controls</Link></Button>
              </div>
              {(data.failed ?? []).slice(0, 8).map((f: Dict) => (
                <div key={`${f.source_type}-${f.source_id}`}>{fmtDate(f.doc_date)} · {label(f.source_type)} {f.source_ref ?? f.source_id}: <span className="font-medium">{f.message}</span></div>
              ))}
              {(data.waiting ?? []).length > 0 && <div>{data.waiting.length} not yet attempted (posted automatically within 5 minutes, or press Backfill).</div>}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

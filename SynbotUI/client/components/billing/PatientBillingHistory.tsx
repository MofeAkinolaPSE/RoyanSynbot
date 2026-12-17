import { Mrn } from "@/components/shared/Mrn";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, Loader2, Receipt, CreditCard, FileText, Wallet } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RecordTable, CellStack } from "@/components/patient/RecordTable";
import { PatientWalletCard } from "@/components/billing/PatientWalletCard";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/**
 * Search any patient and read their complete billing history.
 *
 * Two gaps this closes:
 *
 *  1. The billing page had no search at all. Patient scoping only happened via
 *     a ?patient_id= link produced in one place on the patient chart, so you
 *     had to already be inside a chart to see anyone's bills.
 *
 *  2. The bills worklist deliberately excludes migrated rows
 *     (billing_hospital.py filters external_source IS NULL) so a decade of Hope
 *     history cannot masquerade as actionable work. That is the right rule for
 *     a worklist and the wrong one for "show me this patient's account", so
 *     this reads the archive endpoint instead.
 *
 * It also renders receipts and card transactions, which the patient chart has
 * been fetching over the wire and discarding — 50,820 and 29,357 rows with no
 * reader anywhere in the app.
 */

const naira = (v: any) =>
  v == null || v === "" ? "—" : `₦${Number(v).toLocaleString("en-NG")}`;

const fmtDate = (ts?: string | null) =>
  ts ? new Date(ts).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" }) : "—";

// The Hope payment categories that come across as numeric codes, so a line reads
// as a service rather than "23". Text categories (Finalbill, Pay Later, capitation…)
// already read plainly and pass through unchanged.
const CATEGORY_LABELS: Record<string, string> = {
  "3": "Consultation", "20": "Pharmacy", "23": "Laboratory", "26": "Radiology / Imaging",
  "30": "Procedure", "40": "Ward / Admission", "43": "Nursing", "63": "Theatre / Surgery", "70": "Consumables",
};
const categoryLabel = (c: any) => {
  if (c == null || c === "") return "—";
  const key = String(c).trim();
  return CATEGORY_LABELS[key] ?? key.replace(/\b\w/g, (m) => m.toUpperCase());
};

// Fields worth surfacing in the per-line breakdown dialog, in reading order, with how to show each.
const FIELD_LABELS: Record<string, string> = {
  bill_number: "Bill number", payment_category: "Category", mode_of_payment: "Payment mode",
  amount: "Amount", total_amount: "Total", amount_paid: "Paid", amount_pending: "Outstanding",
  discount_amount: "Discount", discount: "Discount", remark: "Remark", narration: "Narration",
  bill_date: "Bill date", transaction_date: "Date", discharge_date: "Discharge date",
  receipt_number: "Receipt number", receipt_date: "Receipt date", payment_mode: "Payment mode",
  claim_status: "Claim status", instrument_type: "Instrument", mode_type: "Mode",
  bank_account_no: "Bank account", cheque_no: "Cheque no.", transacted_at: "Date",
};
const MONEY_FIELDS = new Set(["amount", "total_amount", "amount_paid", "amount_pending", "discount_amount", "discount"]);
const DATE_FIELDS = new Set(["bill_date", "transaction_date", "discharge_date", "receipt_date", "transacted_at", "created_at"]);

function fieldValue(key: string, v: any) {
  if (v == null || v === "") return "—";
  if (MONEY_FIELDS.has(key)) return naira(v);
  if (DATE_FIELDS.has(key)) return fmtDate(v);
  if (key === "payment_category") return categoryLabel(v);
  return String(v);
}

export function PatientBillingHistory({
  initialPatientId,
}: {
  initialPatientId?: number;
}) {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [patient, setPatient] = useState<any | null>(
    initialPatientId ? { id: initialPatientId } : null,
  );
  const [section, setSection] = useState<"transactions" | "summaries" | "receipts" | "cards">("transactions");
  const [detail, setDetail] = useState<{ title: string; row: any } | null>(null);

  const { data: searchData, isFetching: searching } = useQuery({
    queryKey: ["billing-patient-search", debounced],
    queryFn: () => api.hospital.patients.search(debounced),
    enabled: !patient && debounced.trim().length >= 2,
  });
  const results: any[] = Array.isArray(searchData) ? searchData : (searchData?.patients ?? []);

  const { data, isLoading } = useQuery({
    queryKey: ["billing-history", patient?.id],
    queryFn: () => api.hospital.clinical.listBillingHistory(patient.id),
    enabled: !!patient?.id,
  });

  const transactions: any[] = data?.transactions ?? [];
  const summaries: any[] = data?.summaries ?? [];
  const receipts: any[] = data?.receipts ?? [];
  const cards: any[] = data?.card_transactions ?? [];

  // Outstanding is the sum of what the record still shows as pending. It is a
  // prompt to check the account, not a figure to hand the patient.
  const outstanding = summaries.reduce((n, s) => n + Number(s.amount_pending ?? 0), 0);
  const billed = summaries.reduce((n, s) => n + Number(s.total_amount ?? s.net_amount ?? 0), 0);

  if (!patient) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setDebounced(e.target.value);
              }}
              placeholder="Search a patient by name, MRN or phone…"
              className="pl-8"
            />
          </div>

          {searching && (
            <div className="flex justify-center py-6">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          )}

          {!searching && debounced.trim().length >= 2 && results.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No patient matches that search.
            </p>
          )}

          {results.length > 0 && (
            <ul className="divide-y rounded-md border">
              {results.slice(0, 20).map((p: any) => (
                <li key={p.id}>
                  <button
                    onClick={() => setPatient(p)}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/50"
                  >
                    <span className="text-sm font-medium">
                      {p.first_name} {p.middle_name} {p.last_name}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground"><Mrn v={p.mrn} /></span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {debounced.trim().length < 2 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Search a patient to see their full account, including bills from before go-live.
            </p>
          )}
        </CardContent>
      </Card>
    );
  }

  const SECTIONS = [
    { key: "transactions" as const, label: "Transactions", icon: Receipt, count: transactions.length },
    { key: "summaries" as const, label: "Bill summaries", icon: FileText, count: summaries.length },
    { key: "receipts" as const, label: "Receipts", icon: Wallet, count: receipts.length },
    { key: "cards" as const, label: "Card / instruments", icon: CreditCard, count: cards.length },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <p className="text-sm font-semibold">
            {patient.first_name ? [patient.first_name, patient.middle_name, patient.last_name].filter(Boolean).join(" ") : `Patient ${patient.id}`}
          </p>
          {patient.mrn && <p className="font-mono text-xs text-muted-foreground"><Mrn v={patient.mrn} /></p>}
        </div>
        <Button variant="outline" size="sm" onClick={() => { setPatient(null); setQuery(""); setDebounced(""); }}>
          Change patient
        </Button>
        <div className="ml-auto flex gap-4 text-right">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Total billed</p>
            <p className="text-lg font-bold tabular-nums">{naira(billed)}</p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Outstanding</p>
            <p className={cn("text-lg font-bold tabular-nums", outstanding > 0 && "text-amber-600")}>
              {naira(outstanding)}
            </p>
          </div>
        </div>
      </div>

      {/* The patient's prepaid card — balance, load money and activity, right where the account is read. */}
      {patient.id && <PatientWalletCard patientId={Number(patient.id)} />}

      <div className="flex flex-wrap gap-2">
        {SECTIONS.map((sec) => (
          <button
            key={sec.key}
            onClick={() => setSection(sec.key)}
            className={cn(
              "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
              section === sec.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border hover:bg-muted",
            )}
          >
            <sec.icon className="h-3 w-3" />
            {sec.label}
            <Badge variant="outline" className="ml-0.5 h-5 border-current px-1 text-xs font-normal">
              {sec.count}
            </Badge>
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : section === "transactions" ? (
        <RecordTable
          rows={transactions}
          rowKey={(r: any, i) => r.id ?? i}
          onRowClick={(r: any) => setDetail({ title: `Bill ${r.bill_number ?? ""}`.trim(), row: r })}
          emptyIcon={<Receipt className="h-6 w-6" />}
          emptyLabel="No billing transactions recorded"
          columns={[
            { header: "Bill", cell: (r: any) => <CellStack primary={r.bill_number ?? "—"} secondary={r.remark} mono /> },
            { header: "Service", cell: (r: any) => categoryLabel(r.payment_category) },
            { header: "Amount", width: "w-[130px]", className: "tabular-nums", cell: (r: any) => naira(r.total_amount ?? r.amount) },
            { header: "Mode", width: "w-[120px]", className: "capitalize text-muted-foreground", cell: (r: any) => r.mode_of_payment ?? "—" },
            {
              header: "Outstanding", width: "w-[120px]",
              cell: (r: any) => <span className={cn("tabular-nums", Number(r.amount_pending ?? 0) > 0 && "font-semibold text-amber-600")}>{naira(r.amount_pending)}</span>,
            },
            { header: "Date", width: "w-[130px]", className: "text-muted-foreground", cell: (r: any) => fmtDate(r.transaction_date ?? r.created_at) },
          ]}
        />
      ) : section === "summaries" ? (
        <RecordTable
          rows={summaries}
          rowKey={(r: any, i) => r.id ?? i}
          onRowClick={(r: any) => setDetail({ title: r.bill_number ? `Bill ${r.bill_number}` : "Bill summary", row: r })}
          emptyIcon={<FileText className="h-6 w-6" />}
          emptyLabel="No bill summaries recorded"
          accent={(r: any) => (Number(r.amount_pending ?? 0) > 0 ? "border-l-amber-500" : undefined)}
          columns={[
            { header: "Bill", cell: (r: any) => <CellStack primary={r.bill_number || "Bill summary"} secondary={r.claim_status ? `Claim: ${r.claim_status}` : undefined} mono /> },
            { header: "Total", width: "w-[130px]", className: "tabular-nums", cell: (r: any) => naira(r.total_amount ?? r.net_amount) },
            { header: "Paid", width: "w-[130px]", className: "tabular-nums", cell: (r: any) => naira(r.amount_paid) },
            {
              header: "Outstanding",
              width: "w-[130px]",
              cell: (r: any) => (
                <span className={cn("tabular-nums", Number(r.amount_pending ?? 0) > 0 && "font-semibold text-amber-600")}>
                  {naira(r.amount_pending)}
                </span>
              ),
            },
            { header: "Date", width: "w-[130px]", className: "text-muted-foreground", cell: (r: any) => fmtDate(r.bill_date ?? r.discharge_date ?? r.created_at) },
          ]}
        />
      ) : section === "receipts" ? (
        <RecordTable
          rows={receipts}
          rowKey={(r: any, i) => r.id ?? i}
          onRowClick={(r: any) => setDetail({ title: `Receipt ${r.receipt_number ?? ""}`.trim(), row: r })}
          emptyIcon={<Wallet className="h-6 w-6" />}
          emptyLabel="No receipts recorded"
          columns={[
            { header: "Receipt", cell: (r: any) => <CellStack primary={r.receipt_number ?? "—"} secondary={r.narration} mono /> },
            { header: "Amount", width: "w-[130px]", className: "tabular-nums", cell: (r: any) => naira(r.amount) },
            { header: "Mode", width: "w-[120px]", className: "capitalize text-muted-foreground", cell: (r: any) => r.payment_mode ?? "—" },
            { header: "Received", width: "w-[130px]", className: "text-muted-foreground", cell: (r: any) => fmtDate(r.receipt_date ?? r.created_at) },
          ]}
        />
      ) : (
        <RecordTable
          rows={cards}
          rowKey={(r: any, i) => r.id ?? i}
          onRowClick={(r: any) => setDetail({ title: `${r.instrument_type ?? "Instrument"}`, row: r })}
          emptyIcon={<CreditCard className="h-6 w-6" />}
          emptyLabel="No card transactions recorded"
          columns={[
            { header: "Instrument", cell: (r: any) => <CellStack primary={r.instrument_type ?? "—"} secondary={r.cheque_no ? `Cheque ${r.cheque_no}` : r.bank_account_no} mono /> },
            { header: "Amount", width: "w-[130px]", className: "tabular-nums", cell: (r: any) => naira(r.amount) },
            { header: "Mode", width: "w-[120px]", className: "capitalize text-muted-foreground", cell: (r: any) => r.mode_type ?? "—" },
            { header: "Date", width: "w-[130px]", className: "text-muted-foreground", cell: (r: any) => fmtDate(r.transacted_at ?? r.created_at) },
          ]}
        />
      )}

      {/* Per-line breakdown: every field we hold for the clicked record, so staff can see what a bill was. */}
      <Dialog open={!!detail} onOpenChange={(o) => { if (!o) setDetail(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Receipt className="h-4 w-4" /> {detail?.title || "Record"}
            </DialogTitle>
          </DialogHeader>
          {detail && (
            <div className="divide-y rounded-md border text-sm">
              {Object.entries(detail.row)
                .filter(([k, v]) => k in FIELD_LABELS && v != null && v !== "")
                .map(([k, v]) => (
                  <div key={k} className="flex items-start justify-between gap-4 px-3 py-2">
                    <span className="text-muted-foreground">{FIELD_LABELS[k]}</span>
                    <span className={cn("text-right font-medium", MONEY_FIELDS.has(k) && "tabular-nums")}>{fieldValue(k, v)}</span>
                  </div>
                ))}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            This is the full record on file for this line. Itemised service lines are captured for bills raised in this
            system from go-live onward; pre-go-live bills carry the category and amount shown here.
          </p>
        </DialogContent>
      </Dialog>
    </div>
  );
}

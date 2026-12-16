import { Fragment, useState, type ReactNode } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Loader2, Printer, ArrowLeft } from "lucide-react";
import { api } from "@/lib/api-client";
import { naira, fmtDate } from "@/components/billing/billing-shared";
import { LetterheadSwitch, normaliseBrand, type Brand } from "@/components/reports/LetterheadSwitch";

/**
 * Royan's printed documents, laid out like the forms the hospital already uses (finance meeting, 10 Oct 2026):
 *   /hospital/billing/:billId/invoice            the invoice (bill)
 *   /hospital/billing/:billId/invoice?receipt=ID the receipt for one payment
 *   /hospital/billing/:billId/invoice?claims=1   the HMO claims form for the visit
 * A Scancare bill prints on Scancare's letterhead - it is Scancare's sale, in Scancare's books.
 */

// Each company prints on its OWN letterhead: logo, address and contacts. A Scancare document carries nothing of
// Royan's (same details as Scancare's result reports, components/reports/ResultReport.tsx).
const COMPANIES: Record<string, { name: string; short: string; logo: string; address: string; contacts: string[] }> = {
  ROYAN: {
    name: "ROYAN HOSPITAL", short: "Royan Hospital", logo: "/royan-logo.png",
    address: "72, Aina Street, Ojodu, Lagos",
    contacts: ["+234 700 DIAL ROYAN", "+234 700 342 76926", "+234 813 240 49706", "+234 1 342 2834",
               "info@royanhospital.com", "www.royanhospital.com"],
  },
  SCANCARE: {
    name: "SCANCARE DIAGNOSTIC CENTRE", short: "Scancare", logo: "/scancare-logo.png",
    address: "74, Aina Street, off Ogunnisi Road, Ojodu Berger, Lagos",
    contacts: ["+234 700 722 62273", "+234 700 SCANCARE", "info@scancarenigeria.com", "www.scancarenigeria.com"],
  },
};
const companyOf = (c: string) => COMPANIES[c] ?? COMPANIES.ROYAN;

const CATEGORY_LABEL: Record<string, string> = {
  lab: "Laboratory Charges", pharmacy: "Pharmacy Charges", drug: "Pharmacy Charges", radiology: "Radiology Charges",
  imaging: "Radiology Charges", ward: "Ward Charges", nursing: "Nursing Charges", procedure: "Procedure Charges",
  surgery: "Surgery Charges", theatre: "Theatre Charges",
};
const ITEMISED = new Set(["consultation", "registration", "misc", "other"]);

function ageFromDob(dob?: string): string {
  if (!dob) return "—";
  const age = Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 24 * 3600 * 1000));
  return isNaN(age) ? "—" : `${age}`;
}
const num = (v: any) => Number(v ?? 0);
const plain = (v: any) => num(v).toLocaleString("en-NG", { maximumFractionDigits: 2 });
const method = (m?: string) => ({ pos: "Debit Card", card: "Debit Card", transfer: "Bank Transfer", cash: "Cash" } as Record<string, string>)[String(m ?? "").toLowerCase()]
  ?? String(m ?? "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function Letterhead({ company }: { company: string }) {
  const c = companyOf(company);
  return (
    <div className="flex items-start justify-between gap-6 border-b-2 border-gray-800 pb-3 mb-4">
      <div className="flex items-center gap-3 min-w-0">
        {/* the logo carries the brand; the name is kept for screen readers and as a fallback */}
        <img src={c.logo} alt={c.short} className="h-16 w-auto max-w-[220px] object-contain" />
        <div className="min-w-0">
          <h1 className="sr-only">{c.name}</h1>
          <p className="text-xs text-gray-600">{c.address}</p>
        </div>
      </div>
      <div className="shrink-0 text-right text-xs text-gray-700 leading-snug whitespace-nowrap">
        {c.contacts.map((p) => <p key={p}>{p}</p>)}
      </div>
    </div>
  );
}

export function Toolbar({ label, brand, onBrand }: { label: string; brand?: Brand; onBrand?: (b: Brand) => void }) {
  const navigate = useNavigate();
  return (
    <div className="print:hidden sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b bg-background px-4 py-2.5">
      <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => navigate(-1)}>
        <ArrowLeft className="h-3.5 w-3.5" /> Back
      </Button>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {brand && onBrand && <LetterheadSwitch value={brand} onChange={onBrand} />}
        <Button size="sm" className="gap-1.5" onClick={() => window.print()}>
          <Printer className="h-3.5 w-3.5" /> {label}
        </Button>
      </div>
    </div>
  );
}

export function Message({ text }: { text: string }) {
  const navigate = useNavigate();
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
      <p>{text}</p>
      <Button variant="outline" onClick={() => navigate(-1)}>Go back</Button>
    </div>
  );
}

export const Sheet = ({ children, narrow }: { children: ReactNode; narrow?: boolean }) => (
  <div className={`${narrow ? "max-w-[720px]" : "max-w-[820px]"} mx-auto bg-white text-black my-6 print:my-0 shadow-lg print:shadow-none rounded-md print:rounded-none border print:border-0 p-8 print:p-6`}>
    {children}
  </div>
);

/** Several visits' claims forms one after another, each on its own page (HMO Desk > Claims forms by day). */
export function ClaimsFormsPrint() {
  const [params] = useSearchParams();
  const visits = (params.get("visits") ?? "").split(",").filter(Boolean);
  const { data, isLoading, error } = useQuery({
    queryKey: ["claims-forms-print", visits.join(",")],
    queryFn: async () => {
      const out: any[] = [];
      for (let i = 0; i < visits.length; i += 25) out.push(...(await api.hospital.coverage.hmoClaimsFormsPrint(visits.slice(i, i + 25))).forms);
      return out;
    },
    enabled: visits.length > 0,
  });
  if (!visits.length) return <Message text="No claims form was chosen." />;
  if (isLoading) return <Loading />;
  if (error || !data) return <Message text="Couldn't load the claims forms." />;
  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <Toolbar label={`Print ${data.length} claims form${data.length === 1 ? "" : "s"}`} />
      {data.map((f, i) => (
        <div key={f.encounter_id ?? i} className={i < data.length - 1 ? "break-after-page" : ""}><ClaimsForm f={f} embedded /></div>
      ))}
    </div>
  );
}

export default function HospitalInvoice() {
  const { billId, encounterId } = useParams<{ billId: string; encounterId: string }>();
  const [searchParams] = useSearchParams();
  const receiptPaymentId = searchParams.get("receipt");
  // The HMO desk opens this straight from a visit (no bill): /hospital/encounter/:id/claims-form.
  const claims = searchParams.get("claims") === "1" || !!encounterId;

  const { data, isLoading, error } = useQuery({
    queryKey: ["hospital-invoice", billId],
    queryFn: () => api.hospital.billing.getInvoice(billId!),
    enabled: !!billId && !claims,
  });
  const claimsQ = useQuery({
    queryKey: ["hospital-claims-form", encounterId ? `enc-${encounterId}` : billId],
    queryFn: () => (encounterId
      ? api.hospital.billing.claimsFormByEncounter(encounterId)
      : api.hospital.billing.claimsForm(billId!)),
    enabled: claims && (!!billId || !!encounterId),
  });
  // The patient's signed copy, when the form changed after they signed.
  const [asSigned, setAsSigned] = useState(false);
  const visitId = claimsQ.data?.encounter_id;
  const signedQ = useQuery({
    queryKey: ["hospital-claims-form-signed", visitId],
    queryFn: () => api.hospital.billing.claimsFormByEncounter(visitId, true),
    enabled: asSigned && !!visitId,
  });
  // The letterhead this document prints on. Defaults to the one the document belongs to; the user can override it at
  // print time (null = follow the document). Declared here, before the early returns, so the hook order stays stable.
  const [brandOverride, setBrandOverride] = useState<Brand | null>(null);

  if (claims) {
    if (claimsQ.isLoading) return <Loading />;
    if (claimsQ.error || !claimsQ.data) return <Message text="Couldn't load the claims form." />;
    return <ClaimsForm f={asSigned && signedQ.data ? signedQ.data : claimsQ.data} onShowSigned={setAsSigned} />;
  }
  if (isLoading) return <Loading />;
  if (error || !data) return <Message text="Couldn't load this invoice." />;

  const { bill, items, patient, encounter, inpatient_lines: inpatientLines, amount_in_words: amountInWords } = data;
  const docCompany = data.company ?? bill?.entity ?? "ROYAN";
  const company = brandOverride ?? normaliseBrand(docCompany);
  const patientName = [patient?.first_name, patient?.middle_name, patient?.last_name].filter(Boolean).join(" ") || "—";
  const admitted = !!encounter?.admitted;
  const receipts: any[] = data.receipts ?? data.payments ?? [];

  if (receiptPaymentId) {
    const r = receipts.find((p: any) => String(p.id) === String(receiptPaymentId));
    // Asked for a receipt that does not exist on this bill: say so rather than quietly showing the invoice.
    if (!r) return <Message text="No payment on this bill matches that receipt." />;
    return <Receipt bill={bill} items={items ?? []} receipts={receipts} r={r} company={company} patientName={patientName} />;
  }

  // Royan's invoice: registration and consultation line by line, everything else one line per department.
  const grouped: { label: string; code?: string; rate: number | null; qty: number | null; amount: number }[] = [];
  const byCat = new Map<string, number>();
  for (const it of items ?? []) {
    const cat = String(it.category ?? "").toLowerCase();
    const amount = num(it.gross_amount ?? num(it.quantity) * num(it.unit_price));
    if (ITEMISED.has(cat) || !cat || it.source === "registration" || it.source === "consultation") grouped.push({ label: it.description, code: it.service_code, rate: num(it.unit_price), qty: num(it.quantity), amount });
    else byCat.set(CATEGORY_LABEL[cat] ?? `${cat[0].toUpperCase()}${cat.slice(1)} Charges`, (byCat.get(CATEGORY_LABEL[cat] ?? `${cat[0].toUpperCase()}${cat.slice(1)} Charges`) ?? 0) + amount);
  }
  byCat.forEach((amount, label) => grouped.push({ label, rate: amount, qty: null, amount }));
  if (admitted) for (const l of inpatientLines ?? []) grouped.push({ label: `${l.service_name}${l.charged_at ? ` (${fmtDate(l.charged_at)})` : ""}`, rate: num(l.unit_price), qty: num(l.quantity), amount: num(l.total) });
  const regId = `${company === "SCANCARE" ? "SC" : "RO"}/${admitted ? "I" : "O"}-${bill.encounter_id ?? bill.id}`;
  const cell = "border border-gray-500 px-2 py-1";

  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <Toolbar label="Print invoice" brand={company} onBrand={setBrandOverride} />
      <Sheet>
        <Letterhead company={company} />
        <div className="border border-gray-500 mb-3">
          <p className="text-center text-sm font-semibold border-b border-gray-500 py-1">Patient Information</p>
          <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 px-3 py-2.5 text-sm">
            <div><span className="text-gray-600">Name :</span> <span className="font-semibold uppercase">{patientName}</span></div>
            <div><span className="text-gray-600">Registration ID :</span> <span className="font-mono">{regId}</span></div>
            <div><span className="text-gray-600">Address :</span> <span className="uppercase">{patient?.address ?? "—"}</span></div>
            <div><span className="text-gray-600">Patient ID :</span> <span className="font-mono">{patient?.mrn ?? "—"}</span></div>
            <div><span className="text-gray-600">Primary Care Provider :</span> <span>{data.doctor ?? encounter?.consulting_doctor ?? "—"}</span></div>
            <div><span className="text-gray-600">Sex / Age :</span> <span className="capitalize">{patient?.gender ?? "—"} / {ageFromDob(patient?.date_of_birth)} Year</span></div>
            <div><span className="text-gray-600">Bill No :</span> <span className="font-mono">{bill.bill_number}</span></div>
            <div><span className="text-gray-600">Date :</span> <span>{fmtDate(bill.billed_at)}</span></div>
          </div>
        </div>

        {/* Fixed column widths: the item column takes the slack; code, rate, qty and amount never wrap. */}
        <table className="w-full table-fixed border-collapse text-sm mb-3">
          <colgroup>
            <col className="w-[7%]" />
            <col />
            <col className="w-[16%]" />
            <col className="w-[15%]" />
            <col className="w-[8%]" />
            <col className="w-[17%]" />
          </colgroup>
          <thead className="bg-gray-100">
            <tr className="whitespace-nowrap">
              <th className={`${cell} text-center`}>S/N</th>
              <th className={`${cell} text-left`}>Item</th>
              <th className={`${cell} text-left`}>Code</th>
              <th className={`${cell} text-right`}>Rate (₦)</th>
              <th className={`${cell} text-center`}>Qty</th>
              <th className={`${cell} text-right`}>Amount (₦)</th>
            </tr>
          </thead>
          <tbody>
            <tr><td className={`${cell} font-semibold italic`} colSpan={6}>{admitted ? "Inpatient Charges" : "Outpatient Charges"}</td></tr>
            {grouped.length === 0 ? (
              <tr><td colSpan={6} className={`${cell} text-center text-gray-500`}>No charges recorded</td></tr>
            ) : grouped.map((g, i) => (
              <tr key={i} className="align-top">
                <td className={`${cell} text-center`}>{i + 1}</td>
                <td className={`${cell} uppercase break-words`}>{g.label}</td>
                <td className={`${cell} font-mono text-xs whitespace-nowrap overflow-hidden text-ellipsis`} title={g.code ?? ""}>{g.code ?? ""}</td>
                <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>{g.rate === null ? "" : plain(g.rate)}</td>
                <td className={`${cell} text-center whitespace-nowrap tabular-nums`}>{g.qty === null ? "-" : g.qty}</td>
                <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>{plain(g.amount)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className={cell} colSpan={5}><span className="float-right">Total</span></td>
              <td className={`${cell} text-right`}>{naira(bill.total_amount)}</td>
            </tr>
            {num(bill.discount) > 0 && (
              <tr><td className={cell} colSpan={5}><span className="float-right">Discount</span></td><td className={`${cell} text-right`}>-{naira(bill.discount)}</td></tr>
            )}
            {num(bill.hmo_covered) > 0 && (
              <tr><td className={cell} colSpan={5}><span className="float-right">HMO Covered</span></td><td className={`${cell} text-right`}>-{naira(bill.hmo_covered)}</td></tr>
            )}
          </tbody>
        </table>

        <div className="flex items-start justify-between gap-6 text-sm mb-10">
          <div>
            <p className="text-gray-600">Amount Chargeable (in words)</p>
            <p className="font-semibold">{amountInWords}</p>
          </div>
          <table className="border-collapse text-sm min-w-[240px]">
            <tbody>
              <tr><td className={cell}>Amount Chargeable</td><td className={`${cell} text-right font-semibold`}>{naira(bill.patient_due)}</td></tr>
              <tr><td className={cell}>Amount Paid</td><td className={`${cell} text-right`}>{naira(bill.amount_paid)}</td></tr>
              <tr><td className={cell}>Balance</td><td className={`${cell} text-right font-semibold`}>{naira(bill.outstanding)}</td></tr>
            </tbody>
          </table>
        </div>

        <div className="space-y-6 text-sm">
          <div className="border border-gray-500 px-4 pt-2 pb-2 text-center">
            <p className="font-bold">For {companyOf(company).name}</p>
            {/* until staff signatures are on file, each signatory's name and role stand in for the signature */}
            <div className="mt-3 grid grid-cols-4 gap-6 text-xs">
              {([["bill_manager", "Bill Manager"], ["cashier", "Cashier"], ["med_supdt", "Med. Supdt."], ["authorised", "Authorised Signatory"]] as const).map(([k, label]) => (
                <Signatory key={k} label={label} person={data.signatories?.[k]} />
              ))}
            </div>
          </div>
        </div>
        {bill.status === "void" && <p className="mt-6 text-center text-lg font-bold text-red-600">VOID — {bill.void_reason}</p>}
      </Sheet>
    </div>
  );
}

/** A signatory: their signature (when on file), name (unless they chose to leave it off, My signature), role and
 *  staff number, above the line. */
function Signatory({ label, person, hideName }: {
  label: string; person?: { name?: string; title?: string; staff_number?: string; signature?: string | null; show_name?: boolean } | null; hideName?: boolean;
}) {
  const noName = hideName ?? person?.show_name === false;
  return (
    <div className="flex min-w-0 flex-col items-center text-center">
      <div className="flex min-h-[34px] w-full flex-col justify-end border-b border-gray-600 pb-0.5">
        {person?.signature && <img src={person.signature} alt={`${label} signature`} className="mx-auto mb-0.5 h-10 max-w-full object-contain" />}
        {person?.name && !noName && <span className="font-semibold normal-case leading-tight break-words" title={person.name}>{person.name}</span>}
        {(person?.title || person?.staff_number) && (
          <span className="text-[11px] font-normal leading-tight text-gray-700 break-words">{[person.title, person.staff_number].filter(Boolean).join(" · ")}</span>
        )}
      </div>
      <span className="mt-0.5 font-normal">{label}</span>
    </div>
  );
}

export function Loading() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
    </div>
  );
}

/** Royan's receipt: what was billed, this payment, what was paid before it, and what is left.
 *  Walkthrough (8 Dec 2026): neater layout, an 80 mm slip for the receipt printer, no patient signature line,
 *  and the person issuing it can leave their name off (title and signature line stay). */
export function Receipt({ bill, items, receipts, r, company, patientName }: {
  bill: any; items: any[]; receipts: any[]; r: any; company: string; patientName: string;
}) {
  const [brand, setBrand] = useState<Brand>(normaliseBrand(company));
  const [paper, setPaper] = useState<"a4" | "slip">(() => (localStorage.getItem("receipt-paper") === "slip" ? "slip" : "a4"));
  // the cashier's own choice (My signature) decides; the tick can change it for this print only
  const [showName, setShowName] = useState(() => r.received_by_person?.show_name !== false);
  const standing = receipts.filter((p: any) => (p.status ?? "posted") !== "void");
  const at = new Date(r.received_at).getTime();
  const previous = standing.filter((p: any) => p.id !== r.id && (new Date(p.received_at).getTime() < at || (new Date(p.received_at).getTime() === at && p.id < r.id)))
    .reduce((n: number, p: any) => n + num(p.amount), 0);
  const totalBill = num(bill.patient_due ?? bill.patient_balance);
  const totalPaid = previous + num(r.amount);
  const balance = Math.max(totalBill - totalPaid, 0);
  const voided = (r.status ?? "posted") === "void";
  const slip = paper === "slip";
  const c = companyOf(brand);
  const when = new Date(r.received_at).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const row = (label: string, value: ReactNode, strong = false) => (
    <div className={`flex justify-between gap-3 ${strong ? "font-bold" : ""}`}><span className="text-gray-600">{label}</span><span>{value}</span></div>
  );
  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      {slip && <style>{`@page { size: 80mm auto; margin: 3mm; }`}</style>}
      <div className="print:hidden flex flex-wrap items-center justify-end gap-3 border-b bg-background px-4 py-2 text-sm">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={showName} onChange={(e) => setShowName(e.target.checked)} />
          Show the cashier's name
        </label>
        <div className="flex overflow-hidden rounded-md border">
          {(["a4", "slip"] as const).map((k) => (
            <button key={k} type="button" onClick={() => { setPaper(k); localStorage.setItem("receipt-paper", k); }}
                    className={`px-2.5 py-1 text-xs ${paper === k ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
              {k === "a4" ? "A4 / A5" : "80 mm slip"}
            </button>
          ))}
        </div>
      </div>
      <Toolbar label="Print receipt" brand={brand} onBrand={setBrand} />
      <div className={`${slip ? "max-w-[302px] p-3 text-[11px]" : "max-w-[720px] p-8 text-sm"} mx-auto my-6 rounded-md border bg-white text-black shadow-lg print:my-0 print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none`}>
        {slip ? (
          <div className="mb-2 border-b border-dashed border-gray-500 pb-2 text-center">
            <img src={c.logo} alt={c.short} className="mx-auto h-10 w-auto object-contain" />
            <p className="mt-1 leading-tight">{c.address}</p>
            <p className="leading-tight">{c.contacts[0]}</p>
          </div>
        ) : <Letterhead company={brand} />}

        <div className={`flex items-center justify-between ${slip ? "mb-2" : "mb-4"}`}>
          <h2 className={`${slip ? "text-sm" : "text-xl"} font-bold tracking-[0.25em]`}>RECEIPT</h2>
          <span className="font-mono font-semibold">{r.receipt_number ?? `#${r.id}`}</span>
        </div>

        <div className={`grid ${slip ? "grid-cols-1 gap-0.5" : "grid-cols-2 gap-x-8 gap-y-1"} mb-3`}>
          {row("Date", when)}
          {row("Bill no.", bill.bill_number)}
          {row("Patient", <span className="uppercase">{patientName}</span>)}
          {bill.patient_mrn && row("MRN", bill.patient_mrn)}
        </div>

        <table className="w-full border-collapse">
          <thead>
            <tr className="border-y border-gray-700 text-left">
              <th className="py-1 font-semibold">Item</th>
              {!slip && <th className="py-1 text-right font-semibold">Unit price</th>}
              <th className="py-1 text-right font-semibold">Qty</th>
              <th className="py-1 text-right font-semibold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it: any) => (
              <tr key={it.id} className="border-b border-gray-200 align-top">
                <td className="py-1 pr-2">{it.description}</td>
                {!slip && <td className="py-1 text-right">{plain(it.unit_price)}</td>}
                <td className="py-1 text-right">{plain(it.quantity)}</td>
                <td className="py-1 text-right">{plain(it.gross_amount ?? num(it.quantity) * num(it.unit_price))}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className={`ml-auto mt-2 space-y-0.5 ${slip ? "w-full" : "w-64"}`}>
          {num(bill.discount) > 0 && row("Discount", `- ${plain(bill.discount)}`)}
          {num(bill.hmo_covered) > 0 && row("HMO covered", `- ${plain(bill.hmo_covered)}`)}
          {row("Total bill", naira(totalBill), true)}
          {previous > 0 && row("Paid before", naira(previous))}
          <div className="my-1 border-t border-gray-700" />
          {row(`Paid now (${method(r.payment_method)})`, naira(r.amount), true)}
          {r.reference && row("Reference", r.reference)}
          {row("Balance", naira(balance), true)}
        </div>

        {r.amount_in_words && (
          <p className="mt-3 rounded border border-gray-400 px-2 py-1 text-center">
            Received with thanks from <span className="font-semibold uppercase">{patientName}</span> the sum of <span className="font-semibold">{r.amount_in_words}</span>.
          </p>
        )}

        <div className={`mt-8 grid ${slip || !r.patient_signature ? "grid-cols-1" : "grid-cols-2 gap-10"} ${!slip && !r.patient_signature ? "ml-auto w-56" : ""} gap-4 text-xs`}>
          <Signatory label="Cashier" person={r.received_by_person} hideName={!showName} />
          {/* the patient's signature, when taken (signing tablet or the cashier's screen, after paying); no empty line otherwise */}
          {r.patient_signature && <Signatory label="Patient" person={{ signature: r.patient_signature, name: patientName }} />}
        </div>
        {voided && <p className="mt-6 text-center text-lg font-bold text-red-600">VOID — {r.void_reason}</p>}
        <p className="mt-4 text-center text-[10px] text-gray-500">Thank you. Please keep this receipt.</p>
      </div>
    </div>
  );
}

/** Royan's HMO claims form, filled from the visit; the patient's signature is the one taken on the pharmacy tablet. */
export function ClaimsForm({ f, embedded = false, onSign, onShowSigned }: {
  f: any; embedded?: boolean;
  onSign?: () => void;                          // the signing tablet: the patient's line can be tapped
  onShowSigned?: (signed: boolean) => void;     // the full page: switch to the copy the patient signed
}) {
  const [brand, setBrand] = useState<Brand>(normaliseBrand(f.company));
  const company = (COMPANIES[brand] ?? COMPANIES.ROYAN).name;
  const sum = (rows: any[]) => rows.reduce((n, r) => n + num(r.cost), 0);
  const names = (rows: any[]) => rows.map((r) => r.description).join(", ");
  const medications: any[] = f.medications ?? [];
  const blanks = Math.max(0, 12 - medications.length);
  const line = "border-b border-dotted border-gray-500 flex-1 px-1 max-sm:min-w-[6rem]";   // on a phone the answer goes under its label
  const field = (label: string, value: any) => (
    <div className="flex min-w-0 flex-1 items-end gap-1 max-sm:basis-full max-sm:flex-wrap"><span className="whitespace-nowrap">{label}:</span><span className={line}>{value ?? ""}</span></div>
  );
  const costed = (label: string, rows: any[], extra?: string) => (
    <div className="flex items-end gap-2">
      <div className="flex flex-1 items-end gap-1 max-sm:flex-wrap"><span className="whitespace-nowrap">{label}:</span><span className={`${line} max-sm:basis-full`}>{[names(rows), extra].filter(Boolean).join(" · ")}</span></div>
      <span className="w-24 border border-gray-600 px-1 text-right">{rows.length ? plain(sum(rows)) : ""}</span>
    </div>
  );
  const cell = "border border-gray-600 px-2 py-1";
  return (
    <div className={embedded ? "" : "min-h-screen bg-slate-100 print:bg-white"}>
      {!embedded && <Toolbar label="Print claims form" brand={brand} onBrand={setBrand} />}
      {!embedded && (f.signed_copy?.changed || f.signed_copy?.shown) && (
        <div className="mx-auto mt-4 flex max-w-[720px] flex-wrap items-center justify-between gap-2 rounded-md border border-amber-400 bg-amber-50 px-4 py-2 text-sm text-amber-900 print:hidden">
          {f.signed_copy.shown
            ? <span>This is the form as the patient signed it on {fmtDate(f.signed_copy.signed_at)}.</span>
            : <span>This form changed after the patient signed it on {fmtDate(f.signed_copy.signed_at)} (they signed for {naira(f.signed_copy.total)}; it is now {naira(f.total)}).</span>}
          {onShowSigned && <Button size="sm" variant="outline" onClick={() => onShowSigned(!f.signed_copy.shown)}>{f.signed_copy.shown ? "Show the form as it is now" : "Show what the patient signed"}</Button>}
        </div>
      )}
      <Sheet narrow>
        <h1 className="text-center text-xl font-semibold tracking-wide">{company} CLAIMS FORM</h1>
        <p className="mb-4 text-center text-xs uppercase text-gray-600">{companyOf(brand).address}</p>
        <div className="space-y-1.5 text-sm">
          {field("Name of HMO", f.hmo_name)}
          {field("Patient's Name", f.patient_name)}
          {field("Health Card No.", [f.health_card_no, f.authorisation_code ? `Auth: ${f.authorisation_code}` : null].filter(Boolean).join(" · "))}
          <div className="flex gap-3 max-sm:flex-wrap max-sm:gap-y-1.5">{field("Primary Diagnosis", f.primary_diagnosis)}<div className="w-24 max-sm:w-auto max-sm:flex-1">{field("Age", f.age)}</div><div className="w-24 max-sm:w-auto max-sm:flex-1">{field("Sex", f.sex)}</div></div>
          <div className="flex gap-3 max-sm:flex-wrap max-sm:gap-y-1.5">{field("Differential Diagnosis", f.differential_diagnosis)}<div className="w-64 shrink-0 max-sm:w-full">{field("Date of Attendance", f.date_of_attendance ? new Date(f.date_of_attendance).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", year: "numeric" }) : "")}</div></div>
          <div className="flex justify-end"><span className="w-24 border border-gray-600 px-1 text-center text-xs font-semibold">COSTS</span></div>
          {costed("Surgical Procedure", f.procedures ?? [])}
          {costed("Investigations", f.investigations ?? [])}
          {costed("Admission", f.admission ?? [])}
          {costed("Consultation", f.consultation ?? [])}
          {(f.other ?? []).length > 0 && costed("Other", f.other)}
        </div>
        <table className="mt-2 w-full border-collapse text-sm">
          <thead>
            <tr><th className={`${cell} w-12 text-left`}>S/N</th><th className={`${cell} text-left`}>Medication</th><th className={`${cell} text-left w-32`}>Dosage</th><th className={`${cell} text-left w-28`}>Duration</th><th className={`${cell} text-right w-24`}>Costs</th></tr>
          </thead>
          <tbody>
            {medications.map((m, i) => (
              <tr key={i}><td className={cell}>{i + 1}</td><td className={cell}>{m.name}{m.quantity ? ` × ${m.quantity}` : ""}</td><td className={cell}>{m.dosage}</td><td className={cell}>{m.duration}</td><td className={`${cell} text-right`}>{m.cost ? plain(m.cost) : ""}</td></tr>
            ))}
            {Array.from({ length: blanks }).map((_, i) => (
              <tr key={`b${i}`}><td className={`${cell} h-6`} /><td className={cell} /><td className={cell} /><td className={cell} /><td className={cell} /></tr>
            ))}
            <tr><td colSpan={4} className="px-2 py-1 text-right font-semibold">Total</td><td className={`${cell} text-right font-semibold`}>{plain(f.total)}</td></tr>
          </tbody>
        </table>
        {(f.approval_codes ?? []).length > 0 && (
          <p className="mt-2 text-xs">HMO approval code(s) for services added after review: <span className="font-semibold">{f.approval_codes.join(", ")}</span></p>
        )}
        {(f.not_covered ?? []).length > 0 && (
          <p className="mt-2 text-xs text-gray-600">
            Not covered by the HMO (paid by the patient, not claimed): {f.not_covered.map((n: any) => `${n.description} (${plain(n.cost)})`).join("; ")}
          </p>
        )}
        {(f.clinical_summary_parts ?? []).length > 0 ? (
          <div className="mt-4 text-sm">
            <p className="font-semibold">Clinical Summary</p>
            <dl className="mt-1 grid grid-cols-[110px_1fr] gap-x-3 gap-y-0.5">
              {f.clinical_summary_parts.map((p: any) => (
                <Fragment key={p.label}><dt className="text-gray-600">{p.label}</dt><dd>{p.text}</dd></Fragment>
              ))}
            </dl>
          </div>
        ) : <div className="mt-4 text-sm">{field("Clinical Summary", f.clinical_summary)}</div>}
        <div className="mt-12 grid grid-cols-3 gap-5 text-sm">
          <div className="text-center">
            <div className="flex h-12 items-end justify-center border-b border-dotted border-gray-600">
              {f.officer_signature_url && <img src={f.officer_signature_url} alt="HMO officer's signature" className="max-h-12 object-contain" />}
            </div>
            <p className="italic">Authorized HMO Officer's Signature</p>
            {f.verified_by && (
              <p className="text-xs"><span className="font-semibold">{f.officer_name ?? f.verified_by}</span>{f.officer_title ? `, ${f.officer_title}` : ""} · {fmtDate(f.verified_at)}</p>
            )}
          </div>
          <div className="text-center">
            <div className="flex h-12 items-end justify-center border-b border-dotted border-gray-600">
              {f.pharmacist_signature_url && <img src={f.pharmacist_signature_url} alt="Pharmacist's signature" className="max-h-12 object-contain" />}
            </div>
            <p className="italic">Pharmacist's Signature</p>
            {f.pharmacist_signed_at && (
              <p className="text-xs"><span className="font-semibold">{f.pharmacist_name}</span> · {fmtDate(f.pharmacist_signed_at)}</p>
            )}
          </div>
          <div className="text-center">
            {onSign ? (
              <button type="button" onClick={onSign} className="flex h-12 w-full items-center justify-center rounded-md border-2 border-dashed border-primary bg-primary/10 font-semibold text-primary">
                Tap here to sign
              </button>
            ) : (
              <div className="flex h-12 items-end justify-center border-b border-dotted border-gray-600">
                {f.patient_signature_url && <img src={f.patient_signature_url} alt="Patient's signature" className="max-h-12 object-contain" />}
              </div>
            )}
            <p className="italic">Patient's Signature</p>
            {f.patient_signature_url && f.signed_at && <p className="text-xs">{fmtDate(f.signed_at)}</p>}
          </div>
        </div>
        {f.dispensed_by && <p className="mt-3 text-xs">Drugs dispensed by: <span className="font-semibold">{f.dispensed_by}</span> (Pharmacy)</p>}
        <p className="mt-6 text-xs text-gray-500">Bill {f.bill_number} · Hospital No. {f.mrn ?? "—"}</p>
      </Sheet>
    </div>
  );
}

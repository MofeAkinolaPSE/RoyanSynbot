import { Fragment, useState, type ReactNode } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Printer, ArrowLeft } from "lucide-react";
import { WaitingPage } from "@/components/WaitingPage";
import { api } from "@/lib/api-client";
import { books } from "@/lib/books-api";
import { naira, fmtDate } from "@/components/billing/billing-shared";
import { useIdentity, brand as brandText } from "@/lib/identity";
import { LetterheadSwitch, normaliseBrand, type Brand } from "@/components/reports/LetterheadSwitch";

/**
 * Royan's printed documents, laid out like the forms the hospital already uses (finance meeting, 10 Oct 2026):
 *   /hospital/billing/:billId/invoice            the invoice: every bill of that visit, each service once
 *   /hospital/billing/:billId/invoice?receipt=ID the receipt for one payment
 *   /hospital/billing/:billId/invoice?claims=1   the HMO claims form for the visit
 * A Scancare bill prints on Scancare's letterhead - it is Scancare's sale, in Scancare's books.
 */

// Each company prints on its OWN letterhead: logo, address and contacts, from Settings › Hospital identity (lib/identity).
// A company that prints on another's paper (Urology on Royan's) gets that letterhead; a Scancare document carries
// nothing of Royan's.
function useCompanyOf() {
  const { letterheadOf } = useIdentity();
  return (code?: string | null) => {
    const c = letterheadOf(code);
    return { name: c.letterhead_name, short: c.short_name, logo: c.logo ?? "", address: c.address, contacts: c.contacts };
  };
}

const CATEGORY_LABEL: Record<string, string> = {
  lab: "Laboratory Charges", pharmacy: "Pharmacy Charges", drug: "Pharmacy Charges", radiology: "Radiology Charges",
  imaging: "Radiology Charges", ward: "Ward Charges", nursing: "Nursing Charges", procedure: "Procedure Charges",
  surgery: "Surgery Charges", theatre: "Theatre Charges",
};
// the order of the headings on an invoice
const HEAD_ORDER = ["Registration and Doctors' Fees", "Bed and Room", "Nursing Care", "Nursing Charges", "Meals", "Oxygen and Equipment", "Ward Charges",
  "Laboratory Charges", "Radiology Charges", "Pharmacy Charges", "Consumables", "Procedure Charges", "Surgery Charges", "Theatre Charges"];
const OTHER = new Set(["registration", "misc", "other"]);

function ageFromDob(dob?: string): string {
  if (!dob) return "—";
  const age = Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 24 * 3600 * 1000));
  return isNaN(age) ? "—" : `${age}`;
}
const num = (v: any) => Number(v ?? 0);
const plain = (v: any) => num(v).toLocaleString("en-NG", { maximumFractionDigits: 2 });
const method = (m?: string) => ({ pos: "Debit Card", card: "Debit Card", transfer: "Bank Transfer", cheque: "Cheque", cash: "Cash" } as Record<string, string>)[String(m ?? "").toLowerCase()]
  ?? String(m ?? "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function Letterhead({ company, compact }: { company: string; compact?: boolean }) {
  const companyOf = useCompanyOf();
  const c = companyOf(company);
  return (
    <div className={`flex items-center justify-between gap-4 border-b-2 border-gray-800 ${compact ? "mb-2 pb-1.5" : "mb-4 pb-3"}`}>
      <div className="flex items-center gap-3 min-w-0">
        {c.logo && <img src={c.logo} alt={c.short} className={`${compact ? "h-11 max-w-[130px]" : "h-16 max-w-[200px]"} w-auto shrink-0 object-contain`} />}
        <div className="min-w-0">
          <h1 className={`${compact ? "text-base" : "text-xl"} font-bold uppercase leading-tight`}>{c.name}</h1>
          <p className="text-xs text-gray-600">{c.address}</p>
        </div>
      </div>
      <div className="shrink-0 text-right text-xs text-gray-700 leading-snug whitespace-nowrap">
        {c.contacts.map((p) => <p key={p}>{p}</p>)}
      </div>
    </div>
  );
}

export function Toolbar({ label, brand, onBrand, children }: { label: string; brand?: Brand; onBrand?: (b: Brand) => void; children?: ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className="print:hidden sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b bg-background px-4 py-2.5">
      <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => navigate(-1)}>
        <ArrowLeft className="h-3.5 w-3.5" /> Back
      </Button>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {children}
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
      <div className="flex gap-2">
        <Button onClick={() => window.location.reload()}>Try again</Button>
        <Button variant="outline" onClick={() => navigate(-1)}>Go back</Button>
      </div>
    </div>
  );
}

export const Sheet = ({ children, narrow, tight }: { children: ReactNode; narrow?: boolean; tight?: boolean }) => (
  <div className={`${narrow ? "max-w-[720px]" : "max-w-[820px]"} mx-auto bg-white text-black my-6 print:my-0 shadow-lg print:shadow-none rounded-md print:rounded-none border print:border-0 ${tight ? "p-6 print:p-1" : "p-8 print:p-6"}`}>
    {children}
  </div>
);

/** One HMO's month-end claims list on the company's letterhead, to send with the claims forms (HMO Desk & Coverage >
 *  Month-end claims, client meeting 22 Dec 2026). */
export function HmoMonthPrint() {
  const [params] = useSearchParams();
  const hmo = Number(params.get("hmo") ?? 0), month = params.get("month") ?? "", entity = params.get("entity") ?? "";      // none: the main company
  const [notSentOnly, setNotSentOnly] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ["hmo-month-lines", hmo, month, entity],
    queryFn: () => api.hospital.billing.hmoMonthLines(hmo, month, entity),
    enabled: /^\d{4}-\d{2}$/.test(month),
  });
  if (!/^\d{4}-\d{2}$/.test(month)) return <Message text="No month was chosen." />;
  if (isLoading) return <Loading />;
  if (error || !data) return <Message text="Couldn't load the claims list." />;
  const lines: any[] = (data.lines ?? []).filter((l: any) => !notSentOnly || l.state !== "sent");
  const label = new Date(`${month}-01T12:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const total = lines.reduce((n, l) => n + Number(l.hmo_share ?? 0), 0);
  const people = new Set(lines.map((l) => l.patient_id)).size;
  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <style>{`@page { size: A4 landscape; margin: 10mm; }`}</style>
      <Toolbar label="Print the list">
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={notSentOnly} onChange={(e) => setNotSentOnly(e.target.checked)} /> Only the ones not sent yet</label>
      </Toolbar>
      <div className="mx-auto my-6 max-w-[1100px] rounded-md border bg-white p-8 text-black shadow-lg print:my-0 print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <Letterhead company={entity} compact />
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold uppercase">HMO claims for {label}</h2>
            <p className="text-sm">To: <span className="font-semibold">{data.hmo?.name}</span></p>
          </div>
          <p className="text-sm">Date: {new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</p>
        </div>
        <p className="mb-3 text-sm">
          Below {people === 1 ? "is the enrollee" : `are the ${people} enrollees`} attended to on {lines.length} visit{lines.length === 1 ? "" : "s"} in {label},
          with the services given and the amount claimed for each. Total claimed: <span className="font-bold">{naira(total)}</span>.
        </p>
        <table className="w-full border-collapse text-xs leading-snug">
          <thead><tr className="border-y-2 border-gray-800 text-left">
            <th className="px-1 py-1">S/N</th><th className="px-1 py-1">Date</th><th className="px-1 py-1">Enrollee</th><th className="px-1 py-1">Card no.</th>
            <th className="px-1 py-1">Hospital no.</th><th className="px-1 py-1">Diagnosis</th><th className="px-1 py-1">Services</th>
            <th className="px-1 py-1">Bill no.</th><th className="px-1 py-1">Auth. code</th><th className="px-1 py-1 text-right">Amount</th>
          </tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.n} className="break-inside-avoid border-b border-gray-300 align-top">
                <td className="px-1 py-1">{i + 1}</td>
                <td className="whitespace-nowrap px-1 py-1">{new Date(l.at).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", year: "numeric" })}</td>
                <td className="px-1 py-1 font-semibold">{l.patient_name}</td>
                <td className="px-1 py-1">{l.card ?? ""}</td>
                <td className="whitespace-nowrap px-1 py-1">{l.mrn ?? ""}</td>
                <td className="px-1 py-1">{l.diagnosis}</td>
                <td className="px-1 py-1">{(l.services ?? []).join(", ")}</td>
                <td className="px-1 py-1">{String(l.bills ?? "").split(", ").map((b: string) => <div key={b} className="whitespace-nowrap">{b}</div>)}</td>
                <td className="whitespace-nowrap px-1 py-1">{l.auth_codes}</td>
                <td className="whitespace-nowrap px-1 py-1 text-right">{naira(l.hmo_share)}</td>
              </tr>
            ))}
            <tr className="border-y-2 border-gray-800 font-bold">
              <td className="px-1 py-1.5" colSpan={9}>Total claimed</td><td className="whitespace-nowrap px-1 py-1.5 text-right">{naira(total)}</td>
            </tr>
          </tbody>
        </table>
        <div className="mt-10 grid grid-cols-2 gap-10 text-sm">
          <div><div className="border-b border-gray-800 pb-6" /><p className="mt-1">Prepared by (name, signature and date)</p></div>
          <div><div className="border-b border-gray-800 pb-6" /><p className="mt-1">Approved by (name, signature and date)</p></div>
        </div>
      </div>
    </div>
  );
}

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
  const companyOf = useCompanyOf();
  const { letterheadOf } = useIdentity();
  const { billId, encounterId } = useParams<{ billId: string; encounterId: string }>();
  const [searchParams] = useSearchParams();
  const receiptPaymentId = searchParams.get("receipt");
  // The HMO desk opens this straight from a visit (no bill): /hospital/encounter/:id/claims-form.
  const claims = searchParams.get("claims") === "1" || !!encounterId;

  // Every invoice, old or new and wherever it is opened from, is the whole visit in the one layout (client, 19 Dec 2026).
  const wholeVisit = !receiptPaymentId;
  const { data, isLoading, error } = useQuery({
    queryKey: ["hospital-invoice", billId, wholeVisit, !!receiptPaymentId],
    queryFn: () => api.hospital.billing.getInvoice(billId!, wholeVisit, !receiptPaymentId),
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
  // The invoice as the hospital's form; "Full breakdown" (or ?breakdown=1) lists every test and drug too (client, 24 Dec 2026).
  const [full, setFull] = useState(searchParams.get("breakdown") === "1");

  if (claims) {
    if (claimsQ.isLoading) return <Loading />;
    if (claimsQ.error || !claimsQ.data) return <Message text="Couldn't load the claims form." />;
    return <ClaimsForm f={asSigned && signedQ.data ? signedQ.data : claimsQ.data} onShowSigned={setAsSigned} />;
  }
  if (isLoading) return <Loading />;
  if (error || !data) return <Message text="Couldn't load this invoice." />;

  const { bill, items, patient, encounter, amount_in_words: amountInWords } = data;
  const docCompany = data.company ?? bill?.entity ?? "";
  const company = brandOverride ?? normaliseBrand(docCompany);
  const patientName = [patient?.first_name, patient?.middle_name, patient?.last_name].filter(Boolean).join(" ") || "—";
  const admitted = !!encounter?.admitted;
  const receipts: any[] = data.receipts ?? data.payments ?? [];

  if (receiptPaymentId) {
    // "latest": the last receipt that stands, for printing it again from a list (client, 22 Dec 2026)
    const standing = receipts.filter((p: any) => String(p.status ?? "posted").toLowerCase() !== "void");
    const r = receiptPaymentId === "latest"
      ? standing.slice().sort((a: any, b: any) => new Date(b.received_at).getTime() - new Date(a.received_at).getTime() || Number(b.id) - Number(a.id))[0]
      : receipts.find((p: any) => String(p.id) === String(receiptPaymentId));
    // Asked for a receipt that does not exist on this bill: say so rather than quietly showing the invoice.
    if (!r) return <Message text="No payment on this bill matches that receipt." />;
    return <Receipt bill={bill} items={items ?? []} receipts={receipts} r={r} company={company} patientName={patientName} card={data.card} />;
  }

  // The client's invoice (24 Dec 2026), laid out exactly like the hospital's own form: Sr. No. | Item | CGHS Code No. | Rate | Qty. |
  // Amount, under "Conservative Charges (the stay's dates)". Each room with the dates of its nights, each service on its own line,
  // the laboratory and the pharmacy as one sum each, and the drugs brought back as a minus. "Full breakdown" lists every test
  // and every drug as well, with the day it was used, for a patient who wants to see all of it (client, 24 Dec 2026).
  type Line = { label: string; code?: string; more?: string; rate: number; qty: number | "--"; amount: number; pays?: string; head?: boolean };
  const dmy = (v: any) => (v ? new Date(String(v).length === 10 ? `${v}T12:00:00` : v).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Africa/Lagos" }) : "");
  const day = (v: any) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Lagos" }) : "");
  // an HMO patient can pay for one service themselves: each line says whose it is (client, 17 Dec 2026)
  const split = (items ?? []).some((it: any) => num(it.covered_amount) > 0);
  const whose = (it: any) => (!split ? undefined : num(it.patient_amount) <= 0 ? "HMO covers" : num(it.covered_amount) > 0 ? `HMO ${naira(it.covered_amount)}, patient ${naira(it.patient_amount)}` : "Patient pays");
  const amountOf = (it: any) => num(it.gross_amount ?? num(it.quantity) * num(it.unit_price));
  const nameOf = (it: any) => String(it.description ?? "").replace(/ \(\d{1,2} \w{3} \d{2}:\d{2}\)$/, "").replace(/ - \d+(\.\d+)? (night|day)s?$/, "");
  const kindOf = (it: any): "room" | "lab" | "radiology" | "pharmacy" | "service" => {
    const cat = String(it.category ?? "").toLowerCase(), src = String(it.source ?? "");
    if (src === "room_nights") return "room";
    if (cat === "lab" || src === "lab_order") return "lab";
    if (cat === "radiology" || cat === "imaging" || src === "radiology_order") return "radiology";
    if (cat === "pharmacy" || cat === "drug" || src === "prescription" || src === "rx_issue") return "pharmacy";
    return "service";
  };
  const headOf = (it: any) => {
    const cat = String(it.category ?? "").toLowerCase();
    return it.heading ?? (it.source === "room_nights" || cat === "ward" ? "Bed and Room" : it.source === "registration" || cat === "consultation" ? "Registration and Doctors' Fees"
      : CATEGORY_LABEL[cat] ?? (OTHER.has(cat) || !cat ? "Other Charges" : `${cat[0].toUpperCase()}${cat.slice(1)} Charges`));
  };
  const order = (h: string) => { const i = HEAD_ORDER.indexOf(h); return i < 0 ? HEAD_ORDER.length : i; };
  const returns: any[] = data.returns ?? [];
  const returned = returns.reduce((n, r) => n + num(r.amount), 0);
  const all: any[] = items ?? [];

  // The template: one line per room (with its dates) and per service, one sum each for the laboratory, radiology and pharmacy.
  const summary = (): Line[] => {
    const out: Line[] = [];
    const rooms = new Map<string, { label: string; from: string; to: string; rate: number; qty: number; amount: number }>();
    const services = new Map<string, Line & { h: string }>();
    for (const it of all) {
      const k = kindOf(it);
      if (k === "room") {
        const ward = nameOf(it).split(" · ")[0].replace(/ bed \S*$/, "");
        const key = `${it.room_key ?? ward}|${num(it.unit_price)}`;
        const r = rooms.get(key) ?? { label: ward, from: it.night_from ?? "", to: it.night_to ?? "", rate: num(it.unit_price), qty: 0, amount: 0 };
        if (it.night_from && (!r.from || it.night_from < r.from)) r.from = it.night_from;
        if (it.night_to && (!r.to || it.night_to > r.to)) r.to = it.night_to;
        r.qty += num(it.quantity); r.amount += amountOf(it);
        rooms.set(key, r);
      } else if (k === "service") {
        const key = `${nameOf(it).toUpperCase()}|${num(it.unit_price)}`;
        const s = services.get(key) ?? { label: nameOf(it), code: it.service_code, rate: num(it.unit_price), qty: 0, amount: 0, h: headOf(it), pays: whose(it) };
        (s.qty as number) += num(it.quantity); s.amount += amountOf(it);
        services.set(key, s);
      }
    }
    for (const r of rooms.values()) out.push({ label: r.from ? `${r.label} (${dmy(r.from)}-${dmy(r.to || r.from)})` : r.label, rate: r.rate, qty: r.qty, amount: r.amount });
    out.push(...Array.from(services.values()).sort((a, b) => order(a.h) - order(b.h)));
    const sum = (k: string) => all.filter((it) => kindOf(it) === k).reduce((n, it) => n + amountOf(it), 0);
    const lab = sum("lab"), rad = sum("radiology"), pharm = sum("pharmacy");
    if (lab) out.push({ label: "Laboratory Charges", rate: lab, qty: "--", amount: lab });
    if (rad) out.push({ label: "Radiology Charges", rate: rad, qty: "--", amount: rad });
    if (pharm || returned) out.push({ label: "Pharmacy Charges", rate: pharm + returned, qty: "--", amount: pharm + returned });
    if (returned) out.push({ label: "Pharmacy Return Charges", rate: -returned, qty: "--", amount: -returned });
    return out;
  };
  // Full breakdown: every line under its heading, with the day it was used.
  const breakdown = (): Line[] => {
    const heads = new Map<string, any[]>();
    for (const it of all) heads.set(headOf(it), [...(heads.get(headOf(it)) ?? []), it]);
    if (returns.length) heads.set("Pharmacy Charges", [...(heads.get("Pharmacy Charges") ?? []), ...returns.map((r) => ({ ...r, returned: true }))]);
    return Array.from(heads).sort((a, b) => order(a[0]) - order(b[0])).flatMap(([label, mine]) => {
      const rows: Line[] = mine.map((it) => it.returned
        ? { label: `${it.description} - returned`, more: day(it.at), rate: num(it.unit_price), qty: -num(it.quantity), amount: -num(it.amount) }
        : { label: it.source === "room_nights" && it.night_from ? `${nameOf(it)} (${dmy(it.night_from)}-${dmy(it.night_to)})` : nameOf(it), code: it.service_code,
            more: [it.source === "room_nights" ? "" : day(it.used_at), it.unit && num(it.quantity) ? `${num(it.quantity)} ${it.unit}` : "", it.how].filter(Boolean).join(" · "),
            rate: num(it.unit_price), qty: num(it.quantity), amount: amountOf(it), pays: whose(it) });
      return [{ label, head: true, rate: 0, qty: 0, amount: rows.reduce((n, r) => n + r.amount, 0) }, ...rows];
    });
  };
  const lines = full ? breakdown() : summary();
  const card = data.card as { before: number; used: number; now: number } | null;
  // An inpatient: the deposit and what was paid on admission are the amount paid; OPD's money is said apart (client, 19 Dec 2026).
  const stay = data.stay_paid as { opd: number; deposit: number; total: number; balance: number; left: number; payments: any[] } | null;
  const before = data.before_admission as { bills: string[]; items: any[]; total: number; hmo_covered: number; paid: number } | null;
  const owing = stay ? stay.balance : num(bill.outstanding), paid = stay ? stay.total : num(bill.amount_paid);
  const billNumbers = String(bill.bill_number ?? "").split(", ");
  const regId = `${letterheadOf(company).code.slice(0, 2)}/${admitted ? "I" : "O"}-${bill.encounter_id ?? bill.id}`;
  const period = admitted
    ? `Conservative Charges (${dmy(data.stay?.from ?? encounter?.created_at ?? bill.billed_at)}-${dmy(data.stay?.to ?? new Date().toISOString())})`
    : `Outpatient Charges (${dmy(encounter?.created_at ?? bill.billed_at)})`;
  const cell = "border border-gray-500 px-1.5 py-0.5";
  const money = (v: number) => (v < 0 ? `- ${plain(-v)}` : plain(v));
  const sumRow = (label: string, value: string, bold?: boolean) => (
    <tr className={`break-inside-avoid ${bold ? "font-semibold" : ""}`}><td className={cell} colSpan={5}><span className="float-right">{label}</span></td><td className={`${cell} text-right whitespace-nowrap`}>{value}</td></tr>
  );
  let n = 0;
  const rowsOf = (list: Line[]) => list.map((g, i) => g.head ? (
    <tr key={i} className="break-after-avoid bg-gray-50 font-semibold">
      <td className={cell} colSpan={5}>{g.label}</td>
      <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>{money(g.amount)}</td>
    </tr>
  ) : (
    <tr key={i} className="break-inside-avoid align-top">
      <td className={`${cell} text-center`}>{(n += 1)}</td>
      <td className={`${cell} break-words`}><span className="uppercase">{g.label}</span>
        {g.more && <span className="block text-[0.75rem] leading-tight text-gray-600">{g.more}</span>}
        {g.pays && <span className="block text-[0.75rem] leading-tight text-gray-600">{g.pays}</span>}</td>
      <td className={`${cell} break-words`}>{g.code ?? ""}</td>
      <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>{money(g.rate)}</td>
      <td className={`${cell} text-center whitespace-nowrap tabular-nums`}>{g.qty}</td>
      <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>{money(g.amount)}</td>
    </tr>
  ));

  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <Toolbar label={full ? "Print breakdown" : "Print invoice"} brand={company} onBrand={setBrandOverride}>
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />Full breakdown (every test and drug)</label>
      </Toolbar>
      <Sheet tight>
        <Letterhead company={company} compact />
        {full && <p className="mb-2 text-center text-[0.95rem] font-bold uppercase tracking-wide">Bill breakdown</p>}
        <div className="border border-gray-500 mb-3">
          <p className="text-center text-[0.85rem] leading-snug font-semibold border-b border-gray-500 py-0.5">Patient Information</p>
          <div className="grid grid-cols-2 gap-x-6 gap-y-0.5 px-2 py-1.5 text-[0.85rem] leading-snug">
            <div><span className="text-gray-600">Name :</span> <span className="font-semibold uppercase">{patientName}</span></div>
            <div><span className="text-gray-600">Registration ID :</span> <span className="font-mono">{regId}</span></div>
            <div><span className="text-gray-600">Address :</span> <span className="uppercase">{patient?.address || "—"}</span></div>
            <div><span className="text-gray-600">Patient ID :</span> <span className="font-mono">{patient?.mrn ?? "—"}</span></div>
            <div><span className="text-gray-600">Primary Care Provider :</span> <span>{data.doctor ?? encounter?.consulting_doctor ?? "—"}</span></div>
            <div><span className="text-gray-600">Sex / Age :</span> <span className="capitalize">{patient?.gender ?? "—"} / {ageFromDob(patient?.date_of_birth)} Year</span></div>
            <div><span className="text-gray-600">Bill No :</span> <span className="font-mono">{billNumbers[0]}</span></div>
            <div><span className="text-gray-600">Date :</span> <span>{fmtDate(bill.billed_at)}</span></div>
          </div>
        </div>

        {/* Fixed column widths: the item column takes the slack; rate, qty and amount never wrap. */}
        <table className="w-full table-fixed border-collapse text-[0.85rem] leading-snug mb-3">
          <colgroup>
            <col className="w-[7%]" />
            <col />
            <col className="w-[13%]" />
            <col className="w-[14%]" />
            <col className="w-[7%]" />
            <col className="w-[16%]" />
          </colgroup>
          <thead className="bg-gray-100">
            <tr className="whitespace-nowrap">
              <th className={`${cell} text-center`}>Sr. No.</th>
              <th className={`${cell} text-left`}>Item</th>
              <th className={`${cell} text-left`}>CGHS Code No.</th>
              <th className={`${cell} text-right`}>Rate</th>
              <th className={`${cell} text-center`}>Qty.</th>
              <th className={`${cell} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr><td className={`${cell} font-semibold italic`} colSpan={6}>{period}</td></tr>
            {lines.length === 0 ? (
              <tr><td colSpan={6} className={`${cell} text-center text-gray-500`}>No charges recorded</td></tr>
            ) : rowsOf(lines)}
            {sumRow("Total", naira(bill.total_amount), true)}
            {num(bill.discount) > 0 && sumRow("Discount", `-${naira(bill.discount)}`)}
            {num(bill.hmo_covered) > 0 && sumRow("HMO Covered", `-${naira(bill.hmo_covered)}`)}
            {(num(bill.hmo_covered) > 0 || num(bill.discount) > 0) && sumRow("Patient pays", naira(bill.patient_due ?? bill.patient_balance), true)}
          </tbody>
        </table>

        {before && (
          // paid at OPD before the admission: apart, not in the stay's charges or total (client, 31 Dec 2026)
          <table className="mb-3 w-full table-fixed border-collapse text-[0.8rem] leading-snug break-inside-avoid">
            <colgroup><col className="w-[7%]" /><col /><col className="w-[14%]" /><col className="w-[7%]" /><col className="w-[16%]" /></colgroup>
            <tbody>
              <tr className="bg-gray-50"><td className={`${cell} font-semibold italic`} colSpan={5}>Paid at OPD before admission (not in the total above) · {before.bills.join(", ")}</td></tr>
              {before.items.map((it: any, i: number) => (
                <tr key={i} className="align-top">
                  <td className={`${cell} text-center`}>{i + 1}</td>
                  <td className={`${cell} uppercase break-words`}>{it.description}</td>
                  <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>{money(num(it.unit_price))}</td>
                  <td className={`${cell} text-center tabular-nums`}>{num(it.quantity)}</td>
                  <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>{money(num(it.patient_amount) + num(it.covered_amount) || num(it.quantity) * num(it.unit_price))}</td>
                </tr>
              ))}
              <tr className="font-semibold"><td className={cell} colSpan={4}><span className="float-right">{before.hmo_covered > 0 ? `Patient paid (HMO covered ${naira(before.hmo_covered)})` : "Paid at OPD"}</span></td>
                <td className={`${cell} text-right whitespace-nowrap`}>{naira(before.paid || before.total)}</td></tr>
            </tbody>
          </table>
        )}

        <div className="mb-4 flex break-inside-avoid items-start justify-between gap-6 text-[0.85rem] leading-snug">
          <div className="min-w-0 flex-1">
            <p className="text-gray-600">Amount Chargeable (in words)</p>
            <p className="font-semibold">{amountInWords}</p>
            {billNumbers.length > 1 && <p className="mt-2 text-[0.75rem] leading-tight text-gray-600">Covers bills {billNumbers.join(", ")}</p>}
          </div>
          <table className="min-w-[270px] border-collapse text-[0.85rem] leading-snug">
            <tbody>
              {stay && stay.opd > 0 && <tr><td className={cell}>Paid at OPD, before admission</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(stay.opd)}</td></tr>}
              <tr><td className={`${cell} font-semibold`}>Amount Paid</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(paid)}</td></tr>
              <tr className="bg-gray-100 font-bold"><td className={cell}>Balance</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(owing)}</td></tr>
              {stay && stay.left > 0 && <tr><td className={cell}>Deposit left over, on the patient card</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(stay.left)}</td></tr>}
            </tbody>
          </table>
        </div>

        {(stay && paid > 0) || (card && !stay) ? (
          <div className="mb-4 flex break-inside-avoid justify-end text-[0.75rem] leading-tight">
            {stay && paid > 0 && (
              <table className="min-w-[270px] border-collapse">
                <tbody>
                  <tr><td className={`${cell} text-center font-semibold`} colSpan={2}>What was paid on admission</td></tr>
                  {stay.deposit > 0 && <tr><td className={cell}>Deposit (patient card)</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(stay.deposit)}</td></tr>}
                  {stay.payments.map((p, i) => <tr key={i}><td className={cell}>{day(p.at)}, {method(p.method)}</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(p.amount)}</td></tr>)}
                </tbody>
              </table>
            )}
            {card && !stay && (
              <table className="min-w-[270px] border-collapse">
                <tbody>
                  <tr><td className={`${cell} text-center font-semibold`} colSpan={2}>Patient Card</td></tr>
                  <tr><td className={cell}>On the card before this bill</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(card.before)}</td></tr>
                  {card.used > 0 && <tr><td className={cell}>Paid from the card</td><td className={`${cell} text-right whitespace-nowrap`}>-{naira(card.used)}</td></tr>}
                  {card.used > 0 && <tr><td className={cell}>On the card now</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(card.now)}</td></tr>}
                  {owing > 0 && card.now > 0 && <tr className="font-semibold"><td className={cell}>{card.now >= owing ? "Left once the balance is paid from it" : "Still to pay if the card is used"}</td><td className={`${cell} text-right whitespace-nowrap`}>{naira(Math.abs(card.now - owing))}</td></tr>}
                </tbody>
              </table>
            )}
          </div>
        ) : null}

        <div className="mt-8 flex break-inside-avoid items-end justify-between gap-6 text-[0.85rem] leading-snug">
          <p className="pb-1">Signature of Patient : <span className="inline-block w-48 border-b border-gray-500" /></p>
          <div className="min-w-[240px] border border-gray-500 px-4 py-1.5 text-center">
            <p className="font-bold">{companyOf(company).name}</p>
            {/* only the cashier signs (client, 17 Dec 2026) */}
            <div className="mx-auto mt-1.5 w-56 text-[0.75rem] leading-tight">
              <Signatory label="Cashier" person={data.signatories?.cashier} />
            </div>
          </div>
        </div>
        {bill.status === "void" && <p className="mt-6 text-center text-base font-bold text-red-600">VOID — {bill.void_reason}</p>}
      </Sheet>
    </div>
  );
}

/** The receipt for money paid into the patient's card (client, 17 Dec 2026): #/hospital/patient-card/:patientId/receipt/:receiptId */
export function PatientCardReceipt() {
  const companyOf = useCompanyOf();
  const { patientId, receiptId } = useParams<{ patientId: string; receiptId: string }>();
  const { data: r, isLoading, error } = useQuery({
    queryKey: ["patient-card-receipt", patientId, receiptId],
    queryFn: () => books.get<any>(`/patients/${patientId}/wallet/receipts/${receiptId}`),
  });
  const [slip, setSlip] = useState(() => localStorage.getItem("receipt-paper") === "slip");
  if (isLoading) return <Loading />;
  if (error || !r) return <Message text="Couldn't load this receipt." />;
  const c = companyOf(null);      // the patient card is the main company's
  const paidAt = new Date(r.created_at).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const row = (label: string, value: ReactNode, strong = false) => (
    <div className={`flex justify-between gap-3 py-0.5 ${strong ? "text-[1.15em] font-bold" : ""}`}><span className={strong ? "" : "text-gray-600"}>{label}</span><span className="text-right">{value}</span></div>
  );
  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      {slip && <style>{`@page { size: 80mm auto; margin: 3mm; }`}</style>}
      <Toolbar label="Print receipt">
        <div className="flex overflow-hidden rounded-md border text-xs">
          {[["a4", "A4 / A5"], ["slip", "80 mm slip"]].map(([k, l]) => (
            <button key={k} type="button" aria-pressed={slip === (k === "slip")} className={`px-2.5 py-1 ${slip === (k === "slip") ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
              onClick={() => { setSlip(k === "slip"); localStorage.setItem("receipt-paper", k); }}>{l}</button>
          ))}
        </div>
      </Toolbar>
      <div className={`${slip ? "max-w-[302px] p-3 text-[11px]" : "max-w-[720px] p-6 text-sm"} mx-auto my-6 rounded-md border bg-white text-black shadow-lg print:my-0 print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none`}>
        {slip ? (
          <div className="mb-2 border-b border-dashed border-gray-500 pb-2 text-center">
            {c.logo && <img src={c.logo} alt={c.short} className="mx-auto h-10 w-auto object-contain" />}
            <p className="mt-0.5 text-xs font-bold uppercase leading-tight">{c.name}</p>
            <p className="mt-1 leading-tight">{c.address}</p><p className="leading-tight">{c.contacts[0]}</p>
          </div>
        ) : <Letterhead company="" compact />}
        <div className="mb-2 flex items-center justify-between">
          <h2 className={`${slip ? "text-sm" : "text-base"} font-bold tracking-[0.25em]`}>RECEIPT</h2>
          <span className="font-mono font-semibold">{r.receipt_number}</span>
        </div>
        {row("Date", paidAt)}
        {row("Patient", <span className="uppercase">{r.patient_name}</span>)}
        {row("MRN", r.mrn)}
        {r.card_number && row("Card number", r.card_number)}
        {row("For", "Payment into the patient card")}
        {row("Paid by", method(r.method))}
        {r.reference && row("Reference", r.reference)}
        <div className="my-1.5 border-t border-gray-700" />
        {row("Amount paid", naira(num(r.amount)), true)}
        {row("Card balance now", naira(num(r.balance)))}
        <p className="mt-2 rounded border border-gray-400 px-2 py-1 text-center">
          Received with thanks from <span className="font-semibold uppercase">{r.patient_name}</span> the sum of <span className="font-semibold">{r.amount_in_words}</span>.
        </p>
        <div className={`${slip ? "mt-6" : "ml-auto mt-4 w-56"} text-xs`}><Signatory label="Cashier" person={r.received_by_person} /></div>
        {r.status !== "POSTED" && <p className="mt-6 text-center text-lg font-bold text-red-600">VOID{r.void_reason ? `: ${r.void_reason}` : ""}</p>}
        <p className="mt-2 text-center text-[10px] text-gray-500">{brandText("Thank you. Please keep this receipt. The money on the card pays your bills at Royan Hospital.")}</p>
      </div>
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
  return <WaitingPage />;
}

/** Royan's receipt: what was billed, this payment, what was paid before it, and what is left.
 *  Walkthrough (8 Dec 2026): neater layout, an 80 mm slip for the receipt printer, no patient signature line,
 *  and the person issuing it can leave their name off (title and signature line stay). */
export function Receipt({ bill, items, receipts, r, company, patientName, card }: {
  card?: { now: number } | null; bill: any; items: any[]; receipts: any[]; r: any; company: string; patientName: string;
}) {
  const companyOf = useCompanyOf();
  const [brand, setBrand] = useState<Brand>(normaliseBrand(company));
  const [paper, setPaper] = useState<"a4" | "slip">(() => (localStorage.getItem("receipt-paper") === "slip" ? "slip" : "a4"));
  // the cashier's own choice (My signature) decides; the tick can change it for this print only
  const [showName, setShowName] = useState(() => r.received_by_person?.show_name !== false);
  const standing = receipts.filter((p: any) => (p.status ?? "posted") !== "void");
  const at = new Date(r.received_at).getTime();
  // part cash, part POS or transfer: one receipt for the whole payment (Scancare, 21 Dec 2026)
  const together = r.paid_with && (r.status ?? "posted") !== "void" ? standing.filter((p: any) => p.paid_with === r.paid_with) : [r];
  const now = together.reduce((n: number, p: any) => n + num(p.amount), 0);
  const previous = standing.filter((p: any) => !together.some((x: any) => x.id === p.id) && (new Date(p.received_at).getTime() < at || (new Date(p.received_at).getTime() === at && p.id < r.id)))
    .reduce((n: number, p: any) => n + num(p.amount), 0);
  const totalBill = num(bill.patient_due ?? bill.patient_balance);
  const totalPaid = previous + now;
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
      <div className={`${slip ? "max-w-[302px] p-3 text-[11px]" : "max-w-[720px] p-5 text-[12.5px] leading-snug"} mx-auto my-6 rounded-md border bg-white text-black shadow-lg print:my-0 print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none`}>
        {slip ? (
          <div className="mb-2 border-b border-dashed border-gray-500 pb-2 text-center">
            {c.logo && <img src={c.logo} alt={c.short} className="mx-auto h-10 w-auto object-contain" />}
            <p className="mt-0.5 text-xs font-bold uppercase leading-tight">{c.name}</p>
            <p className="mt-1 leading-tight">{c.address}</p>
            <p className="leading-tight">{c.contacts[0]}</p>
          </div>
        ) : <Letterhead company={brand} compact />}

        <div className="mb-1.5 flex items-center justify-between">
          <h2 className={`${slip ? "text-sm" : "text-base"} font-bold tracking-[0.25em]`}>RECEIPT</h2>
          <span className="text-right font-mono font-semibold">{together.map((p: any) => p.receipt_number ?? `#${p.id}`).join(", ")}</span>
        </div>

        <div className={`grid ${slip ? "grid-cols-1 gap-0.5" : "grid-cols-2 gap-x-8 gap-y-0"} mb-1.5`}>
          {row("Date", when)}
          {row("Bill no.", bill.bill_number)}
          {row("Patient", <span className="uppercase">{patientName}</span>)}
          {bill.patient_mrn && row("MRN", bill.patient_mrn)}
        </div>

        <table className="w-full border-collapse">
          <thead>
            <tr className="border-y border-gray-700 text-left">
              <th className="py-0.5 font-semibold">Item</th>
              {!slip && <th className="py-0.5 text-right font-semibold">Unit price</th>}
              <th className="py-0.5 text-right font-semibold">Qty</th>
              <th className="py-0.5 text-right font-semibold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it: any) => (
              <tr key={it.id} className="border-b border-gray-200 align-top">
                <td className="py-px pr-2">{it.description}</td>
                {!slip && <td className="py-px text-right">{plain(it.unit_price)}</td>}
                <td className="py-px text-right">{plain(it.quantity)}</td>
                <td className="py-px text-right">{plain(it.gross_amount ?? num(it.quantity) * num(it.unit_price))}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className={`ml-auto mt-1 ${slip ? "w-full space-y-0.5" : "w-64"}`}>
          {num(bill.discount) > 0 && row("Discount", `- ${plain(bill.discount)}`)}
          {num(bill.hmo_covered) > 0 && row("HMO covered", `- ${plain(bill.hmo_covered)}`)}
          {row("Total bill", naira(totalBill), true)}
          {previous > 0 && row("Paid before", naira(previous))}
          <div className="my-0.5 border-t border-gray-700" />
          {together.map((p: any) => <Fragment key={p.id}>
            {row(together.length > 1 ? method(p.payment_method) : `Paid now (${method(p.payment_method)})`, naira(p.amount), together.length === 1)}
            {p.reference && row("Reference", p.reference)}
          </Fragment>)}
          {together.length > 1 && row("Paid now", naira(now), true)}
          {row("Balance", naira(balance), true)}
          {card && row("On the patient card now", naira(card.now))}
          {!voided && <p className="mt-0.5 border border-gray-700 px-1 text-center font-bold tracking-wide">{balance > 0 ? "PART PAYMENT" : "PAID IN FULL"}</p>}
        </div>

        {r.amount_in_words && (
          <p className={`${slip ? "mt-3" : "mt-1.5"} rounded border border-gray-400 px-2 py-0.5 text-center`}>
            Received with thanks from <span className="font-semibold uppercase">{patientName}</span> the sum of <span className="font-semibold">{r.amount_in_words}</span>.
          </p>
        )}

        <div className={`${slip ? "mt-6" : "mt-2"} grid ${slip || !r.patient_signature ? "grid-cols-1" : "grid-cols-2 gap-10"} ${!slip && !r.patient_signature ? "ml-auto w-56" : ""} gap-4 text-xs`}>
          <Signatory label="Cashier" person={r.received_by_person} hideName={!showName} />
          {/* the patient's signature, when taken (signing tablet or the cashier's screen, after paying); no empty line otherwise */}
          {r.patient_signature && <Signatory label="Patient" person={{ signature: r.patient_signature, name: patientName }} />}
        </div>
        {voided && <p className="mt-6 text-center text-lg font-bold text-red-600">VOID — {r.void_reason}</p>}
        <p className="mt-1 text-center text-[10px] text-gray-500">Thank you. Please keep this receipt.</p>
      </div>
    </div>
  );
}

/** Royan's HMO claims form, filled from the visit; the patient's signature is the one taken on the pharmacy tablet. */
export function ClaimsForm({ f, embedded = false, compact = false, onShowSigned }: {
  f: any; embedded?: boolean;
  compact?: boolean;                            // on a screen: no empty medication lines
  onShowSigned?: (signed: boolean) => void;     // the full page: switch to the copy the patient signed
}) {
  const companyOf = useCompanyOf();
  const [brand, setBrand] = useState<Brand>(normaliseBrand(f.company));
  const company = companyOf(brand).name;
  const sum = (rows: any[]) => rows.reduce((n, r) => n + num(r.cost), 0);
  const names = (rows: any[]) => rows.map((r) => r.description).join(", ");
  const medications: any[] = f.medications ?? [];
  const blanks = compact ? 0 : Math.max(0, 12 - medications.length);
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
        {/* only the patient signs (client, 17 Dec 2026); the pharmacist and the HMO officer confirm on screen, for the record */}
        <div className="mt-12 ml-auto w-64 text-center text-sm">
          <div className="flex h-12 items-end justify-center border-b border-dotted border-gray-600">
            {f.patient_signature_url && <img src={f.patient_signature_url} alt="Patient's signature" className="max-h-12 object-contain" />}
          </div>
          <p className="italic">Patient's Signature</p>
          {f.patient_signature_url && f.signed_at && <p className="text-xs">{fmtDate(f.signed_at)}</p>}
        </div>
        {f.dispensed_by && <p className="mt-3 text-xs">Drugs dispensed by: <span className="font-semibold">{f.dispensed_by}</span> (Pharmacy)</p>}
        <p className="mt-6 text-xs text-gray-500">Bill {f.bill_number} · Hospital No. {f.mrn ?? "—"}</p>
      </Sheet>
    </div>
  );
}

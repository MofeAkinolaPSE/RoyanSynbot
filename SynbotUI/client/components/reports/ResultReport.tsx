/**
 * Lab and Scancare results as Scancare's printed report (template: backend/docs/scan care template and logo).
 * The lab / Scancare enter their findings; the report is built from them (backend services/result_reports.py) and
 * opens in a pop-up from every "View report" button - the doctor's results review, the lab and Scancare workspaces,
 * the patient's record - with Print.
 *
 *   <ViewReportButton kind="lab" orderIds={[id]} />      one or more lab tests of one patient
 *   <ViewReportButton kind="scan" orderIds={[id]} />     one scan
 *   <PickBox /> + <PrintTogetherBar />                    tick several of a patient's results, print them as one report
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, ImageIcon, Loader2, Printer } from "lucide-react";
import { openImages } from "@/components/radiology/PatientImages";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { isRich, richToPlain } from "@/lib/rich-text";
import { RichText } from "@/components/shared/RichTextEditor";
import { LetterheadSwitch, normaliseBrand, type Brand } from "./LetterheadSwitch";
import { useIdentity, brand as brandText } from "@/lib/identity";
import { EmailResultsButton } from "./EmailResultsButton";

type Dict = Record<string, any>;
type Kind = "lab" | "scan";

// Two brands print from this one sheet: the lab report is Royan's own (Royan runs the lab), the scan report is
// Scancare's (imaging is Scancare's business). The letterhead, contacts and footer follow report.company.
const NAVY = "#34468c";
const RED = "#e30613";
const BLUE = "#1d1dd6";
// The main company's palette for its letterhead (navy / gold / blue, as the app and login use).
const ROYAN_NAVY = "#0A1F45";
const ROYAN_GOLD = "#C9A24B";
const ROYAN_BLUE = "#13A7E0";

// The letterhead follows the company that owns the report, from the companies list (Settings › Hospital identity): the
// main company prints the clean letterhead, another company with its own letterhead (Scancare) the banded one. A
// missing company, a books code (RHL) or a company printing on another's paper gets the one it belongs to. Defaulting
// an unlabelled document to an external company's letterhead was the bug: a Royan result showed Scancare.
function useBrandOf(r: Dict) {
  const { letterheadOf } = useIdentity();
  const c = letterheadOf(r.company);
  const lines = c.contacts ?? [];
  const isWeb = (x: string) => /^(www\.|https?:)/i.test(x);
  const phones = lines.filter((x) => !x.includes("@") && !isWeb(x));
  return {
    main: c.is_main, logo: c.logo ?? "", alt: c.name, address: c.address,
    phones: phones.slice(0, 2).join(" · "), email: lines.find((x) => x.includes("@")) ?? "", web: lines.find(isWeb) ?? "",
  };
}

function Letterhead({ r }: { r: Dict }) {
  const b = useBrandOf(r);
  if (b.main) {
    // Clean, Royan-branded letterhead: logo and contacts over a navy bar with a gold/blue rule beneath.
    return (
      <div className="relative overflow-hidden">
        <div className="flex items-start justify-between gap-4 pb-2">
          {b.logo && <img src={b.logo} alt={b.alt} className="h-[56px] w-auto object-contain" />}
          <div className="mt-1 space-y-[1px] text-right text-[0.773em] font-semibold leading-[11px]" style={{ color: ROYAN_NAVY }}>
            {b.phones && <p>☎ {b.phones}</p>}
            {b.email && <p>✉ {b.email}</p>}
            {b.web && <p>🌐 {b.web}</p>}
          </div>
        </div>
        <div className="h-[3px] w-full" style={{ background: `linear-gradient(90deg, ${ROYAN_GOLD}, ${ROYAN_BLUE} 55%, ${ROYAN_NAVY})` }} />
      </div>
    );
  }
  return (
    <div className="relative h-[104px] overflow-hidden">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 800 104" preserveAspectRatio="none" aria-hidden>
        <polygon points="0,8 70,8 235,80 800,80 800,104 0,104" fill="#a7a9ac" />
        <polygon points="0,8 70,8 235,80 0,80" fill="#c9cacc" />
        <polygon points="0,58 0,104 82,104" fill={RED} />
        <polygon points="420,0 800,0 800,104 786,104 786,20 742,8 420,8" fill={NAVY} />
        <polygon points="742,8 786,20 786,104 778,104 778,26 736,14" fill="#ffffff" opacity="0.9" />
      </svg>
      <div className="absolute left-[11%] top-[4px] flex flex-col">
        {b.logo && <img src={b.logo} alt={b.alt} className="h-[50px] w-auto object-contain mix-blend-multiply" />}
        <div className="ml-2 mt-0.5 space-y-[1px] text-[0.773em] font-semibold leading-[10px] text-[#2b2b2b]">
          {b.phones && <p>☎ {b.phones}</p>}
          {b.email && <p>✉ {b.email}</p>}
          {b.web && <p>🌐 {b.web}</p>}
        </div>
      </div>
    </div>
  );
}

function Footer({ r }: { r: Dict }) {
  const b = useBrandOf(r);
  const barColor = b.main ? ROYAN_NAVY : NAVY;
  return (
    <div className="relative mt-8 h-[34px] overflow-hidden">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 800 34" preserveAspectRatio="none" aria-hidden>
        <polygon points="0,0 8,34 800,34 800,10 0,10" fill={barColor} />
      </svg>
      <p className="absolute bottom-[7px] left-[6%] text-[0.909em] font-semibold text-white">{b.address}</p>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid grid-cols-[118px_10px_1fr] text-[1em] leading-[17px]">
      <span>{label}</span><span>:</span><span className="font-medium uppercase">{value || ""}</span>
    </div>
  );
}

function PatientBlock({ r }: { r: Dict }) {
  return (
    <div className="mt-2 grid grid-cols-2 gap-x-6 border-y border-black py-1">
      <div>
        <InfoRow label="Patient Name" value={r.patient_name} />
        <InfoRow label="Patient ID" value={r.patient_id} />
        <InfoRow label="Ref By" value={r.ref_by} />
        <InfoRow label={r.kind === "scan" ? "Scan Date" : "Sample Received"} value={r.sample_received} />
        <InfoRow label={r.kind === "scan" ? "Scan Request No." : "Lab Request No."} value={r.request_no} />
      </div>
      <div>
        <InfoRow label="Age/Gender" value={r.age_gender} />
        <InfoRow label="Mobile No." value={r.mobile} />
        <InfoRow label="Consultant Name" value={r.consultant} />
        <InfoRow label="Report Print Date" value={r.printed_at} />
        <InfoRow label="Provisional Diagnosis" value={r.provisional_diagnosis} />
      </div>
    </div>
  );
}

function Heading({ text }: { text: string }) {
  return (
    <div className="my-3 border-2 border-black py-1 text-center text-[1.18em] font-bold tracking-wide" style={{ color: BLUE }}>
      {text}
    </div>
  );
}

function Signatories({ people }: { people: Dict[] }) {
  if (!people?.length) return <div className="h-10" />;
  return (
    <div className="mt-8 grid grid-cols-2 gap-6 text-[0.909em] font-bold">
      {people.map((p, i) => (
        <div key={i} className="flex flex-col">
          {p.signature
            ? <img src={p.signature} alt={`Signature${p.name ? ` of ${p.name}` : ""}`} className="mb-1 h-12 w-auto max-w-[180px] border-b border-gray-400 object-contain object-left" />
            : <span className="mb-1 h-6 w-40 border-b border-gray-400" />}
          <span>{[p.name, p.title].filter(Boolean).join(" - ")}</span>
        </div>
      ))}
    </div>
  );
}

// The main parts of a scan report. On their own line, or leading a line, they become a section heading with space
// above it, so every report reads INDICATION / TECHNIQUE / FINDINGS / IMPRESSION in the same rhythm (walkthrough,
// 10 Dec 2026: "balance the report"). Shorter labels inside findings (LIVER:, KIDNEYS:) stay bold and inline.
const MAIN_SECTION = /^\s*((?:CLINICAL\s+)?INDICATIONS?|CLINICAL\s+(?:HISTORY|DETAILS?|INFORMATION)|HISTORY|COMPARISON(?:\s+IMAGES?)?|TECHNIQUES?|PROCEDURE|FINDINGS?|IMPRESSIONS?|CONCLUSIONS?|OPINIONS?|COMMENTS?|RECOMMENDATIONS?)\s*:\s*(.*)$/i;

/** Narrative report text: main sections as headings, other "LABEL:" lines bolded - structure instead of a wall of
 *  text. Blank lines become spacing. */
function StructuredReportText({ text }: { text: string }) {
  // the words around a twins / triplets table read like any other report: headings, bold labels
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split(/(<table[\s\S]*?<\/table>)/i)
    .flatMap((part) => (/^<table/i.test(part) ? [part] : /<table/i.test(text) && !/<(b|strong|i|em|u|s|strike|ul|ol|font|h[1-4]|blockquote|sub|sup)\b|style=|align=/i.test(part)
      ? richToPlain(part).split("\n") : part.split("\n")));
  return (
    <div className="text-[1em] leading-[18px]">
      {lines.map((ln, i) => {
        if (!ln.trim()) return <div key={i} className="h-1.5" />;
        // a formatted section (bold, alignment, lists... from the report editor) prints as it was written
        if (isRich(ln)) return <RichText key={i} text={ln} />;
        const main = ln.match(MAIN_SECTION);
        if (main) {
          return (
            <div key={i} className={i ? "mt-2.5" : undefined}>
              <p className="font-bold uppercase tracking-wide underline underline-offset-2">{main[1].trim()}:</p>
              {main[2] && <p className="whitespace-pre-wrap">{main[2]}</p>}
            </div>
          );
        }
        const m = ln.match(/^\s*([A-Z][A-Z0-9 \/&()'.-]{1,48}?):\s*(.*)$/);
        return m
          ? <p key={i}><span className="font-bold">{m[1].trim()}:</span>{m[2] ? ` ${m[2]}` : ""}</p>
          : <p key={i} className="whitespace-pre-wrap">{ln}</p>;
      })}
    </div>
  );
}

/** How several tests print: short ones sharing a page (the default, to save paper), or each test on a page of its own
 *  (the lab, 30 Dec 2026: "some tests can be merged on a single page if their content is not much"). */
export type LabLayout = "fit" | "each";

function LabBody({ r, layout = "fit" }: { r: Dict; layout?: LabLayout }) {
  let n = 0;          // tests so far, across the sections: every test after the first starts a page in "each"
  return (
    <>
      {(r.sections ?? []).map((s: Dict) => (
        <section key={s.heading}>
          <Heading text={s.heading} />
          {s.tests.map((t: Dict) => (
            // a short test is never split over two pages, so several fit on one sheet (client, 26 Dec 2026); in "each"
            // a test starts a new page, marked on screen by a dashed line
            <div key={t.order_id} className={cn("mb-3 break-inside-avoid",
              layout === "each" && n++ > 0 && "break-before-page border-t-2 border-dashed border-gray-300 pt-3 print:border-0 print:pt-0")}>
              {/* Walkthrough (8 Dec 2026): the test name as the heading, its parameters in a table beneath. */}
              {t.test_name && (
                <p className="mb-0.5 text-[1.18em] font-bold uppercase" style={{ color: BLUE }}>
                  {t.test_name}
                  {t.priority && <span className="ml-2 text-[0.75em] text-red-600">({String(t.priority).toUpperCase()})</span>}
                </p>
              )}
              {/* Walkthrough (8 Dec 2026): what was tested and when, under each test */}
              {(t.specimen || t.collected_at || t.reported_at) && (
                <p className="mb-1 text-[0.864em] text-gray-700">
                  {[t.specimen && `Specimen: ${t.specimen}`, t.collected_at && `Collected: ${t.collected_at}`,
                    t.reported_at && `Reported: ${t.reported_at}${t.reported_by ? ` by ${t.reported_by}` : ""}`,
                    t.verified_at && `Verified: ${t.verified_at}${t.verified_by ? ` by ${t.verified_by}` : ""}`]
                    .filter(Boolean).join("   ·   ")}
                </p>
              )}
              {!t.resulted && <p className="text-[1em] italic text-gray-600">Result not ready yet.</p>}
              {/* one table with fixed columns: a long name or result wraps inside its own column (client, 17 Dec 2026) */}
              {t.resulted && t.rows.length > 0 && (
                <table className="w-full table-fixed border-collapse text-left text-[1em] leading-[17px]">
                  <colgroup>
                    <col style={{ width: "34%" }} /><col style={{ width: "24%" }} /><col style={{ width: "7%" }} />
                    <col style={{ width: "14%" }} /><col style={{ width: "21%" }} />
                  </colgroup>
                  <thead>
                    <tr className="border-y border-gray-700 bg-gray-100 text-[0.909em]">
                      {["PARAMETER", "RESULT", "FLAG", "UNITS", "REFERENCE RANGE"].map((h) => <th key={h} className="px-1 py-1 font-bold">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {t.rows.map((row: Dict, i: number) => {
                      const flagged = !!row.flag;
                      const head = row.section && row.section !== t.rows[i - 1]?.section ? row.section : null;
                      const cell = "px-1 py-[3px] align-top [overflow-wrap:anywhere]";
                      return (
                        <Fragment key={i}>
                          {head && (
                            <tr className="border-b border-gray-400">
                              <td colSpan={5} className="px-1 pb-0.5 pt-2 text-[0.909em] font-bold uppercase underline">{head}</td>
                            </tr>
                          )}
                          <tr className="break-inside-avoid border-b border-gray-200">
                            <td className={cn(cell, "pr-3")}>{row.name}</td>
                            <td className={cn(cell, "pr-2", flagged ? "font-bold text-red-600" : "text-green-700", "whitespace-pre-line")}>{row.value ?? "—"}</td>
                            <td className={cn(cell, "font-bold text-red-600")}>{flagged && row.flag !== "*" ? row.flag : ""}</td>
                            <td className={cell}>{row.unit ?? ""}</td>
                            <td className={cn(cell, "whitespace-pre-line")}>{row.range ?? ""}</td>
                          </tr>
                          {row.comment && <tr><td colSpan={5} className="px-1 pl-4 text-[0.909em] italic text-gray-700">{row.comment}</td></tr>}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
              {t.notes?.length > 0 && (
                <div className="mt-1 text-[0.955em]">
                  <span className="font-bold">Comment: </span>
                  {t.notes.map((n: string, i: number) => <span key={i} className="whitespace-pre-wrap">{i ? " " : ""}{n}</span>)}
                </div>
              )}
              {t.amended && (
                <p className="mt-1 text-[0.909em] italic">
                  This result was amended after verification{t.amendment_reason ? `: ${t.amendment_reason}` : "."}
                </p>
              )}
            </div>
          ))}
        </section>
      ))}
      <p className="mt-2 border-t border-black pt-1 text-[0.773em]">
        FLAGS: H = above the reference range · L = below the reference range · A = abnormal finding · C = critical value
      </p>
      <p className="text-[0.773em]">NOTE:- {r.note}</p>
    </>
  );
}

function ScanBody({ r }: { r: Dict }) {
  const report = String(r.report ?? "");
  const hasFindings = /(^|\n)\s*FINDINGS?\s*:/i.test(report);
  return (
    <>
      <Heading text={r.heading} />
      {r.test_name && <p className="mb-2 text-center text-[1.09em] font-bold uppercase underline underline-offset-2">{r.test_name}</p>}
      {r.clinical_indication && !report.toUpperCase().includes("INDICATION") && (
        <StructuredReportText text={`INDICATION: ${r.clinical_indication}`} />
      )}
      {report && <div className="mt-2.5"><StructuredReportText text={report} /></div>}
      {/* findings kept apart from the report text (older reports): under their own heading, unless the report has one */}
      {r.findings && r.findings !== r.report && (
        <div className="mt-2.5"><StructuredReportText text={hasFindings ? r.findings : `FINDINGS:\n${r.findings}`} /></div>
      )}
      {r.impression && (
        <div className="mt-3 border-t border-black pt-2 text-[1em]">
          <p className="font-bold uppercase tracking-wide underline underline-offset-2">Impression:</p>
          <RichText text={r.impression} className="font-semibold leading-[18px]" />
        </div>
      )}
      {!r.complete && <p className="text-[1em] italic text-gray-600">The report has not been written yet.</p>}
    </>
  );
}

/** The report sheet itself (white, A4-width), shared by the pop-up and its print window. */
export function ResultReportSheet({ report, layout }: { report: Dict; layout?: LabLayout }) {
  return (
    // A replica of the paper form: one fixed base size (11px, as Scancare prints it) and everything inside sized
    // relative to it, so the sheet prints the same on every screen and printer.
    <div className="mx-auto w-full max-w-[800px] bg-white px-1 text-black" style={{ fontFamily: "Arial, Helvetica, sans-serif", fontSize: "11px" }}>
      <Letterhead r={report} />
      <PatientBlock r={report} />
      {report.kind === "scan" ? <ScanBody r={report} /> : <LabBody r={report} layout={layout} />}
      <Signatories people={report.signatories} />
      <Footer r={report} />
    </div>
  );
}

/** Print just the report: copy it, with the app's styles, into a window of its own. */
export function printReport(node: HTMLElement | null, title: string) {
  if (!node) return;
  const w = window.open("", "_blank", "width=900,height=1000");
  if (!w) return window.print();
  const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style')).map((n) => n.outerHTML).join("\n");
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
    <base href="${window.location.origin}/">${styles}
    <style>@page{size:A4;margin:10mm}html,body{background:#fff!important}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}</style>
    </head><body>${node.outerHTML}</body></html>`);
  w.document.close();
  const go = () => { w.focus(); w.print(); };
  // wait for the logo and stylesheets before printing
  const imgs = Array.from(w.document.images);
  Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : new Promise((res) => { i.onload = i.onerror = res; }))))
    .then(() => setTimeout(go, 300));
}

export function ResultReportDialog({ kind, orderIds, open, onOpenChange, others, withOthers = false }: {
  kind: Kind; orderIds: Array<number | string>; open: boolean; onOpenChange: (v: boolean) => void;
  others?: Array<{ id: number | string; test_name?: string | null }>;
  /** open with every other test already ticked to print on the same page ("Print the results together") */
  withOthers?: boolean;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  // Lab reports go out without the laboratory staff's names; switch them on for a report that needs them (the lab's
  // request, 12 Dec 2026). It applies to what is shown, printed and emailed, and goes back to off for the next report.
  const [names, setNames] = useState(false);
  // Other results of the visit printed on the same sheet, to save paper: a one-line test (pregnancy, HbA1c) need not take
  // a page of its own (client, 26 Dec 2026). The test opened is always on it.
  const [extra, setExtra] = useState<string[]>([]);
  const [layout, setLayout] = useState<LabLayout>("fit");
  const addable = kind === "lab" ? (others ?? []).filter((o) => !orderIds.map(String).includes(String(o.id))) : [];
  useEffect(() => { setNames(false); setLayout("fit"); setExtra(withOthers ? addable.map((o) => String(o.id)) : []); }, [open, kind, orderIds.join(",")]);   // eslint-disable-line react-hooks/exhaustive-deps
  const ids = [...orderIds, ...extra.filter((x) => addable.some((o) => String(o.id) === x))];
  const q = useQuery({
    queryKey: ["result-report", kind, ids.join(","), names],
    queryFn: () => (kind === "scan" ? api.hospital.radiology.report(ids[0]) : api.hospital.lab.report(ids, names)),
    placeholderData: (prev) => prev,   // no flicker when the names are switched or a test is added
    enabled: open && ids.length > 0,
  });
  const r: Dict | undefined = q.data;
  // Opening a report counts as seeing the result: it leaves my "Results back".
  const qc = useQueryClient();
  useEffect(() => {
    if (!open || !r) return;
    const items = orderIds.map((id) => ({ kind, order_id: Number(id) })).filter((i) => Number.isFinite(i.order_id));
    if (items.length) {
      void api.hospital.queue.markResultsSeen(items).then(() => qc.invalidateQueries({ queryKey: ["results-seen"] })).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, !!r, kind, orderIds.join(",")]);
  // Let the user override which letterhead this prints on, without changing the data. Defaults to the report's own.
  const [brand, setBrand] = useState<Brand | null>(null);
  const shown = r ? { ...r, company: brand ?? normaliseBrand(r.company) } : r;
  const unverified = r && (kind === "scan" ? !r.verified : (r.sections ?? []).some((s: Dict) => s.tests.some((t: Dict) => t.resulted && !t.verified)));
  const title = r ? `${r.patient_name} - ${kind === "scan" ? r.test_name : "Lab report"}` : "Report";
  const tests = r && kind === "lab" ? (r.sections ?? []).reduce((k: number, s: Dict) => k + (s.tests?.length ?? 0), 0) : 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] max-w-[880px] overflow-y-auto bg-slate-100 p-4 dark:bg-slate-900">
        <DialogHeader className="space-y-3 pr-8">
          <DialogTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4" /> {kind === "scan" ? brandText("Scancare report") : "Lab report"}
            {r && <span className="truncate font-normal text-muted-foreground">· {r.patient_name}{kind === "scan" && r.test_name ? ` · ${r.test_name}` : ""}</span>}
            {unverified && <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">Not yet verified</Badge>}
          </DialogTitle>
          {/* One toolbar, every control the same height (walkthrough, 10 Dec 2026): which paper on the left, what to do
              with the report on the right, Print last as the main action. */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background p-2">
            {r ? (
              <div className="flex flex-wrap items-center gap-3">
                <LetterheadSwitch value={brand ?? normaliseBrand(r.company)} onChange={setBrand} />
                {kind === "lab" && (
                  <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm font-medium"
                    title="On: the names and signatures of the laboratory staff print. Off: no names and no signature lines.">
                    <Switch checked={names} onCheckedChange={setNames} /> Lab staff names
                  </label>
                )}
                {tests > 1 && (
                  // several tests: share pages (short tests together) or one test a page - the lab chooses (30 Dec 2026)
                  <div className="flex h-9 items-center rounded-md border p-0.5 text-sm" role="radiogroup" aria-label="Page layout" data-tour-id="report-layout">
                    {([["fit", "Fit on fewer pages", "Short tests share a page; a test is never split across two pages"],
                       ["each", "Each test on its own page", "Every test starts a new page"]] as const).map(([k, label, tip]) => (
                      <button key={k} type="button" role="radio" aria-checked={layout === k} title={tip} onClick={() => setLayout(k)}
                        className={cn("h-full rounded px-2.5 font-medium", layout === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : <span />}
            <div className="flex flex-wrap items-center gap-2">
              {kind === "scan" && r?.patient_id && (
                // the report's images, from the image server (walkthrough, 8 Dec 2026)
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => void openImages(undefined, String(r.patient_id))}>
                  <ImageIcon className="h-3.5 w-3.5" /> View images
                </Button>
              )}
              {r && (
                <EmailResultsButton kind={kind} orderIds={ids} company={brand ?? normaliseBrand(r.company)} showNames={names}
                  others={(others ?? []).filter((o) => !ids.map(String).includes(String(o.id)))}
                  disabledReason={unverified ? "Verify the result before sending it to the patient" : !r.complete ? "Not every result is ready yet" : null} />
              )}
              <Button size="sm" className="min-w-[96px] gap-1.5" disabled={!r || q.isPlaceholderData} onClick={() => printReport(sheet.current, title)}>
                <Printer className="h-3.5 w-3.5" /> Print
              </Button>
            </div>
          </div>
          {addable.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border bg-background px-3 py-2 text-sm" data-tour-id="report-add-tests">
              <span className="font-medium">Print on the same page:</span>
              {addable.map((o) => (
                <label key={o.id} className="flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={extra.includes(String(o.id))}
                    onChange={(e) => setExtra((x) => (e.target.checked ? [...x, String(o.id)] : x.filter((y) => y !== String(o.id))))} />
                  {o.test_name ?? `Test ${o.id}`}
                </label>
              ))}
              {addable.length > 1 && (
                <button type="button" className="text-xs text-primary underline"
                  onClick={() => setExtra(extra.length === addable.length ? [] : addable.map((o) => String(o.id)))}>
                  {extra.length === addable.length ? "None" : "All"}
                </button>
              )}
            </div>
          )}
        </DialogHeader>
        {q.isLoading && <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>}
        {q.error && <p className="py-10 text-center text-sm text-muted-foreground">Couldn't load the report.</p>}
        {shown && (
          <div className="rounded-md bg-white p-4 shadow" ref={sheet}>
            <ResultReportSheet report={shown} layout={layout} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A tick on a result row: ticked results print together as one report (the lab, 30 Dec 2026: "they should be able to
 *  select multiple results and print at once"). Clicking it never opens the row. */
export function PickBox({ checked, onChange, label = "Print together", className }: { checked: boolean; onChange: (v: boolean) => void; label?: string; className?: string }) {
  return (
    <label className={cn("mr-3 mt-2 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs font-medium",
      checked ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:border-primary/60", className)}
      onClick={(e) => e.stopPropagation()} data-tour-id="lab-pick">
      <input type="checkbox" className="h-3.5 w-3.5" aria-label={label || "Print together"} checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

/** Above a patient's results: how many are ticked, and Print them as one report. `quick` offers a set in one click
 *  (the latest day's results). Every result must be the same patient's. */
export function PrintTogetherBar({ picked, onClear, quick }: {
  picked: Array<number | string>; onClear: () => void; quick?: { label: string; onPick: () => void } | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2" data-tour-id="lab-print-picked">
      <span className="text-xs text-muted-foreground">
        {picked.length ? `${picked.length} result${picked.length === 1 ? "" : "s"} ticked: they print as one report, short tests sharing a page`
          : "Tick Print together on the results you want, then print them as one report"}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {!picked.length && quick && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={quick.onPick}>{quick.label}</Button>}
        {picked.length > 0 && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onClear}>Clear</Button>}
        <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={!picked.length} onClick={() => setOpen(true)}>
          <Printer className="h-3.5 w-3.5" /> {picked.length > 1 ? `Print ${picked.length} together` : "Print"}
        </Button>
      </div>
      {open && <ResultReportDialog kind="lab" orderIds={picked} open={open} onOpenChange={setOpen} />}
    </div>
  );
}

/** "View report" - opens the result as Scancare's printed report. */
export function ViewReportButton({ kind, orderIds, label = "View report", size = "sm", variant = "outline", className, others, withOthers }: {
  kind: Kind; orderIds: Array<number | string>; label?: string; size?: "sm" | "default"; variant?: "outline" | "default" | "ghost" | "link";
  className?: string; others?: Array<{ id: number | string; test_name?: string | null }>; withOthers?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size={size} variant={variant} className={cn("gap-1.5", className)} data-tour-id="view-report" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <FileText className="h-3.5 w-3.5" /> {label}
      </Button>
      {open && <ResultReportDialog kind={kind} orderIds={orderIds} open={open} onOpenChange={setOpen} others={others} withOthers={withOthers} />}
    </>
  );
}

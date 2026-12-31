import { useEffect } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Printer } from "lucide-react";
import { api } from "@/lib/api-client";
import { cleanNoteText, isInpatientNote, isNursingNote, stayDates } from "@/lib/note-text";
import { visitDate } from "@/lib/visit-date";
import { brand, useIdentity } from "@/lib/identity";
import { dayKey, noteBlocks, vitalColumns, vitalsFor } from "@/lib/record-print";

/**
 * Full patient record, print-ready — for the legal / court requests the client
 * described: "you have to be able to print everything on that patient's record,
 * all his encounters... in a format that you print all of them off."
 *
 * Aggregates the existing patient endpoints (demographics, allergies, problems,
 * every encounter, its vital signs and its notes) into one document on the
 * hospital's letterhead. Signed notes show the signer's signature. Opened in its
 * own tab from the patient chart; ?notes=1 prints notes only (one note, one visit,
 * one stay) - the admission note printed for the ward carries the vital signs the
 * doctor saw (client, 31 Dec 2026).
 */

function age(dob?: string): string {
  if (!dob) return "—";
  const y = Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 24 * 3600 * 1000));
  return isNaN(y) ? "—" : `${y}y`;
}

const fmt = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const fmtDay = (v?: string | null) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
const time = (v?: string | null) => (v ? new Date(v).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");

/** Note text for paper: cleaned, no trailing spaces, never more than one blank line in a row. */
const tidy = (s?: string | null) => cleanNoteText(s).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

const SOAP: Record<string, string> = { subjective: "Subjective", objective: "Objective", assessment: "Assessment", plan: "Plan" };

export default function PatientRecordPrint() {
  const { mrn } = useParams<{ mrn: string }>();
  // ?notes=1 prints notes only; kind=doctor|nursing, encounter=<id> and note=<id> narrow it.
  const [params] = useSearchParams();
  const notesOnly = params.get("notes") === "1";
  const kind = params.get("kind");
  // encounter=<id> or a visit's ids, comma-separated
  const onlyEncounters = new Set((params.get("encounter") ?? "").split(",").filter(Boolean));
  const onlyNote = params.get("note");
  const setting = params.get("setting");   // inpatient | outpatient
  const stay = params.get("stay");         // one stay on the ward
  // admission=<encounter>&at=<admitted at>: the admission note - what the doctors wrote from a day before the admission
  // (on the visit the patient was admitted from) to a day after it, with the vital signs taken then (client, 31 Dec 2026)
  const admission = params.get("admission");
  const admittedAt = params.get("at");
  const { main } = useIdentity();

  const profileQ = useQuery({
    queryKey: ["record-print-profile", mrn],
    queryFn: () => api.hospital.patients.profile(mrn!),
    enabled: !!mrn,
  });
  const patient: any = profileQ.data?.patient ?? profileQ.data;
  const patientId = patient?.id;

  const encQ = useQuery({
    queryKey: ["record-print-visits", patientId],
    queryFn: () => api.hospital.clinical.listPatientVisits(patientId!, 1000),
    enabled: !!patientId,
  });
  const notesQ = useQuery({
    queryKey: ["record-print-notes", patientId],
    queryFn: () => api.hospital.clinical.listPatientNotes(patientId!, { limit: 500 }),
    enabled: !!patientId,
  });
  const problemsQ = useQuery({
    queryKey: ["record-print-problems", patientId],
    queryFn: () => api.hospital.clinical.listProblems(patientId!),
    enabled: !!patientId,
  });
  const vitalsQ = useQuery({
    queryKey: ["record-print-vitals", patientId],
    queryFn: () => api.hospital.nursing.listVitals(patientId!, undefined, 1000),
    enabled: !!patientId,
    retry: false,   // a print without vitals beats no print
  });

  const loading = profileQ.isLoading || encQ.isLoading || notesQ.isLoading || vitalsQ.isLoading;
  // One block per visit: an imported day's OPD, billing, pharmacy and lab records are one visit.
  const encounters: any[] = encQ.data?.visits ?? [];
  const visitOf = new Map<string, string>();
  for (const v of encounters) for (const id of v.encounter_ids ?? []) visitOf.set(String(id), String(v.id));
  const inAdmission = admissionNotes(notesQ.data?.notes ?? [], admission, admittedAt);
  const notes: any[] = (notesQ.data?.notes ?? []).filter((n: any) =>
    (!admission || inAdmission.has(n))
    && (!onlyNote || String(n.id) === onlyNote)
    && (onlyEncounters.size === 0 || onlyEncounters.has(String(n.encounter_id)))
    && (kind !== "nursing" || isNursingNote(n))
    && (kind !== "doctor" || !isNursingNote(n))
    && (!setting || (setting === "inpatient") === isInpatientNote(n))
    && (!stay || n.stay?.key === stay));
  const which = setting === "inpatient" ? "Inpatient " : setting === "outpatient" ? "Outpatient " : "";
  const single = onlyNote ? notes[0] : null;
  const singleTitle = single && (single.note_title || (/admi/i.test(String(single.note_type ?? "")) ? "Admission note" : ""));
  const docTitle = !notesOnly ? "Confidential patient medical record"
    : admission ? "Admission note"
    : onlyNote ? (singleTitle || "Clinical note")
    : (which ? which + (kind === "nursing" ? "nurses' notes" : kind === "doctor" ? "doctors' notes" : "notes")
      : kind === "nursing" ? "Nurses' notes" : kind === "doctor" ? "Doctors' notes" : "Clinical notes") + (stay && notes[0]?.stay ? `, ${stayDates(notes[0].stay)}` : "");
  const signatures: Record<string, string> = notesQ.data?.signatures ?? {};
  const problems: any[] = problemsQ.data?.problems ?? [];
  const allergies: any[] = vitalsQ.data?.allergies ?? [];

  const notesByEncounter = new Map<string, any[]>();
  for (const n of notes) {
    const k = visitOf.get(String(n.encounter_id)) ?? "none";
    (notesByEncounter.get(k) ?? notesByEncounter.set(k, []).get(k)!).push(n);
  }

  // Vital signs by visit: by the encounter they were taken on, or - an imported reading with none - by the day.
  const visitByDay = new Map<string, string>();
  for (const v of encounters) {
    const at = v.started_at ?? v.created_at;
    if (at && v.date_source !== "unknown" && !visitByDay.has(dayKey(at))) visitByDay.set(dayKey(at), String(v.id));
  }
  const vitalsByVisit = new Map<string, any[]>();
  for (const r of vitalsQ.data?.vitals ?? []) {
    const k = (r.encounter_id != null && visitOf.get(String(r.encounter_id))) || visitByDay.get(dayKey(r.recorded_at));
    if (k) (vitalsByVisit.get(k) ?? vitalsByVisit.set(k, []).get(k)!).push(r);
  }
  const stayOf = stay ? notes[0]?.stay : null;
  const visitVitals = (id: string, encNotes: any[]) => vitalsFor(vitalsByVisit.get(id) ?? [], {
    noteAt: onlyNote || admission ? encNotes[encNotes.length - 1]?.created_at : null,
    from: stayOf?.from, to: stayOf?.to,
    max: onlyNote || admission ? 3 : notesOnly ? 12 : undefined,
  });

  // Auto-open the print dialog once everything is loaded.
  useEffect(() => {
    if (!loading && patient) {
      const t = setTimeout(() => window.print(), 600);
      return () => clearTimeout(t);
    }
  }, [loading, patient]);

  if (loading) {
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center", padding: 40, color: "#475569" }}>
        <Loader2 className="h-5 w-5 animate-spin" /> Preparing the record…
      </div>
    );
  }
  if (!patient) {
    return <div style={{ padding: 40 }}>Patient not found.</div>;
  }

  const fullName = [patient.first_name, patient.middle_name, patient.last_name].filter(Boolean).join(" ");
  const colour = main.colour || "#0f172a";
  const logo = main.logo ? (main.logo.startsWith("data:") ? main.logo : new URL(main.logo, window.location.origin).href) : "";
  const hospital = main.letterhead_name || main.name || brand("Royan Hospital");
  const printed = new Date().toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  const blocks = [...encounters, ...[...notesByEncounter.keys()].filter((k) => !encounters.some((e: any) => String(e.id) === k)).map((k) => ({ id: k, orphan: true }))]
    .filter((e: any) => !notesOnly || (notesByEncounter.get(String(e.id)) ?? []).length > 0);

  return (
    <div className="record-print" style={{ ["--rp" as any]: colour }}>
      <style>{`
        .record-print { max-width: 900px; margin: 0 auto; padding: 32px; color: #0f172a;
          font-family: "Segoe UI", Arial, Helvetica, sans-serif; background: #fff; font-size: 12.5px; }
        .rp-lh { display: flex; gap: 14px; align-items: center; justify-content: space-between;
          border-bottom: 3px solid var(--rp); padding-bottom: 10px; }
        .rp-lh img { height: 54px; width: auto; object-fit: contain; }
        .rp-lh .who { display: flex; flex-direction: column; gap: 1px; }
        .rp-lh .who b { font-size: 19px; letter-spacing: .3px; color: var(--rp); }
        .rp-lh .who span { font-size: 11px; color: #475569; }
        .rp-doc { text-align: right; }
        .rp-doc .t { font-size: 16px; font-weight: 700; text-transform: uppercase; letter-spacing: .6px; }
        .rp-doc .s { font-size: 10.5px; color: #64748b; margin-top: 2px; }
        .rp-muted { color: #475569; font-size: 11.5px; }
        .rp-sec { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .7px; color: var(--rp);
          margin: 18px 0 6px; break-after: avoid; page-break-after: avoid; }
        .rp-pt { border: 1px solid #cbd5e1; border-radius: 6px; margin-top: 14px; overflow: hidden; break-inside: avoid; }
        .rp-pt .grid { display: grid; grid-template-columns: 2.2fr 1.3fr 1fr 1.1fr; }
        .rp-pt .c { padding: 6px 10px; border-right: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0; }
        .rp-pt .c:nth-child(4n) { border-right: 0; }
        .rp-k { display: block; font-size: 9.5px; text-transform: uppercase; letter-spacing: .6px; color: #64748b; }
        .rp-v { font-size: 13px; font-weight: 600; }
        .rp-alg { padding: 6px 10px; font-size: 12px; }
        .rp-alg.has { background: #fef2f2; color: #991b1b; }
        .rp-enc { margin: 18px 0 0; }
        .rp-enc-h { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; background: #f1f5f9;
          border-left: 4px solid var(--rp); padding: 6px 10px; break-after: avoid; page-break-after: avoid; }
        .rp-enc-h b { font-size: 13.5px; }
        .rp-enc-sub { padding: 4px 10px 0; font-size: 12px; color: #334155; }
        .rp-enc-empty { display: flex; gap: 8px; font-size: 11.5px; color: #475569; border-top: 1px solid #e2e8f0; padding: 4px 0; margin: 0; }
        .rp-box { margin: 8px 0 0; break-inside: avoid; }
        .rp-box-t { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .6px; color: #334155; margin-bottom: 3px; }
        table.rp-t { border-collapse: collapse; width: 100%; font-size: 12px; }
        table.rp-t th { background: #f8fafc; text-align: left; font-weight: 600; font-size: 10.5px; color: #334155; padding: 3px 6px; border: 1px solid #cbd5e1; }
        table.rp-t th small { display: block; font-weight: 400; color: #64748b; font-size: 9.5px; }
        table.rp-t td { padding: 3px 6px; border: 1px solid #e2e8f0; vertical-align: top; }
        table.rp-t td.n { text-align: center; font-variant-numeric: tabular-nums; font-weight: 600; }
        .rp-note { border: 1px solid #e2e8f0; border-radius: 6px; margin-top: 8px; }
        .rp-note-h { padding: 5px 10px; border-bottom: 1px solid #e2e8f0; font-size: 11.5px; color: #475569;
          break-after: avoid; page-break-after: avoid; }
        .rp-note-h b { color: #0f172a; }
        .rp-soap { display: grid; grid-template-columns: 92px 1fr; border-bottom: 1px solid #f1f5f9; }
        .rp-soap:last-child { border-bottom: 0; }
        .rp-soap > .l { padding: 6px 10px; font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .5px;
          color: var(--rp); background: #f8fafc; border-right: 1px solid #f1f5f9; }
        .rp-soap > .r { padding: 6px 10px; }
        .rp-line { line-height: 1.5; margin: 0; white-space: pre-wrap; orphans: 3; widows: 3; }
        .rp-line b { font-weight: 600; }
        .rp-gap { height: 6px; }
        .rp-in-t { margin: 3px 0 5px; }
        .rp-add { margin: 0 10px 6px; padding: 4px 8px; border-left: 3px solid #cbd5e1; color: #334155; }
        .rp-sign { display: flex; justify-content: flex-end; align-items: flex-end; gap: 10px; padding: 4px 10px 8px; font-size: 11px; color: #475569; }
        .rp-sig { max-height: 46px; }
        .rp-end { margin-top: 24px; border-top: 1px solid #cbd5e1; padding-top: 6px; font-size: 10.5px; color: #64748b;
          display: flex; justify-content: space-between; gap: 12px; }
        @page { margin: 12mm 12mm 14mm; }
        @media print { .no-print { display: none !important; } .record-print { padding: 0; max-width: none; }
          .rp-enc-h, .rp-soap > .l, table.rp-t th, .rp-alg.has { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
      `}</style>

      <button
        className="no-print"
        onClick={() => window.print()}
        style={{ position: "fixed", top: 16, right: 16, display: "inline-flex", gap: 6, alignItems: "center",
          padding: "8px 14px", border: "1px solid #0f172a", borderRadius: 6, background: "#0f172a", color: "#fff", cursor: "pointer" }}
      >
        <Printer className="h-4 w-4" /> Print
      </button>

      <div className="rp-lh">
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          {logo && <img src={logo} alt="" />}
          <div className="who">
            <b>{hospital}</b>
            {main.address && <span>{main.address}</span>}
            {main.contacts?.length > 0 && <span>{main.contacts.slice(0, 3).join(" · ")}</span>}
          </div>
        </div>
        <div className="rp-doc">
          <div className="t">{docTitle}</div>
          <div className="s">Printed {printed}</div>
          {!onlyNote && <div className="s">{encounters.length} visit{encounters.length === 1 ? "" : "s"} · {notes.length} note{notes.length === 1 ? "" : "s"}</div>}
        </div>
      </div>

      <div className="rp-pt">
        <div className="grid">
          <div className="c"><span className="rp-k">Patient name</span><span className="rp-v">{fullName || "—"}</span></div>
          <div className="c"><span className="rp-k">MRN</span><span className="rp-v">{patient.mrn ?? "—"}</span></div>
          <div className="c"><span className="rp-k">Card number</span><span className="rp-v">{patient.card_number || "—"}</span></div>
          <div className="c"><span className="rp-k">Age / sex</span><span className="rp-v">{age(patient.date_of_birth)} · {patient.gender ?? "—"}</span></div>
          <div className="c"><span className="rp-k">Phone</span><span className="rp-v">{patient.phone ?? "—"}</span></div>
          <div className="c"><span className="rp-k">Date of birth</span><span className="rp-v">{patient.date_of_birth ? fmtDay(patient.date_of_birth) : "—"}</span></div>
          <div className="c"><span className="rp-k">Blood group</span><span className="rp-v">{patient.blood_group || "—"}</span></div>
          <div className="c"><span className="rp-k">Genotype</span><span className="rp-v">{patient.genotype || "—"}</span></div>
        </div>
        <div className={`rp-alg${allergies.length ? " has" : ""}`}>
          <b>Allergies: </b>
          {allergies.length
            ? allergies.map((a: any) => [a.allergen, a.reaction && `(${a.reaction})`, a.severity && `- ${a.severity}`].filter(Boolean).join(" ")).join("; ")
            : vitalsQ.isError ? "not loaded" : "none recorded"}
        </div>
      </div>

      {!notesOnly && problems.length > 0 && (
        <>
          <div className="rp-sec">Problem list</div>
          <table className="rp-t">
            <thead><tr><th>Problem</th><th>ICD-10</th><th>Status</th><th>Onset</th></tr></thead>
            <tbody>
              {problems.map((p: any) => (
                <tr key={p.id}><td>{p.description}</td><td>{p.icd10_code || ""}</td><td>{p.status}</td><td>{p.onset_date ? fmtDay(p.onset_date) : ""}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {!onlyNote && !admission && <div className="rp-sec">{notesOnly ? docTitle : "Visits"}</div>}
      {notesOnly && notes.length === 0 && <p className="rp-muted">{admission ? "No doctor's note was written around this admission." : "No notes match."}</p>}
      {!notesOnly && encounters.length === 0 && <p className="rp-muted">No encounters on record.</p>}
      {blocks.map((e: any) => {
        const encNotes = notesByEncounter.get(String(e.id)) ?? [];
        if (e.orphan) {
          return (
            <div key={`o${e.id}`} className="rp-enc">
              <div className="rp-enc-h"><b>{e.id === "none" ? "Notes not tied to a visit" : "Notes from an earlier visit"}</b></div>
              {encNotes.map((n: any) => <PrintedNote key={n.id} n={n} signatures={signatures} />)}
            </div>
          );
        }
        const where = (e.departments?.length ? e.departments : [e.department]).filter(Boolean).join(", ");
        const vit = visitVitals(String(e.id), encNotes);
        if (encNotes.length === 0 && vit.rows.length === 0) {
          // A visit with nothing written: one line, not an empty box.
          return (
            <p key={e.id} className="rp-enc-empty">
              <b style={{ color: "#0f172a" }}>{visitDate(e)}</b>
              <span>{where}{e.chief_complaint ? ` · ${e.chief_complaint}` : ""} · no notes</span>
            </p>
          );
        }
        return (
          <div key={e.id} className="rp-enc">
            <div className="rp-enc-h">
              <b>{visitDate(e)}{where ? ` · ${where}` : ""}</b>
              <span className="rp-muted">{e.consulting_doctor ? `Doctor: ${e.consulting_doctor}` : ""}{e.is_migrated ? " · imported history" : ""}</span>
            </div>
            {e.chief_complaint && <div className="rp-enc-sub"><b>Chief complaint:</b> {e.chief_complaint}</div>}
            <VitalsTable rows={vit.rows} more={vit.more} />
            {encNotes.map((n: any) => <PrintedNote key={n.id} n={n} signatures={signatures} />)}
          </div>
        );
      })}

      <div className="rp-end">
        <span>End of {notesOnly ? docTitle.toLowerCase() : "record"} · {fullName} ({patient.mrn})</span>
        <span>{hospital} · printed {printed} · confidential</span>
      </div>
    </div>
  );
}

/** The doctors' notes of an admission: on the stay, or from a day before it (the visit admitted from), to a day after. */
function admissionNotes(all: any[], encounter: string | null, at: string | null): Set<any> {
  if (!encounter) return new Set();
  const t = (v: unknown) => new Date(String(v)).getTime();
  const DAY = 24 * 3600_000;
  const doctors = all.filter((n) => !isNursingNote(n));
  const onStay = doctors.filter((n) => String(n.encounter_id) === encounter);
  const start = at ? t(at) : Math.min(...onStay.map((n) => t(n.created_at)));
  if (!isFinite(start)) return new Set();
  return new Set(doctors.filter((n) => t(n.created_at) <= start + DAY
    && (String(n.encounter_id) === encounter ? t(n.created_at) >= start - DAY : t(n.created_at) >= start - DAY && t(n.created_at) <= start + 3600_000)));
}

function VitalsTable({ rows, more }: { rows: any[]; more: number }) {
  if (!rows.length) return <div className="rp-box rp-muted">Vital signs: none recorded on this visit.</div>;
  const cols = vitalColumns(rows);
  const sameDay = rows.every((r) => dayKey(r.recorded_at) === dayKey(rows[0].recorded_at));
  return (
    <div className="rp-box">
      <div className="rp-box-t">Vital signs{more ? ` · the last ${rows.length} of ${rows.length + more} readings (all on the vitals chart)` : ""}</div>
      <table className="rp-t">
        <thead>
          <tr>
            <th>{sameDay ? `Time, ${fmtDay(rows[0].recorded_at)}` : "Date and time"}</th>
            {cols.map((c) => <th key={c.key} style={{ textAlign: "center" }}>{c.label}{c.unit && <small>{c.unit}</small>}</th>)}
            <th>Taken by</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td style={{ whiteSpace: "nowrap" }}>{sameDay ? time(r.recorded_at) : fmt(r.recorded_at)}</td>
              {cols.map((c) => <td key={c.key} className="n">{c.get(r) || "–"}</td>)}
              <td>{r.recorded_by_name || ""}{r.corrected_at ? " (corrected)" : ""}{r.notes ? ` · ${r.notes}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NoteText({ text }: { text: string }) {
  return (
    <>
      {noteBlocks(text).map((b, i) =>
        b.kind === "table" ? (
          <table key={i} className="rp-t rp-in-t">
            {b.head && <thead><tr>{b.head.map((h, j) => <th key={j}>{h}</th>)}</tr></thead>}
            <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody>
          </table>
        ) : b.kind === "field" ? (
          <p key={i} className="rp-line"><b>{b.label}:</b>{b.text ? ` ${b.text}` : ""}</p>
        ) : b.text ? (
          <p key={i} className="rp-line">{b.text}</p>
        ) : (
          <div key={i} className="rp-gap" />
        ),
      )}
    </>
  );
}

function PrintedNote({ n, signatures }: { n: any; signatures: Record<string, string> }) {
  const soap = (["subjective", "objective", "assessment", "plan"] as const).filter((k) => tidy(n[k]));
  const sig = n.signed_at && n.signed_by ? signatures[String(n.signed_by)] : "";
  return (
    <div className="rp-note">
      <div className="rp-note-h">
        <b>{n.note_title || (String(n.note_type).toLowerCase() === "soap" ? "SOAP" : String(n.note_type || "clinical").replace(/_/g, " ").replace(/^\w/, (c: string) => c.toUpperCase())) + " note"}</b>
        {" · "}{isNursingNote(n) ? "Nursing" : "Doctor"}{n.care_setting ? `, ${n.care_setting}` : ""} · {fmt(n.created_at)}
        {n.author_name ? ` · ${n.author_name}` : ""}
      </div>
      {soap.map((k) => (
        <div key={k} className="rp-soap">
          <div className="l">{SOAP[k]}</div>
          <div className="r"><NoteText text={tidy(n[k])} /></div>
        </div>
      ))}
      {soap.length === 0 && n.content && <div style={{ padding: "6px 10px" }}><NoteText text={tidy(n.content)} /></div>}
      {(n.addenda ?? []).filter((a: any) => a.kind !== "original").map((a: any) => (
        <div key={a.id} className="rp-add">
          <b>Addendum</b>{a.author_name ? ` (${a.author_name}${a.created_at ? `, ${fmt(a.created_at)}` : ""})` : ""}: <NoteText text={tidy(a.content)} />
        </div>
      ))}
      <div className="rp-sign">
        {sig && <img className="rp-sig" src={sig} alt="Signature" />}
        <span>{n.signed_at ? `Signed${n.author_name ? ` by ${n.author_name}` : ""}, ${fmt(n.signed_at)}` : n.external_source ? "Imported note" : "Not signed"}</span>
      </div>
    </div>
  );
}

import { useEffect } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Printer } from "lucide-react";
import { api } from "@/lib/api-client";
import { cleanNoteText, isInpatientNote, isNursingNote, stayDates } from "@/lib/note-text";
import { visitDate } from "@/lib/visit-date";
import { brand } from "@/lib/identity";

/**
 * Full patient record, print-ready — for the legal / court requests the client
 * described: "you have to be able to print everything on that patient's record,
 * all his encounters... in a format that you print all of them off."
 *
 * Aggregates the existing patient endpoints (demographics, problems, every
 * encounter and its notes) into one plain document. Signed notes show the
 * signer's signature. Opened in its own tab from the patient chart.
 */

function age(dob?: string): string {
  if (!dob) return "—";
  const y = Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 24 * 3600 * 1000));
  return isNaN(y) ? "—" : `${y}y`;
}

const fmt = (v?: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

/** Note text for paper: cleaned, no trailing spaces, never more than one blank line in a row. */
const tidy = (s?: string | null) => cleanNoteText(s).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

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

  const loading = profileQ.isLoading || encQ.isLoading || notesQ.isLoading;
  // One block per visit: an imported day's OPD, billing, pharmacy and lab records are one visit.
  const encounters: any[] = encQ.data?.visits ?? [];
  const visitOf = new Map<string, string>();
  for (const v of encounters) for (const id of v.encounter_ids ?? []) visitOf.set(String(id), String(v.id));
  const notes: any[] = (notesQ.data?.notes ?? []).filter((n: any) =>
    (!onlyNote || String(n.id) === onlyNote)
    && (onlyEncounters.size === 0 || onlyEncounters.has(String(n.encounter_id)))
    && (kind !== "nursing" || isNursingNote(n))
    && (kind !== "doctor" || !isNursingNote(n))
    && (!setting || (setting === "inpatient") === isInpatientNote(n))
    && (!stay || n.stay?.key === stay));
  const which = setting === "inpatient" ? "Inpatient " : setting === "outpatient" ? "Outpatient " : "";
  const docTitle = !notesOnly ? "Confidential patient medical record"
    : onlyNote ? "Clinical note"
    : (which ? which + (kind === "nursing" ? "nurses' notes" : kind === "doctor" ? "doctors' notes" : "notes")
      : kind === "nursing" ? "Nurses' notes" : kind === "doctor" ? "Doctors' notes" : "Clinical notes") + (stay && notes[0]?.stay ? `, ${stayDates(notes[0].stay)}` : "");
  const signatures: Record<string, string> = notesQ.data?.signatures ?? {};
  const problems: any[] = problemsQ.data?.problems ?? [];

  const notesByEncounter = new Map<string, any[]>();
  for (const n of notes) {
    const k = visitOf.get(String(n.encounter_id)) ?? "none";
    (notesByEncounter.get(k) ?? notesByEncounter.set(k, []).get(k)!).push(n);
  }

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

  return (
    <div className="record-print">
      <style>{`
        .record-print { max-width: 900px; margin: 0 auto; padding: 32px; color: #0f172a;
          font-family: Georgia, "Times New Roman", serif; background: #fff; }
        .record-print h1 { font-size: 22px; margin: 0; }
        .record-print h2 { font-size: 15px; margin: 24px 0 8px; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; }
        .record-print h3 { font-size: 13px; margin: 0 0 4px; }
        .rp-head { display: flex; justify-content: space-between; align-items: flex-start;
          border-bottom: 2px solid #0f172a; padding-bottom: 12px; }
        .rp-muted { color: #475569; font-size: 12px; }
        .rp-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 24px; font-size: 13px; margin-top: 8px; }
        /* A visit may run across pages: holding it together pushed long visits
           to the next page and left most of a page blank. Only a heading is
           kept with what follows it. */
        .rp-enc { border-top: 2px solid #94a3b8; padding: 8px 0 2px; margin: 16px 0 0; }
        .rp-enc h3 { font-size: 13.5px; break-after: avoid; page-break-after: avoid; }
        .rp-enc-empty { display: flex; gap: 8px; font-size: 12px; color: #475569; border-top: 1px solid #e2e8f0; padding: 4px 0; margin: 0; }
        .rp-note { border-top: 1px dashed #cbd5e1; margin-top: 6px; padding-top: 6px; }
        .rp-note > .rp-muted { break-after: avoid; page-break-after: avoid; margin-bottom: 2px; }
        .rp-field { font-size: 13px; line-height: 1.45; margin: 1px 0; white-space: pre-line; orphans: 3; widows: 3; }
        @page { margin: 14mm 12mm; }
        .rp-label { font-weight: bold; }
        .rp-sig { max-height: 48px; border: 1px solid #e2e8f0; margin-top: 4px; }
        .no-print { }
        @media print { .no-print { display: none !important; } .record-print { padding: 0; } }
      `}</style>

      <button
        className="no-print"
        onClick={() => window.print()}
        style={{ position: "fixed", top: 16, right: 16, display: "inline-flex", gap: 6, alignItems: "center",
          padding: "8px 14px", border: "1px solid #0f172a", borderRadius: 6, background: "#0f172a", color: "#fff", cursor: "pointer" }}
      >
        <Printer className="h-4 w-4" /> Print
      </button>

      <div className="rp-head">
        <div>
          <h1>{brand("Royan Hospital")}</h1>
          <div className="rp-muted">{docTitle}</div>
        </div>
        <div className="rp-muted" style={{ textAlign: "right" }}>
          Printed {new Date().toLocaleString()}<br />
          {encounters.length} visit{encounters.length === 1 ? "" : "s"} · {notes.length} note{notes.length === 1 ? "" : "s"}
        </div>
      </div>

      <h2>Patient</h2>
      <div className="rp-grid">
        <div><span className="rp-label">Name:</span> {fullName || "—"}</div>
        <div><span className="rp-label">MRN:</span> {patient.mrn ?? "—"}{patient.card_number ? ` · Card number ${patient.card_number}` : ""}</div>
        <div><span className="rp-label">Age / Sex:</span> {age(patient.date_of_birth)} · {patient.gender ?? "—"}</div>
        <div><span className="rp-label">Date of birth:</span> {patient.date_of_birth ?? "—"}</div>
        <div><span className="rp-label">Phone:</span> {patient.phone ?? "—"}</div>
        <div><span className="rp-label">Blood group:</span> {patient.blood_group ?? "—"}</div>
      </div>

      {!notesOnly && problems.length > 0 && (
        <>
          <h2>Problem list</h2>
          <ul style={{ fontSize: 13, margin: 0, paddingLeft: 18 }}>
            {problems.map((p: any) => (
              <li key={p.id}>
                {p.description}{p.icd10_code ? ` [${p.icd10_code}]` : ""} — {p.status}
                {p.onset_date ? ` (onset ${p.onset_date})` : ""}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>{notesOnly ? docTitle : "Visits"}</h2>
      {notesOnly && notes.length === 0 && <p className="rp-muted">No notes match.</p>}
      {!notesOnly && encounters.length === 0 && <p className="rp-muted">No encounters on record.</p>}
      {[...encounters, ...[...notesByEncounter.keys()].filter((k) => !encounters.some((e: any) => String(e.id) === k)).map((k) => ({ id: k, orphan: true }))]
        .filter((e: any) => !notesOnly || (notesByEncounter.get(String(e.id)) ?? []).length > 0)
        .map((e: any) => {
        const encNotes = notesByEncounter.get(String(e.id)) ?? [];
        if (e.orphan) {
          return <div key={`o${e.id}`} className="rp-enc"><h3>{e.id === "none" ? "Notes not tied to a visit" : "Notes from an earlier visit"}</h3>{encNotes.map((n: any) => <PrintedNote key={n.id} n={n} signatures={signatures} />)}</div>;
        }
        const where = (e.departments?.length ? e.departments : [e.department]).filter(Boolean).join(", ");
        if (encNotes.length === 0) {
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
            <h3>
              {visitDate(e)}{where ? ` · ${where}` : ""}
              {e.is_migrated ? " · (imported history)" : ""}
            </h3>
            <div className="rp-muted">
              {e.chief_complaint ? `Chief complaint: ${e.chief_complaint}` : "No chief complaint recorded"}
              {e.consulting_doctor ? ` · Doctor: ${e.consulting_doctor}` : ""}
            </div>
            {encNotes.map((n: any) => <PrintedNote key={n.id} n={n} signatures={signatures} />)}
          </div>
        );
      })}

      <p className="rp-muted" style={{ marginTop: 24, borderTop: "1px solid #cbd5e1", paddingTop: 8 }}>
        End of {notesOnly ? docTitle.toLowerCase() : "record"} for {fullName} ({patient.mrn}). Generated by {brand("Royan Hospital")} on {new Date().toLocaleString()}.
      </p>
    </div>
  );
}

function PrintedNote({ n, signatures }: { n: any; signatures: Record<string, string> }) {
  const soap = (["subjective", "objective", "assessment", "plan"] as const).filter((k) => n[k]);
  return (
    <div className="rp-note">
      <div className="rp-muted">
        <b>{isNursingNote(n) ? "Nursing" : "Doctor"}{n.care_setting ? `, ${n.care_setting}` : ""}</b> · {(n.note_title || String(n.note_type || "clinical").replace(/_/g, " ") + " note")} · {fmt(n.created_at)}
        {n.author_name ? ` · ${n.author_name}` : ""}{n.signed_at ? " · signed" : n.external_source ? "" : " · unsigned"}
      </div>
      {soap.map((k) => (
        <div key={k} className="rp-field"><span className="rp-label">{k[0].toUpperCase()}: </span>{tidy(n[k])}</div>
      ))}
      {soap.length === 0 && n.content && <div className="rp-field">{tidy(n.content)}</div>}
      {(n.addenda ?? []).filter((a: any) => a.kind !== "original").map((a: any) => (
        <div key={a.id} className="rp-field" style={{ paddingLeft: 12, color: "#334155" }}>
          <span className="rp-label">Addendum</span>{a.author_name ? ` (${a.author_name})` : ""}: {tidy(a.content)}
        </div>
      ))}
      {n.signed_at && n.signed_by && signatures[String(n.signed_by)] && (
        <img className="rp-sig" src={signatures[String(n.signed_by)]} alt="Signature" />
      )}
    </div>
  );
}

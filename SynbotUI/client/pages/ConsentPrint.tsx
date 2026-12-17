import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { consentTitle } from "@/components/patient/ConsentDialog";
import { Letterhead, Loading, Message, Sheet, Toolbar } from "@/pages/HospitalInvoice";
import { normaliseBrand } from "@/components/reports/LetterheadSwitch";

/** The consent form to print and keep: one procedure, what was explained, and who signed (client, 16 Dec 2026). */
export default function ConsentPrint() {
  const { patientId, consentId } = useParams<{ patientId: string; consentId: string }>();
  const { data, isLoading, error } = useQuery({
    queryKey: ["consent-print", patientId, consentId],
    queryFn: () => api.hospital.consent.get(patientId!, consentId!),
  });
  if (isLoading) return <Loading />;
  if (error || !data) return <Message text="Couldn't load this consent form." />;
  const { consent: c, patient: p } = data;
  const name = [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(" ");
  const date = (d?: string | null, time = false) => (d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}) }) : "");
  const what = c.procedure_name || (c.consent_type === "other" ? c.other_type : c.type_label) || consentTitle(c);
  const forSelf = !c.signer_relationship || c.signer_relationship === "Patient";
  const who = forSelf ? "me" : "the patient";
  const row = (label: string, value: any) => (
    <div className="flex items-end gap-2 max-sm:flex-wrap max-sm:gap-y-0"><span className="w-40 shrink-0 text-gray-600">{label}</span><span className="min-h-[1.5rem] flex-1 border-b border-dotted border-gray-500 max-sm:basis-full px-1 font-medium">{value ?? ""}</span></div>
  );
  const told = (label: string, value: any) => (
    <div className="break-inside-avoid"><p className="font-semibold">{label}</p><p className="min-h-[2.5rem] whitespace-pre-wrap border-b border-dotted border-gray-400">{value ?? ""}</p></div>
  );
  const line = (label: string, under: string, image?: string | null) => (
    <div className="text-center"><div className="flex h-16 items-end justify-center border-b border-gray-700">{image && <img src={image} alt={label} className="max-h-16 object-contain" />}</div>
      <p className="mt-1 font-semibold">{label}</p><p className="min-h-[1.25rem] text-xs text-gray-600">{under}</p></div>
  );
  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <Toolbar label="Print consent form" />
      <Sheet>
        <Letterhead company={normaliseBrand(p.registered_entity)} />
        <h1 className="mb-4 text-center text-xl font-bold tracking-wide">{c.consented ? "CONSENT FORM" : "REFUSAL OF CONSENT"}</h1>
        <div className="space-y-4 text-sm">
          <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2 print:grid-cols-2">
            {row("Patient", name)}{row("Hospital no.", p.mrn)}
            {row("Date of birth", date(p.date_of_birth))}{row("Sex", p.gender ? p.gender[0].toUpperCase() + p.gender.slice(1) : "")}
          </div>
          <div className="space-y-1.5 rounded-md border-2 border-gray-700 p-3">
            {row("Consent for", c.consent_type === "other" ? c.other_type : c.type_label ?? consentTitle(c))}
            {c.procedure_name && row("Procedure", c.procedure_name)}
            {c.procedure_site && row("Site / side", c.procedure_site)}
            {row("Explained by", c.explained_by)}
          </div>
          {c.benefits && told("Why it is being done (benefits)", c.benefits)}
          {c.risks_explained && told("Risks and possible complications", c.risks_explained)}
          {c.alternatives && told("Alternatives", c.alternatives)}
          {c.notes && told("Notes", c.notes)}
          <p className="leading-relaxed">
            {c.consented
              ? <>The above has been explained to me in a language I understand: what it is, why it is being done, its risks and the alternatives. I have been able to ask questions, and they were answered. <b>I agree that the following may be done for {who}: {what}.</b> I understand that this consent is for what is named on this form only, and that I can withdraw it at any time before it begins.</>
              : <>The above has been explained to me in a language I understand: what it is, why it is advised, its risks, the alternatives, and what may happen without it. I have been able to ask questions, and they were answered. <b>I do not agree to the following being done for {who}: {what}.</b> I understand that I can change my mind and ask for it later.</>}
          </p>
          <div className="grid grid-cols-3 gap-6 pt-6">
            {line(forSelf ? "Patient" : c.signer_relationship, [c.signed_by_name ?? (forSelf ? name : ""), date(c.signed_at, true)].filter(Boolean).join(" · "), c.signature)}
            {line("Explained by", c.explained_by ?? "")}
            {line("Witness", c.witness_name ?? "")}
          </div>
          <p className="pt-4 text-xs text-gray-500">Recorded {date(c.signed_at, true)}{c.captured_by_name ? ` by ${c.captured_by_name}` : ""} · Consent no. {c.id}</p>
        </div>
      </Sheet>
    </div>
  );
}

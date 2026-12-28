import { Mrn } from "@/components/shared/Mrn";
import { DepartmentHistory } from "@/components/shared/DepartmentHistory";
import { SpecialistClinicDashboard } from "@/components/clinics/SpecialistClinicDashboard";
import { ClinicForm, ClinicTemplatesTab } from "@/components/clinics/ClinicTemplates";
import { useState, useRef } from "react";
import { motionTransitions } from "@/lib/motion";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  Stethoscope,
  Plus,
  RefreshCw,
  Save,
  ChevronRight,
  BookOpen,
  FileText,
  Layers,
  CheckCircle2,
  Edit3,
  History,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { AlertBanner } from "@/components/AlertBanner";
import { api } from "@/lib/api-client";
import { RecordDetailPanel } from "@/components/patient/RecordDetailPanel";


const SPECIALTIES = [
  "cardiology","ent","ophthalmology","dermatology","orthopaedics",
  "neurology","gastroenterology","urology","pulmonology","endocrinology",
  "psychiatry","paediatrics","oncology","dentistry","general",
];

const SPECIALTY_LABELS: Record<string, string> = {
  cardiology: "Cardiology", ent: "ENT", ophthalmology: "Ophthalmology",
  dermatology: "Dermatology", orthopaedics: "Orthopaedics", neurology: "Neurology",
  gastroenterology: "Gastroenterology", urology: "Urology", pulmonology: "Pulmonology",
  endocrinology: "Endocrinology", psychiatry: "Psychiatry", paediatrics: "Paediatrics",
  oncology: "Oncology", dentistry: "Dentistry", general: "General",
};

const SPECIALTY_COLORS: Record<string, string> = {
  cardiology: "bg-red-50 text-red-700 border-red-200",
  ent: "bg-orange-50 text-orange-700 border-orange-200",
  ophthalmology: "bg-yellow-50 text-yellow-700 border-yellow-200",
  dermatology: "bg-lime-50 text-lime-700 border-lime-200",
  orthopaedics: "bg-green-50 text-green-700 border-green-200",
  neurology: "bg-teal-50 text-teal-700 border-teal-200",
  gastroenterology: "bg-cyan-50 text-cyan-700 border-cyan-200",
  urology: "bg-blue-50 text-blue-700 border-blue-200",
  pulmonology: "bg-indigo-50 text-indigo-700 border-indigo-200",
  endocrinology: "bg-violet-50 text-violet-700 border-violet-200",
  psychiatry: "bg-purple-50 text-purple-700 border-purple-200",
  paediatrics: "bg-pink-50 text-pink-700 border-pink-200",
  oncology: "bg-rose-50 text-rose-700 border-rose-200",
  dentistry: "bg-amber-50 text-amber-700 border-amber-200",
  general: "bg-gray-50 text-gray-700 border-gray-200",
};

type AppTab = "clinic" | "history" | "templates" | "notes" | "write";

// ── Note writer ───────────────────────────────────────────────────────────
function NoteWriter({
  template,
  onClose,
  onSaved,
}: {
  template: any;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();

  const [patientQuery,    setPatientQuery]    = useState("");
  const [debouncedQuery,  setDebouncedQuery]  = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  const [selectedPatient, setSelectedPatient] = useState<any | null>(null);
  const [encounterId,     setEncounterId]     = useState("none");
  const [icd10,           setIcd10]           = useState("");
  const [noteData,        setNoteData]        = useState<Record<string, any>>({});

  function handleQueryChange(val: string) {
    setPatientQuery(val);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setDebouncedQuery(val), 400);
  }

  const { data: searchData, isFetching: searching } = useQuery({
    queryKey: ["specialist-patient-search", debouncedQuery],
    queryFn: () => api.hospital.patients.search(debouncedQuery),
    enabled: !selectedPatient && debouncedQuery.length >= 2,
  });
  const searchResults: any[] = Array.isArray(searchData) ? searchData : (searchData?.patients ?? []);

  const { data: encountersData } = useQuery({
    queryKey: ["specialist-encounters", selectedPatient?.id],
    queryFn: () => api.hospital.queue.list({ patient_id: Number(selectedPatient.id), active_only: true }),
    enabled: !!selectedPatient,
  });
  const activeEncounters: any[] = encountersData?.encounters ?? [];

  const submitMut = useMutation({
    mutationFn: () => api.specialist.submitNote({
      patient_id:   Number(selectedPatient.id),
      encounter_id: encounterId !== "none" ? Number(encounterId) : undefined,
      template_id:  template.id,
      specialty:    template.specialty,
      note_data:    noteData,
      icd10_codes:  icd10 ? icd10.split(",").map(s => s.trim()).filter(Boolean) : undefined,
      assessment:   noteData.assessment ?? noteData.diagnosis,
      plan:         noteData.plan ?? noteData.treatment_and_medications,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["specialist-notes"] });
      toast({ title: "Note saved", description: `${template.template_name} note recorded.` });
      onSaved();
    },
    onError: (e: any) => toast({ variant: "destructive", title: "Save failed", description: e?.message }),
  });

  const setField = (key: string, val: any) => setNoteData(prev => ({ ...prev, [key]: val }));

  const fields: any[] = template.fields ?? [];
  const missing = fields.filter((f: any) => f.required && f.type !== "section" && (noteData[f.key] === undefined || noteData[f.key] === "")).map((f: any) => f.label);
  const codes = icd10.split(",").map(s => s.trim()).filter(Boolean);
  const flipCode = (c: string) => setIcd10((codes.includes(c) ? codes.filter(x => x !== c) : [...codes, c]).join(", "));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 pb-2 border-b">
        <span className="text-sm font-medium">{template.template_name}</span>
        {template.about && <span className="text-xs text-muted-foreground">· {template.about}</span>}
        {template.follow_up_weeks ? <Badge variant="outline" className="ml-auto text-xs">Usual follow-up {template.follow_up_weeks} wk</Badge> : null}
      </div>

      <div className="space-y-2">
        <Label className="text-xs">Patient *</Label>
        {!selectedPatient ? (
          <>
            <Input placeholder="Search patient by name, phone, or HMO ID…" value={patientQuery}
              onChange={e => handleQueryChange(e.target.value)} className="h-9" />
            {searching && <p className="text-xs text-muted-foreground">Searching…</p>}
            {searchResults.length > 0 && (
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {searchResults.map((p: any) => (
                  <button key={p.id} type="button"
                    className="w-full text-left rounded-md border px-3 py-2 text-xs hover:bg-muted/40 transition-colors"
                    onClick={() => { setSelectedPatient(p); setEncounterId("none"); }}>
                    <p className="font-medium text-sm">{p.first_name} {p.middle_name} {p.last_name}</p>
                    <p className="text-muted-foreground">MRN: <Mrn v={p.mrn} /> · {p.gender ?? "—"} · {p.phone ?? "—"}</p>
                  </button>
                ))}
              </div>
            )}
            {debouncedQuery.length >= 2 && !searching && searchResults.length === 0 && (
              <p className="text-xs text-muted-foreground">No patients found.</p>
            )}
          </>
        ) : (
          <div className="rounded-md border border-primary/40 bg-primary/5 px-3 py-2 flex items-center justify-between">
            <div>
              <p className="text-sm font-medium">{selectedPatient.first_name} {selectedPatient.middle_name} {selectedPatient.last_name}</p>
              <p className="text-xs text-muted-foreground font-mono"><Mrn v={selectedPatient.mrn} /></p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => { setSelectedPatient(null); setEncounterId("none"); }}>Change</Button>
          </div>
        )}
      </div>

      {selectedPatient && (
        <div>
          <Label className="text-xs">Active Encounter (optional)</Label>
          <Select value={encounterId} onValueChange={setEncounterId}>
            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None</SelectItem>
              {activeEncounters.map((enc: any) => (
                <SelectItem key={enc.id} value={String(enc.id)}>
                  {enc.queue_number ?? `Encounter #${enc.id}`} — {enc.department ?? "—"} ({enc.status?.replace(/_/g, " ")})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div>
        <Label className="text-xs">ICD-10 Codes (comma-separated)</Label>
        <Input value={icd10} onChange={e => setIcd10(e.target.value)} className="h-9" placeholder="I10, J45.0" />
        {template.diagnoses?.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {(template.diagnoses as { code: string; label: string }[]).map(d => (
              <Button key={`${d.code}-${d.label}`} type="button" size="sm" variant={codes.includes(d.code) ? "default" : "outline"} className="h-7 px-2 text-xs"
                title={d.code} onClick={() => d.code && flipCode(d.code)}>{d.label}{d.code ? ` (${d.code})` : ""}</Button>
            ))}
          </div>
        )}
      </div>

      <div className="max-h-[60vh] overflow-y-auto pr-1">
        <ClinicForm fields={fields} data={noteData} onChange={setField} />
      </div>
      {missing.length > 0 && <p className="text-xs text-destructive">Still to fill in: {missing.join(", ")}</p>}

      {template.default_order_sets?.length > 0 && (
        <div className="rounded-lg bg-muted/50 p-3">
          <p className="text-xs font-medium text-muted-foreground mb-1.5">Usual tests and scans for this clinic (order them from the consultation)</p>
          <div className="flex flex-wrap gap-1.5">
            {(template.default_order_sets as string[]).map(o => (
              <Badge key={o} variant="secondary" className="text-xs">{o}</Badge>
            ))}
          </div>
        </div>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
        <Button
          size="sm"
          onClick={() => submitMut.mutate()}
          disabled={submitMut.isPending || !selectedPatient || missing.length > 0}
        >
          <Save className="h-3.5 w-3.5 mr-1.5" />
          {submitMut.isPending ? "Saving…" : "Save Note"}
        </Button>
      </div>
    </div>
  );
}

// ── Notes list tab ────────────────────────────────────────────────────────
function NotesTab() {
  const [filterSpec, setFilterSpec] = useState("all");
  const [viewNote,   setViewNote]   = useState<any>(null);

  const { data, isFetching, refetch } = useQuery({
    queryKey: ["specialist-notes", filterSpec],
    queryFn:  () => api.specialist.listNotes({ specialty: filterSpec !== "all" ? filterSpec : undefined }),
  });
  const notes = data?.notes ?? [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Select value={filterSpec} onValueChange={setFilterSpec}>
          <SelectTrigger className="h-8 w-44 text-sm"><SelectValue placeholder="Specialty" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All specialties</SelectItem>
            {SPECIALTIES.map(s => (
              <SelectItem key={s} value={s} className="capitalize">{SPECIALTY_LABELS[s]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching}>
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/40 border-b">
              {["ID","Patient","Encounter","Specialty","Assessment","By","Date",""].map(h => (
                <th key={h} className="px-4 py-2.5 text-left font-medium text-muted-foreground text-xs">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {notes.length === 0 && !isFetching && (
              <tr><td colSpan={8} className="text-center py-10 text-muted-foreground text-sm">No notes found.</td></tr>
            )}
            {notes.map((n: any) => (
              /* The whole row opens the note. A lone chevron button at the far
                 right was the only affordance, so the obvious click target —
                 the note itself — did nothing. */
              <tr
                key={n.id}
                onClick={() => setViewNote(n)}
                className="cursor-pointer border-b transition-colors hover:bg-muted/40"
              >
                <td className="px-4 py-2.5 text-xs text-muted-foreground">#{n.id}</td>
                <td className="px-4 py-2.5">{n.patient_id}</td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">{n.encounter_id ?? "—"}</td>
                <td className="px-4 py-2.5">
                  <Badge variant="outline" className={`text-xs ${SPECIALTY_COLORS[n.specialty] ?? ""}`}>
                    {SPECIALTY_LABELS[n.specialty] ?? n.specialty}
                  </Badge>
                </td>
                <td className="px-4 py-2.5 max-w-[200px] truncate text-xs">{n.assessment ?? "—"}</td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">{n.noted_by}</td>
                <td className="px-4 py-2.5 text-xs text-muted-foreground">
                  {n.noted_at ? new Date(n.noted_at).toLocaleDateString() : "—"}
                </td>
                <td className="px-4 py-2.5 text-muted-foreground">
                  <ChevronRight className="h-3.5 w-3.5" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Note detail — a workspace panel, matching every other clinical record
          in the app. The centred dialog it replaced squeezed the assessment and
          plan into a narrow column and rendered note_data as a grid of tiny
          boxes. */}
      <RecordDetailPanel
        detail={viewNote ? {
          title: `${SPECIALTY_LABELS[viewNote.specialty] ?? viewNote.specialty} note`,
          subtitle: viewNote.noted_at ? new Date(viewNote.noted_at).toLocaleString("en-NG") : undefined,
          icon: Stethoscope,
          badges: [
            { label: `#${viewNote.id}`, tone: "default" as const },
            ...(viewNote.icd10_codes ?? []).map((c: string) => ({ label: c, tone: "info" as const })),
          ],
          rows: [
            ["Patient", viewNote.patient_id],
            ["Encounter", viewNote.encounter_id ?? "—"],
            ["Noted by", viewNote.noted_by],
          ],
          blocks: [
            { label: "Assessment", text: viewNote.assessment },
            { label: "Plan", text: viewNote.plan },
          ],
          sections: viewNote.note_data && Object.keys(viewNote.note_data).length > 0
            ? [{
                label: "Full note",
                rows: Object.entries(viewNote.note_data)
                  .filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false)
                  .map(([k, v]): [string, any] => [
                    k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
                    String(v),
                  ]),
              }]
            : undefined,
        } : null}
        onClose={() => setViewNote(null)}
      />
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────
export default function SpecialistClinics() {

  const [tab,           setTab]          = useState<AppTab>("clinic");
  const [activeTemplate, setActiveTemplate] = useState<any>(null);

  const handleWriteDone = () => {
    setActiveTemplate(null);
    setTab("notes");
  };

  const tabs: { key: AppTab; label: string; icon: React.ElementType }[] = [
    { key: "clinic",    label: "Clinic dashboard & queue", icon: Stethoscope },
    { key: "history",   label: "History",                  icon: History },
    { key: "templates", label: "Clinic templates",         icon: Layers },
    { key: "notes",     label: "Clinic notes",             icon: FileText },
  ];

  return (
    <motion.div {...motionTransitions.fadeInUp} className="space-y-4 p-4 md:p-6">
      <AlertBanner />

      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Specialist Clinics</h1>
          <p className="text-sm text-muted-foreground">Everybody in a clinic on one list, or one clinic at a time. They are on the OPD queue too.</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {tabs.map(t => {
          const Icon = t.icon;
          return (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === t.key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80"
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {tab === "templates" && (
        <ClinicTemplatesTab onWrite={(tmpl) => { setActiveTemplate(tmpl); setTab("write" as AppTab); }} />
      )}

      {(tab as string) === "write" && activeTemplate && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Stethoscope className="h-4 w-4 text-muted-foreground" />
              New Specialist Note
            </CardTitle>
          </CardHeader>
          <CardContent>
            <NoteWriter
              template={activeTemplate}
              onClose={() => setTab("templates")}
              onSaved={handleWriteDone}
            />
          </CardContent>
        </Card>
      )}

      {/* Item 3.4 (revised): the clinic's own dashboard, metrics and queue */}
      {tab === "clinic" && <SpecialistClinicDashboard />}
      {tab === "history" && <DepartmentHistory dept="clinics" />}
      {tab === "notes" && <NotesTab />}
    </motion.div>
  );
}

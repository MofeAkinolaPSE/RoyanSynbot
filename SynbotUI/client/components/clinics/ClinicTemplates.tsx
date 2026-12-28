/**
 * Specialist Clinics > Clinic templates (28 Dec 2026). A clinic template is what a specialist clinic's note asks:
 * sections of fields, the usual tests and scans, the common diagnoses and the follow-up. Add one from Roy's library
 * (22 specialties), copy one you have, or start blank; then rename it and change anything: drag fields, change a field's
 * kind, choices, unit and normal range, bring in a whole section from another template, and preview the form.
 * The server checks every template (services/clinic_templates.py); changing one needs admin, management or doctor.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Reorder, useDragControls } from "framer-motion";
import {
  ArrowDown, ArrowLeft, ArrowUp, BookOpen, ChevronDown, Copy, Edit3, Eye, GripVertical, Loader2, Plus, RotateCcw, Search, Trash2, Undo2, X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/components/AuthProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, type ClinicField, type ClinicLibraryItem, type ClinicTemplate } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export const FIELD_KINDS: { type: ClinicField["type"]; label: string }[] = [
  { type: "text", label: "Short text" }, { type: "textarea", label: "Paragraph" }, { type: "number", label: "Number" },
  { type: "yes_no", label: "Yes / no" }, { type: "choice", label: "One of a list" }, { type: "multi", label: "Any of a list" },
  { type: "date", label: "Date" }, { type: "scale", label: "Scale 0-10" }, { type: "side", label: "Right / left" },
  { type: "section", label: "Section heading" },
];
const KIND_LABEL = Object.fromEntries(FIELD_KINDS.map((k) => [k.type, k.label]));
const SIDES = ["Right", "Left", "Both", "Neither"];
const kindOf = (t: string): ClinicField["type"] => (t === "boolean" ? "yes_no" : t === "select" ? "choice" : (t as ClinicField["type"]));

export function slugKey(label: string) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "field";
}

/** Is a number outside the field's normal range? */
export function outOfRange(f: ClinicField, v: unknown): "low" | "high" | null {
  if (v === "" || v == null || Number.isNaN(Number(v))) return null;
  const n = Number(v);
  if (f.normal_low != null && n < f.normal_low) return "low";
  if (f.normal_high != null && n > f.normal_high) return "high";
  return null;
}

/** The template's fields grouped under their section headings (fields before the first heading have none). */
export function sectionsOf(fields: ClinicField[]): { title: string; fields: ClinicField[] }[] {
  const out: { title: string; fields: ClinicField[] }[] = [];
  for (const f of fields) {
    if (kindOf(f.type) === "section") out.push({ title: f.label, fields: [] });
    else (out[out.length - 1] ?? (out.push({ title: "", fields: [] }), out[0])).fields.push(f);
  }
  return out.filter((s) => s.fields.length);
}

/** One field of a clinic note, of any kind. */
export function ClinicFieldInput({ field, value, onChange }: { field: ClinicField; value: any; onChange: (key: string, v: any) => void }) {
  const kind = kindOf(field.type);
  const label = (
    <Label className="mb-1 block text-xs">
      {field.label}{field.unit ? ` (${field.unit})` : ""}{field.required ? " *" : ""}
      {field.normal_low != null || field.normal_high != null ? (
        <span className="ml-1 font-normal text-muted-foreground">normal {field.normal_low ?? "…"}–{field.normal_high ?? "…"}</span>
      ) : null}
    </Label>
  );
  const help = field.help ? <p className="mt-0.5 text-xs text-muted-foreground">{field.help}</p> : null;
  if (kind === "textarea") return <div>{label}<Textarea value={value ?? ""} onChange={(e) => onChange(field.key, e.target.value)} className="min-h-[64px] text-sm" />{help}</div>;
  if (kind === "yes_no") {
    return (
      <div className="flex items-center gap-3">
        <Label className="flex-1 text-xs">{field.label}{field.required ? " *" : ""}</Label>
        {["Yes", "No"].map((o) => {
          const on = (o === "Yes" && value === true) || (o === "No" && value === "No");
          return <Button key={o} type="button" size="sm" variant={on ? "default" : "outline"} className="h-7 px-3"
            onClick={() => onChange(field.key, on ? undefined : o === "Yes" ? true : "No")}>{o}</Button>;
        })}
      </div>
    );
  }
  if (kind === "choice" || kind === "side") {
    const opts = kind === "side" ? SIDES : field.options ?? [];
    return (
      <div>{label}
        <div className="flex flex-wrap gap-1.5">
          {opts.map((o) => <Button key={o} type="button" size="sm" variant={value === o ? "default" : "outline"} className="h-7 px-2.5 text-xs"
            onClick={() => onChange(field.key, value === o ? undefined : o)}>{o}</Button>)}
        </div>{help}
      </div>
    );
  }
  if (kind === "multi") {
    const picked: string[] = value ? String(value).split(", ").filter(Boolean) : [];
    const flip = (o: string) => { const n = picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o]; onChange(field.key, n.length ? n.join(", ") : undefined); };
    return (
      <div>{label}
        <div className="flex flex-wrap gap-1.5">
          {(field.options ?? []).map((o) => <Button key={o} type="button" size="sm" variant={picked.includes(o) ? "default" : "outline"} className="h-7 px-2.5 text-xs" onClick={() => flip(o)}>{o}</Button>)}
        </div>{help}
      </div>
    );
  }
  if (kind === "scale") {
    return (
      <div>{label}
        <div className="flex flex-wrap gap-1">
          {Array.from({ length: 11 }, (_, i) => i).map((i) => <Button key={i} type="button" size="sm" variant={value === i ? "default" : "outline"} className="h-7 w-8 px-0 text-xs"
            onClick={() => onChange(field.key, value === i ? undefined : i)}>{i}</Button>)}
        </div>{help}
      </div>
    );
  }
  const flag = kind === "number" ? outOfRange(field, value) : null;
  return (
    <div>{label}
      <div className="flex items-center gap-2">
        <Input type={kind === "number" ? "number" : kind === "date" ? "date" : "text"} value={value ?? ""} className={cn("h-9 text-sm", flag && "border-destructive text-destructive")}
          onChange={(e) => onChange(field.key, kind === "number" ? (e.target.value === "" ? undefined : Number(e.target.value)) : e.target.value)} />
        {flag && <Badge variant="destructive" className="shrink-0 text-xs">{flag === "high" ? "H" : "L"}</Badge>}
      </div>{help}
    </div>
  );
}

/** The note form: the template's sections, each a group of fields. */
export function ClinicForm({ fields, data, onChange }: { fields: ClinicField[]; data: Record<string, any>; onChange: (key: string, v: any) => void }) {
  return (
    <div className="space-y-4">
      {sectionsOf(fields).map((s, i) => (
        <div key={`${s.title}-${i}`} className="space-y-3">
          {s.title && <p className="border-b border-border pb-1 text-sm font-semibold text-foreground">{s.title}</p>}
          <div className="grid gap-3 md:grid-cols-2">
            {s.fields.map((f) => (
              <div key={f.key} className={kindOf(f.type) === "textarea" || kindOf(f.type) === "multi" ? "md:col-span-2" : ""}>
                <ClinicFieldInput field={f} value={data[f.key]} onChange={onChange} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const useCanDesign = () => {
  const { roles } = useAuth();
  return ["admin", "management", "doctor"].some((r) => roles.includes(r));
};

/** The hospital's clinic templates: write a note with one, or add, change, copy and delete them. */
export function ClinicTemplatesTab({ onWrite }: { onWrite: (t: ClinicTemplate) => void }) {
  const canDesign = useCanDesign();
  const { data, isLoading, error } = useQuery({ queryKey: ["specialist-templates", "all"], queryFn: () => api.specialist.listTemplates() });
  const templates: ClinicTemplate[] = data?.templates ?? [];
  const [editing, setEditing] = useState<ClinicTemplate | null>(null);
  const [adding, setAdding] = useState(false);
  const [term, setTerm] = useState("");
  if (editing) return <TemplateDesigner template={editing} templates={templates} onClose={() => setEditing(null)} onSaved={setEditing} />;
  const t = term.trim().toLowerCase();
  const shown = templates.filter((x) => !t || [x.template_name, x.about, x.specialty].some((v) => (v || "").toLowerCase().includes(t)));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 pl-8" placeholder="Find a clinic template" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
        {canDesign && <Button size="sm" className="ml-auto gap-1" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add a clinic template</Button>}
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p className="text-sm text-destructive">The templates could not be loaded. {(error as any)?.message ?? ""}</p>}
      {!isLoading && !templates.length && (
        <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          No clinic templates yet. {canDesign ? "Add one from Roy's library of 22 specialties, or start blank." : "A doctor or an administrator adds them."}
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((x) => {
          const n = x.fields.filter((f) => kindOf(f.type) !== "section").length;
          return (
            <div key={x.id} className="flex flex-col rounded-lg border border-border bg-card p-4 shadow-sm">
              <p className="font-semibold text-foreground">{x.template_name}</p>
              {x.about && <p className="mt-0.5 text-xs text-muted-foreground">{x.about}</p>}
              <p className="mt-2 text-xs text-muted-foreground">{n} fields · {sectionsOf(x.fields).filter((s) => s.title).length} sections · {x.diagnoses?.length ?? 0} diagnoses{x.follow_up_weeks ? ` · follow-up ${x.follow_up_weeks} wk` : ""}</p>
              {x.default_order_sets?.length > 0 && <p className="mt-1 truncate text-xs text-muted-foreground">Orders: {x.default_order_sets.join(" · ")}</p>}
              <div className="mt-3 flex flex-wrap gap-2 pt-1">
                <Button size="sm" onClick={() => onWrite(x)}><Edit3 className="mr-1.5 h-3.5 w-3.5" /> Write note</Button>
                {canDesign && <Button size="sm" variant="outline" onClick={() => setEditing(x)}>Change template</Button>}
              </div>
            </div>
          );
        })}
      </div>
      <AddTemplateDialog open={adding} onClose={() => setAdding(false)} templates={templates} onAdded={(x) => { setAdding(false); setEditing(x); }} />
    </div>
  );
}

function AddTemplateDialog({ open, onClose, templates, onAdded }: {
  open: boolean; onClose: () => void; templates: ClinicTemplate[]; onAdded: (t: ClinicTemplate) => void;
}) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["specialist-library"], queryFn: () => api.specialist.library(), enabled: open, staleTime: 600_000 });
  const library: ClinicLibraryItem[] = data?.library ?? [];
  const [from, setFrom] = useState<string>("");        // "lib:urology", "copy:<id>" or "blank"
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setFrom(""); setName(""); } }, [open]);
  const pick = (v: string, n: string) => { setFrom(v); setName(n); };
  const add = async () => {
    setBusy(true);
    try {
      const nm = name.trim();
      const out = from.startsWith("lib:") ? await api.specialist.fromLibrary(from.slice(4), nm)
        : from.startsWith("copy:") ? await api.specialist.copyTemplate(from.slice(5), nm)
        : await api.specialist.createTemplate({ template_name: nm, fields: [{ label: "History", type: "section" }, { label: "Presenting complaint", type: "textarea" }, { label: "Assessment and plan", type: "section" }, { label: "Diagnosis", type: "textarea" }, { label: "Plan", type: "textarea" }] });
      qc.invalidateQueries({ queryKey: ["specialist-templates"] });
      toast.success(`${nm} added`, { description: "Change anything, then save." });
      onAdded(out.template);
    } catch (e: any) { toast.error("Not added", { description: e?.message || "Try again." }); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Add a clinic template</DialogTitle>
          <DialogDescription>Start from Roy's library, from one of yours, or blank. You can rename it and change every field afterwards.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
          <p className="text-xs font-medium text-muted-foreground">Roy's library</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {library.map((t) => {
              const have = templates.some((x) => x.source === t.key);
              return (
                <button key={t.key} type="button" onClick={() => pick(`lib:${t.key}`, have ? `${t.name} (2)` : t.name)}
                  className={cn("rounded-lg border p-3 text-left transition hover:border-primary/50", from === `lib:${t.key}` ? "border-primary bg-primary/5" : "border-border")}>
                  <span className="flex items-center gap-2 text-sm font-medium text-foreground"><BookOpen className="h-3.5 w-3.5 text-muted-foreground" />{t.name}{have && <Badge variant="secondary" className="text-xs">added</Badge>}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{t.about}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">{t.fields.filter((f) => f.type !== "section").length} fields · {t.diagnoses.length} diagnoses</span>
                </button>
              );
            })}
          </div>
          {templates.length > 0 && (
            <>
              <p className="text-xs font-medium text-muted-foreground">A copy of one of yours</p>
              <div className="flex flex-wrap gap-1.5">
                {templates.map((t) => <Button key={t.id} size="sm" variant={from === `copy:${t.id}` ? "default" : "outline"} className="h-8 gap-1"
                  onClick={() => pick(`copy:${t.id}`, `${t.template_name} (copy)`)}><Copy className="h-3.5 w-3.5" /> {t.template_name}</Button>)}
              </div>
            </>
          )}
          <Button size="sm" variant={from === "blank" ? "default" : "outline"} className="h-8" onClick={() => pick("blank", "")}>Blank template</Button>
        </div>
        {from && (
          <div className="space-y-1"><Label htmlFor="ct-name">Name</Label>
            <Input id="ct-name" value={name} maxLength={80} placeholder="e.g. Stone clinic" onChange={(e) => setName(e.target.value)} /></div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!from || name.trim().length < 3 || busy} onClick={add}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Add template</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Draft = Pick<ClinicTemplate, "template_name" | "about" | "fields" | "default_order_sets" | "diagnoses" | "follow_up_weeks">;
type Row = ClinicField & { _id: string };
const rid = () => Math.random().toString(36).slice(2, 10);

/** Change one template: its name and what it is for, its fields, its tests and scans, its diagnoses and follow-up. */
export function TemplateDesigner({ template, templates, onClose, onSaved }: {
  template: ClinicTemplate; templates: ClinicTemplate[]; onClose: () => void; onSaved: (t: ClinicTemplate) => void;
}) {
  const qc = useQueryClient();
  const start = (t: ClinicTemplate): Draft => ({ template_name: t.template_name, about: t.about ?? "", fields: t.fields.map((f) => ({ ...f, type: kindOf(f.type) })),
    default_order_sets: t.default_order_sets ?? [], diagnoses: t.diagnoses ?? [], follow_up_weeks: t.follow_up_weeks ?? null });
  const [d, setD] = useState<Draft>(() => start(template));
  const [rows, setRows] = useState<Row[]>(() => template.fields.map((f) => ({ ...f, type: kindOf(f.type), _id: rid() })));
  const [open, setOpen] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [sample, setSample] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [order, setOrder] = useState("");
  const [dx, setDx] = useState({ code: "", label: "" });
  const [borrowFrom, setBorrowFrom] = useState("");
  const { data: libData } = useQuery({ queryKey: ["specialist-library"], queryFn: () => api.specialist.library(), staleTime: 600_000 });
  const library: ClinicLibraryItem[] = libData?.library ?? [];

  const current: ClinicField[] = rows.map(({ _id, ...f }) => f);
  const savedJson = JSON.stringify(start(template));
  const changed = JSON.stringify({ ...d, fields: current }) !== savedJson;
  const problem = useMemo(() => {
    if (d.template_name.trim().length < 3) return "A template needs a name of at least 3 letters.";
    if (!current.some((f) => f.type !== "section")) return "A template needs at least one field to fill in.";
    const bad = current.find((f) => !f.label.trim()) ?? current.find((f) => (f.type === "choice" || f.type === "multi") && !(f.options ?? []).length);
    if (bad) return bad.label.trim() ? `${bad.label}: add the choices.` : "Every field needs a name.";
    const range = current.find((f) => f.normal_low != null && f.normal_high != null && f.normal_low > f.normal_high);
    return range ? `${range.label}: the normal range's low is above its high.` : "";
  }, [d.template_name, current]);

  const setRow = (id: string, patch: Partial<ClinicField>) => setRows((r) => r.map((x) => (x._id === id ? { ...x, ...patch } : x)));
  const move = (i: number, by: number) => setRows((r) => { const n = [...r]; const j = i + by; if (j < 0 || j >= n.length) return r; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const addField = (type: ClinicField["type"]) => {
    const label = type === "section" ? "New section" : "New field";
    const row: Row = { _id: rid(), key: `${slugKey(label)}_${rid().slice(0, 4)}`, label, type, ...(type === "choice" || type === "multi" ? { options: ["Option 1", "Option 2"] } : {}) };
    setRows((r) => [...r, row]); setOpen(row._id);
  };
  const borrowable = useMemo(() => {
    const src = borrowFrom.startsWith("lib:") ? library.find((t) => t.key === borrowFrom.slice(4))?.fields
      : templates.find((t) => t.id === borrowFrom.slice(5))?.fields;
    return src ? sectionsOf(src).filter((s) => s.title) : [];
  }, [borrowFrom, library, templates]);
  const borrow = (s: { title: string; fields: ClinicField[] }) => {
    const have = new Set(rows.map((r) => r.key));
    const fresh = (f: ClinicField): Row => ({ ...f, type: kindOf(f.type), key: have.has(f.key) ? `${f.key}_${rid().slice(0, 4)}` : f.key, _id: rid() });
    setRows((r) => [...r, fresh({ key: `sec_${slugKey(s.title)}`, label: s.title, type: "section" }), ...s.fields.map(fresh)]);
    toast.success(`${s.title} added`, { description: `${s.fields.length} fields at the end of the template.` });
  };

  const done = (t: ClinicTemplate, msg: string) => {
    qc.invalidateQueries({ queryKey: ["specialist-templates"] });
    setD(start(t)); setRows(t.fields.map((f) => ({ ...f, type: kindOf(f.type), _id: rid() }))); onSaved(t); toast.success(msg);
  };
  const run = async (fn: () => Promise<any>, msg: string, after?: (t: any) => void) => {
    setBusy(true);
    try { const out = await fn(); if (after) after(out); else done(out.template, msg); }
    catch (e: any) { toast.error("Not done", { description: e?.message || "Try again." }); }
    finally { setBusy(false); }
  };
  const save = () => run(() => api.specialist.updateTemplate(template.id, { ...d, fields: current }), "Template saved");
  const reset = () => window.confirm(`Put ${template.template_name} back to Roy's library version? Your name for it stays.`) && run(() => api.specialist.resetTemplate(template.id), "Back to the library's version");
  const del = () => window.confirm(`Delete ${template.template_name}? Notes already written keep what they recorded.`) &&
    run(() => api.specialist.deleteTemplate(template.id), "", () => { qc.invalidateQueries({ queryKey: ["specialist-templates"] }); toast.success(`${template.template_name} deleted`); onClose(); });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="-ml-2 gap-1" onClick={onClose}><ArrowLeft className="h-4 w-4" /> All clinic templates</Button>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant={preview ? "default" : "outline"} className="gap-1" onClick={() => setPreview(!preview)}><Eye className="h-4 w-4" /> {preview ? "Back to the fields" : "Preview the form"}</Button>
        </div>
      </div>
      <div className="grid gap-3 rounded-lg border border-border bg-muted/30 p-3 md:grid-cols-[2fr_3fr_8rem]">
        <div className="space-y-1"><Label className="text-xs">Name</Label><Input className="h-9" value={d.template_name} maxLength={80} onChange={(e) => setD({ ...d, template_name: e.target.value })} /></div>
        <div className="space-y-1"><Label className="text-xs">What it is for</Label><Input className="h-9" value={d.about} maxLength={300} onChange={(e) => setD({ ...d, about: e.target.value })} /></div>
        <div className="space-y-1"><Label className="text-xs">Follow-up (weeks)</Label><Input className="h-9" type="number" min={0} max={104} value={d.follow_up_weeks ?? ""}
          onChange={(e) => setD({ ...d, follow_up_weeks: e.target.value === "" ? null : Number(e.target.value) })} /></div>
      </div>

      {preview ? (
        <div className="rounded-lg border border-border p-4"><ClinicForm fields={current} data={sample} onChange={(k, v) => setSample((s) => ({ ...s, [k]: v }))} /></div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_19rem]">
          <Reorder.Group axis="y" values={rows} onReorder={setRows} className="space-y-1.5">
            {rows.map((r, i) => (
              <FieldRow key={r._id} row={r} i={i} last={i === rows.length - 1} open={open === r._id} onToggle={() => setOpen(open === r._id ? null : r._id)}
                onChange={(p) => setRow(r._id, p)} onUp={() => move(i, -1)} onDown={() => move(i, 1)} onRemove={() => setRows((x) => x.filter((y) => y._id !== r._id))} />
            ))}
          </Reorder.Group>
          <div className="space-y-3">
            <div className="rounded-lg border border-border p-3">
              <p className="mb-2 text-sm font-semibold text-foreground">Add a field</p>
              <div className="flex flex-wrap gap-1.5">
                {FIELD_KINDS.map((k) => <Button key={k.type} size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => addField(k.type)}><Plus className="h-3 w-3" /> {k.label}</Button>)}
              </div>
              <div className="mt-3 border-t border-border pt-3">
                <p className="mb-1.5 text-xs text-muted-foreground">A whole section from another template</p>
                <select value={borrowFrom} onChange={(e) => setBorrowFrom(e.target.value)} className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground">
                  <option value="">Choose a template…</option>
                  <optgroup label="Roy's library">{library.map((t) => <option key={t.key} value={`lib:${t.key}`}>{t.name}</option>)}</optgroup>
                  <optgroup label="Yours">{templates.filter((t) => t.id !== template.id).map((t) => <option key={t.id} value={`copy:${t.id}`}>{t.template_name}</option>)}</optgroup>
                </select>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {borrowable.map((s) => <Button key={s.title} size="sm" variant="outline" className="h-7 gap-1 text-xs" title={s.fields.map((f) => f.label).join(", ")}
                    onClick={() => borrow(s)}><Plus className="h-3 w-3" /> {s.title} ({s.fields.length})</Button>)}
                </div>
              </div>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="mb-2 text-sm font-semibold text-foreground">Usual tests and scans</p>
              <div className="flex flex-wrap gap-1.5">
                {d.default_order_sets.map((o) => <Badge key={o} variant="secondary" className="gap-1 text-xs">{o}
                  <button type="button" aria-label={`Remove ${o}`} onClick={() => setD({ ...d, default_order_sets: d.default_order_sets.filter((x) => x !== o) })}><X className="h-3 w-3" /></button></Badge>)}
              </div>
              <div className="mt-2 flex gap-1.5">
                <Input className="h-8 text-xs" placeholder="e.g. PSA" value={order} maxLength={80} onChange={(e) => setOrder(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && order.trim()) { setD({ ...d, default_order_sets: [...new Set([...d.default_order_sets, order.trim()])] }); setOrder(""); } }} />
                <Button size="sm" variant="outline" className="h-8" disabled={!order.trim()} onClick={() => { setD({ ...d, default_order_sets: [...new Set([...d.default_order_sets, order.trim()])] }); setOrder(""); }}>Add</Button>
              </div>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="mb-2 text-sm font-semibold text-foreground">Common diagnoses</p>
              <ul className="max-h-48 space-y-1 overflow-y-auto">
                {d.diagnoses.map((x, i) => (
                  <li key={`${x.code}-${x.label}-${i}`} className="flex items-center gap-2 text-xs">
                    <span className="w-14 shrink-0 font-mono text-muted-foreground">{x.code}</span><span className="flex-1">{x.label}</span>
                    <button type="button" aria-label={`Remove ${x.label}`} onClick={() => setD({ ...d, diagnoses: d.diagnoses.filter((_, j) => j !== i) })}><X className="h-3 w-3" /></button>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex gap-1.5">
                <Input className="h-8 w-20 text-xs" placeholder="ICD-10" value={dx.code} maxLength={10} onChange={(e) => setDx({ ...dx, code: e.target.value })} />
                <Input className="h-8 text-xs" placeholder="Diagnosis" value={dx.label} maxLength={100} onChange={(e) => setDx({ ...dx, label: e.target.value })} />
                <Button size="sm" variant="outline" className="h-8" disabled={!dx.label.trim()}
                  onClick={() => { setD({ ...d, diagnoses: [...d.diagnoses, { code: dx.code.trim().toUpperCase(), label: dx.label.trim() }] }); setDx({ code: "", label: "" }); }}>Add</Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {problem ? <p className="text-sm text-destructive">{problem}</p> : changed ? <p className="text-sm text-muted-foreground">Not saved yet.</p> : null}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" className="gap-1 text-destructive" disabled={busy} onClick={del}><Trash2 className="h-4 w-4" /> Delete</Button>
          {template.source && <Button size="sm" variant="ghost" className="gap-1" disabled={busy} onClick={reset}><RotateCcw className="h-4 w-4" /> Back to the library's version</Button>}
          {changed && <Button size="sm" variant="outline" className="gap-1" disabled={busy}
            onClick={() => { setD(start(template)); setRows(template.fields.map((f) => ({ ...f, type: kindOf(f.type), _id: rid() }))); }}><Undo2 className="h-4 w-4" /> Undo changes</Button>}
          <Button size="sm" disabled={!changed || !!problem || busy} onClick={save}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save template</Button>
        </div>
      </div>
    </div>
  );
}

function FieldRow({ row, i, last, open, onToggle, onChange, onUp, onDown, onRemove }: {
  row: Row; i: number; last: boolean; open: boolean; onToggle: () => void; onChange: (p: Partial<ClinicField>) => void;
  onUp: () => void; onDown: () => void; onRemove: () => void;
}) {
  const drag = useDragControls();
  const section = row.type === "section";
  const num = (v: string) => (v === "" ? undefined : Number(v));
  return (
    <Reorder.Item value={row} dragListener={false} dragControls={drag} className="list-none" whileDrag={{ scale: 1.01, zIndex: 10 }}>
      <div className={cn("rounded-lg border border-border bg-card", section && "mt-3 border-l-4 border-l-primary bg-muted/40")}>
        <div className="flex items-center gap-2 p-1.5">
          <button type="button" className="cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted" aria-label={`Drag ${row.label}`} onPointerDown={(e) => drag.start(e)}><GripVertical className="h-4 w-4" /></button>
          <Input className={cn("h-8 flex-1 text-sm", section && "font-semibold")} value={row.label} maxLength={80} aria-label="Field name" onChange={(e) => onChange({ label: e.target.value })} />
          <Badge variant="outline" className="hidden shrink-0 text-xs sm:inline-flex">{KIND_LABEL[row.type] ?? row.type}{row.unit ? ` · ${row.unit}` : ""}</Badge>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onUp} disabled={i === 0} aria-label="Move up"><ArrowUp className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onDown} disabled={last} aria-label="Move down"><ArrowDown className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onToggle} aria-label="More about this field"><ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} /></Button>
          <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={onRemove} aria-label={`Remove ${row.label}`}><Trash2 className="h-4 w-4" /></Button>
        </div>
        {open && (
          <div className="grid gap-2 border-t border-border p-3 sm:grid-cols-2">
            <div className="space-y-1"><Label className="text-xs">Kind</Label>
              <select value={row.type} onChange={(e) => onChange({ type: e.target.value as ClinicField["type"], ...((e.target.value === "choice" || e.target.value === "multi") && !row.options?.length ? { options: ["Option 1", "Option 2"] } : {}) })}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground">
                {FIELD_KINDS.map((k) => <option key={k.type} value={k.type}>{k.label}</option>)}
              </select></div>
            {!section && <div className="flex items-end gap-2 pb-1"><Switch checked={!!row.required} onCheckedChange={(v) => onChange({ required: v || undefined })} id={`req-${row._id}`} /><Label htmlFor={`req-${row._id}`} className="text-xs">Must be filled in</Label></div>}
            {(row.type === "choice" || row.type === "multi") && (
              <div className="space-y-1 sm:col-span-2"><Label className="text-xs">Choices (one a line)</Label>
                <Textarea className="min-h-[80px] text-sm" value={(row.options ?? []).join("\n")} onChange={(e) => onChange({ options: e.target.value.split("\n").map((o) => o.trimStart()).filter((o, j, a) => o || j === a.length - 1) })} /></div>
            )}
            {row.type === "number" && (
              <>
                <div className="space-y-1"><Label className="text-xs">Unit</Label><Input className="h-8" value={row.unit ?? ""} maxLength={20} placeholder="e.g. mmol/L" onChange={(e) => onChange({ unit: e.target.value || undefined })} /></div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1"><Label className="text-xs">Normal from</Label><Input className="h-8" type="number" value={row.normal_low ?? ""} onChange={(e) => onChange({ normal_low: num(e.target.value) })} /></div>
                  <div className="space-y-1"><Label className="text-xs">to</Label><Input className="h-8" type="number" value={row.normal_high ?? ""} onChange={(e) => onChange({ normal_high: num(e.target.value) })} /></div>
                </div>
              </>
            )}
            {!section && <div className="space-y-1 sm:col-span-2"><Label className="text-xs">Hint under the field</Label><Input className="h-8" value={row.help ?? ""} maxLength={200} placeholder="Optional" onChange={(e) => onChange({ help: e.target.value || undefined })} /></div>}
          </div>
        )}
      </div>
    </Reorder.Item>
  );
}

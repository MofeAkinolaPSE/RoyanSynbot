/**
 * Settings › Hospital identity (administrators): who this hospital is. The assistant's name and the app's colour, and
 * each company that bills here with the details its papers print: name, letterhead, address, contacts, logo, colour.
 * Stage 3, 28 Dec 2026: these were written into the code; now each server keeps its own (lib/identity). A change shows
 * on every screen and printout at once and is kept in the audit log. The company codes and their Roy Books companies
 * are fixed: records carry them.
 */
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ImagePlus, Loader2, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { identityApi, useIdentity, type Company, type Identity } from "@/lib/identity";
import { AddCompanyDialog, CompanyServices } from "@/components/admin/AddCompanyDialog";

const LOGO_MAX = 300 * 1024;
// How each company works (377_company_features): Roy follows these instead of the company's code.
const FEATURES: { key: "patient_card" | "follows_hmo_cover" | "cashier_edits" | "hmo_receipt_signature"; label: string; help: string }[] = [
  { key: "patient_card", label: "Takes the patient's card", help: "Its bills can be paid from the patient card, and the card shows on its invoices." },
  { key: "follows_hmo_cover", label: "Follows HMO cover and prices", help: "An HMO patient's cover and HMO prices apply to its bills. Off: it keeps its own prices." },
  { key: "cashier_edits", label: "Cashier can change its bills", help: "The cashier can add services, change prices and remove lines on its bills." },
  { key: "hmo_receipt_signature", label: "HMO patients sign the receipt", help: "Its receipts carry a line for an HMO patient's signature." },
];
const KIND: Record<string, string> = { hospital: "Hospital", diagnostics: "Diagnostics", clinic: "Clinic", pharmacy: "Pharmacy", other: "Other" };

export function HospitalIdentityPanel() {
  const qc = useQueryClient();
  const { loaded, assistantName, appColour, companies, main } = useIdentity();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState(assistantName);
  const [colour, setColour] = useState(appColour);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { setName(assistantName); setColour(appColour); }, [assistantName, appColour]);

  if (!loaded) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const saved = (out: Identity) => qc.setQueryData(["identity"], out);
  const saveBranding = async () => {
    setSaving(true);
    try {
      saved(await identityApi.saveBranding({ assistant_name: name.trim(), app_colour: colour }));
      toast.success("Saved", { description: "The name and colour show everywhere now." });
    } catch (e: any) {
      toast.error("Not saved", { description: e?.message || "Try again." });
    } finally {
      setSaving(false);
    }
  };
  const changed = name.trim() !== assistantName || colour !== appColour;

  return (
    <div className="space-y-6" data-tour-id="settings-hospital-identity">
      <div className="space-y-3 rounded-lg border border-border p-4">
        <h3 className="text-sm font-semibold text-foreground">Branding</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="id-assistant">The assistant's name</Label>
            <Input id="id-assistant" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} placeholder="Roy" />
            <p className="text-xs text-muted-foreground">Shown in the chat and the browser tab.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="id-colour">The app's main colour</Label>
            <div className="flex items-center gap-2">
              <input id="id-colour" type="color" value={colour || "#1957A3"} onChange={(e) => setColour(e.target.value.toUpperCase())}
                className="h-9 w-12 cursor-pointer rounded border border-border bg-background" aria-label="Pick the colour" />
              <span className="font-mono text-sm text-muted-foreground">{colour || "As the app ships"}</span>
              {colour && <Button type="button" variant="ghost" size="sm" onClick={() => setColour("")}>Use the app's own</Button>}
            </div>
            <p className="text-xs text-muted-foreground">Buttons, links and highlights.</p>
          </div>
        </div>
        <Button size="sm" disabled={!changed || saving || !name.trim()} onClick={saveBranding}>
          {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save branding
        </Button>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Companies</h3>
            <p className="text-xs text-muted-foreground">Each company that bills here: subsidiaries, clinics or departments with bills of their own. Its papers print these details.</p>
          </div>
          <Button size="sm" variant="outline" className="gap-1" onClick={() => setAdding(true)} data-tour-id="settings-add-company"><Plus className="h-4 w-4" /> Add company</Button>
        </div>
        <AddCompanyDialog open={adding} onClose={() => setAdding(false)} companies={companies} main={main} onSaved={saved} />
        <div className="divide-y divide-border rounded-lg border border-border">
          {companies.map((c) => (
            <CompanyRow key={c.code} c={c} all={companies} main={main} open={open === c.code} onToggle={() => setOpen(open === c.code ? null : c.code)} onSaved={saved} />
          ))}
        </div>
      </div>
    </div>
  );
}

function CompanyRow({ c, all, main, open, onToggle, onSaved }: {
  c: Company; all: Company[]; main: Company; open: boolean; onToggle: () => void; onSaved: (out: Identity) => void;
}) {
  const [f, setF] = useState({ ...c, contactsText: c.contacts.join("\n") });
  const [saving, setSaving] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { setF({ ...c, contactsText: c.contacts.join("\n") }); }, [c]);
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));
  const printsOn = c.letterhead_of ? all.find((x) => x.code === c.letterhead_of) : null;

  const pickLogo = (fileObj?: File) => {
    if (!fileObj) return;
    if (!fileObj.type.startsWith("image/")) return toast.error("Choose a picture (PNG or JPG).");
    if (fileObj.size > LOGO_MAX) return toast.error("That picture is too large. Use one under 300 KB.");
    const r = new FileReader();
    r.onload = () => set("logo", String(r.result));
    r.readAsDataURL(fileObj);
  };

  const save = async () => {
    setSaving(true);
    try {
      onSaved(await identityApi.saveCompany(c.code, {
        name: f.name, letterhead_name: f.letterhead_name, short_name: f.short_name, address: f.address,
        contacts: f.contactsText.split("\n").map((x) => x.trim()).filter(Boolean), logo: f.logo ?? "", colour: f.colour ?? "",
        ...Object.fromEntries(FEATURES.map((x) => [x.key, !!f[x.key]])),
      }));
      toast.success("Saved", { description: `${f.name}: its papers print these details now.` });
    } catch (e: any) {
      toast.error("Not saved", { description: e?.message || "Try again." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-3 p-3 text-left hover:bg-muted/40" aria-expanded={open}>
        {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
        {c.logo ? <img src={c.logo} alt="" className="h-7 w-auto max-w-[80px] object-contain" /> : <span className="h-7 w-7 rounded bg-muted" />}
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-foreground">{c.name}</span>
          <span className="block text-xs text-muted-foreground">
            {KIND[c.kind] ?? c.kind}{c.is_main ? " · the main company" : ""}{printsOn ? ` · prints on ${printsOn.short_name}'s letterhead` : ""}
          </span>
        </span>
        <span className="text-right font-mono text-xs text-muted-foreground">{c.code}
          <span className="block font-sans">{c.books_code ? `Own books (${c.books_code})` : `Into ${main.short_name}'s books`}{c.bill_prefix ? ` · bills ${c.bill_prefix}-` : ""}</span>
        </span>
      </button>
      {open && (
        <div className="grid gap-3 border-t border-border p-4 sm:grid-cols-2">
          <Field id={`${c.code}-name`} label="Name" value={f.name} onChange={(v) => set("name", v)} hint="In sentences and emails." />
          <Field id={`${c.code}-short`} label="Short name" value={f.short_name} onChange={(v) => set("short_name", v)} hint="In lists and badges." />
          <Field id={`${c.code}-lh`} label="Letterhead name" value={f.letterhead_name} onChange={(v) => set("letterhead_name", v)} hint="Across the top of its papers." />
          <Field id={`${c.code}-addr`} label="Address" value={f.address} onChange={(v) => set("address", v)} />
          <div className="space-y-1">
            <Label htmlFor={`${c.code}-contacts`}>Phones, email and website</Label>
            <Textarea id={`${c.code}-contacts`} rows={4} value={f.contactsText} onChange={(e) => set("contactsText", e.target.value)} />
            <p className="text-xs text-muted-foreground">One per line, in the order they print.</p>
          </div>
          <div className="space-y-2">
            <Label>Logo and colour</Label>
            <div className="flex flex-wrap items-center gap-2">
              {f.logo ? <img src={f.logo} alt="" className="h-12 w-auto max-w-[140px] rounded border border-border object-contain p-1" /> : <span className="text-xs text-muted-foreground">No logo</span>}
              <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => pickLogo(e.target.files?.[0])} />
              <Button type="button" variant="outline" size="sm" className="gap-1" onClick={() => file.current?.click()}><ImagePlus className="h-4 w-4" /> Choose logo</Button>
              {f.logo && <Button type="button" variant="ghost" size="sm" className="gap-1" onClick={() => set("logo", null)}><Trash2 className="h-4 w-4" /> Remove</Button>}
            </div>
            <div className="flex items-center gap-2">
              <input type="color" value={f.colour || "#0A1F45"} onChange={(e) => set("colour", e.target.value.toUpperCase())}
                className="h-8 w-10 cursor-pointer rounded border border-border bg-background" aria-label="Colour of its printed headings" />
              <span className="text-xs text-muted-foreground">Colour of its printed headings {f.colour ? `(${f.colour})` : ""}</span>
            </div>
          </div>
          {!c.is_main && <CompanyServices c={c} main={main} />}
          <div className="space-y-2 sm:col-span-2">
            <Label>How it works</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              {FEATURES.map((x) => (
                <label key={x.key} className="flex items-start gap-3 rounded-md border border-border p-2">
                  <Switch checked={!!f[x.key]} onCheckedChange={(v) => set(x.key, v)} aria-label={x.label} />
                  <span className="min-w-0"><span className="block text-sm text-foreground">{x.label}</span><span className="block text-xs text-muted-foreground">{x.help}</span></span>
                </label>
              ))}
            </div>
          </div>
          <div className="sm:col-span-2">
            <Button size="sm" disabled={saving || !f.name.trim() || !f.short_name.trim() || !f.letterhead_name.trim()} onClick={save}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save {f.short_name || "company"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ id, label, value, onChange, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

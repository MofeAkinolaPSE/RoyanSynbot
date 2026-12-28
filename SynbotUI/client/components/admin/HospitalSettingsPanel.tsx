/**
 * Settings › Hospital rules (administrators). The rules one hospital runs one way and another may run another way, chosen
 * here instead of written into the code (stage 3, Dec 2026). A change applies straight away and is kept in the audit log.
 *
 * Kept manageable as the list grows (user, 28 Dec 2026): every rule sits in a fixed category; a two-way rule is one
 * switch whose label says what "on" means, and only a rule with three or more ways is a dropdown; one line per rule;
 * search, a category filter and "Changed only" find a rule quickly; "Back to default" undoes a change.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { api, type HospitalSetting, type HospitalSettingsList } from "@/lib/api-client";

const ALL = "All";

export function HospitalSettingsPanel() {
  const qc = useQueryClient();
  const [saving, setSaving] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState(ALL);
  const [changedOnly, setChangedOnly] = useState(false);
  const { data, isLoading, error } = useQuery({ queryKey: ["hospital-settings"], queryFn: () => api.hospitalSettings.list(), retry: false });

  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (data?.settings ?? []).filter((s) => {
      if (group !== ALL && s.group !== group) return false;
      if (changedOnly && !s.changed) return false;
      const text = `${s.label} ${s.help} ${s.group} ${s.choices.map((c) => c.label).join(" ")}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [data, search, group, changedOnly]);

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data) return <p className="text-sm text-destructive">The hospital rules could not be loaded.</p>;

  const choose = async (s: HospitalSetting, value: string) => {
    if (value === s.value || saving) return;
    setSaving(s.key);
    try {
      const out: HospitalSettingsList = await api.hospitalSettings.save(s.key, value);
      qc.setQueryData(["hospital-settings"], out);
      toast.success("Saved", { description: `${s.label}: ${s.choices.find((c) => c.value === value)?.label ?? value}` });
    } catch (e: any) {
      toast.error("Not saved", { description: e?.message || "Try again." });
    } finally {
      setSaving(null);
    }
  };

  // only the categories that have rules in them, so empty ones never clutter the page
  const used = data.categories.filter((c) => data.settings.some((s) => s.group === c.name));
  const count = (name: string) => data.settings.filter((s) => name === ALL || s.group === name).length;
  const changed = data.settings.filter((s) => s.changed).length;

  return (
    <div className="space-y-4" data-tour-id="settings-hospital-rules">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a rule" className="pl-9" aria-label="Find a rule" />
        </div>
        <div className="flex items-center gap-2">
          <Switch id="hs-changed" checked={changedOnly} onCheckedChange={setChangedOnly} />
          <Label htmlFor="hs-changed" className="text-sm">Changed only ({changed})</Label>
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Categories">
        {[ALL, ...used.map((c) => c.name)].map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={group === name}
            onClick={() => setGroup(name)}
            className={`rounded-full border px-3 py-1 text-sm transition-colors ${group === name ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}
          >
            {name} <span className="opacity-70">{count(name)}</span>
          </button>
        ))}
      </div>

      {!shown.length && <p className="text-sm text-muted-foreground">No rule matches. Clear the search or choose All.</p>}

      {used.filter((c) => shown.some((s) => s.group === c.name)).map((c) => (
        <div key={c.name} className="space-y-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">{c.name}</h3>
            <p className="text-xs text-muted-foreground">{c.about}</p>
          </div>
          <div className="divide-y divide-border rounded-lg border border-border">
            {shown.filter((s) => s.group === c.name).map((s) => (
              <Row key={s.key} s={s} busy={saving === s.key} onChoose={(v) => choose(s, v)} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Row({ s, busy, onChoose }: { s: HospitalSetting; busy: boolean; onChoose: (value: string) => void }) {
  const id = `hs-${s.key}`;
  return (
    <div className="flex items-start justify-between gap-4 p-3">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id} className="font-medium leading-snug text-foreground">{s.label}</Label>
        <p className="text-xs text-muted-foreground">{s.help}</p>
        {s.changed && (
          <p className="text-xs">
            <span className="rounded bg-warning/15 px-1.5 py-0.5 text-warning">Changed</span>{" "}
            <button type="button" className="text-primary underline-offset-2 hover:underline" disabled={busy} onClick={() => onChoose(s.default)}>
              Back to default
            </button>
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        {s.kind === "toggle" && s.on && s.off ? (
          <Switch id={id} checked={s.value === s.on} disabled={busy} onCheckedChange={(on) => onChoose(on ? s.on! : s.off!)} />
        ) : (
          <Select value={s.value} onValueChange={onChoose} disabled={busy}>
            <SelectTrigger id={id} className="w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              {s.choices.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>
    </div>
  );
}

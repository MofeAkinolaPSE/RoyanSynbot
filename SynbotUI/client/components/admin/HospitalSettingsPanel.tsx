/**
 * Settings › Hospital rules (administrators). The rules one hospital runs one way and another may run another way, chosen
 * here instead of written into the code (stage 3, Dec 2026). Each rule lists its choices; the one marked "as before" is
 * what this hospital ran before the rule became a setting. A change applies straight away and is recorded in the audit log.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api, type HospitalSetting } from "@/lib/api-client";

export function HospitalSettingsPanel() {
  const qc = useQueryClient();
  const [saving, setSaving] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: ["hospital-settings"], queryFn: () => api.hospitalSettings.list(), retry: false });

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data) return <p className="text-sm text-destructive">The hospital rules could not be loaded.</p>;

  const choose = async (s: HospitalSetting, value: string) => {
    if (value === s.value || saving) return;
    setSaving(s.key);
    try {
      const out = await api.hospitalSettings.save(s.key, value);
      qc.setQueryData(["hospital-settings"], out);
      toast.success("Saved", { description: `${s.label}: ${s.choices.find((c) => c.value === value)?.label ?? value}` });
    } catch (e: any) {
      toast.error("Not saved", { description: e?.message || "Try again." });
    } finally {
      setSaving(null);
    }
  };

  const groups = Array.from(new Set(data.settings.map((s) => s.group)));
  return (
    <div className="space-y-6" data-tour-id="settings-hospital-rules">
      {groups.map((g) => (
        <div key={g} className="space-y-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{g}</h3>
          {data.settings.filter((s) => s.group === g).map((s) => (
            <fieldset key={s.key} className="rounded-lg border border-border p-4">
              <legend className="px-1 font-medium text-foreground">{s.label}</legend>
              <p className="mb-3 text-sm text-muted-foreground">{s.help}</p>
              <div className="space-y-2">
                {s.choices.map((c) => (
                  <label key={c.value} className="flex cursor-pointer items-center gap-3 text-sm">
                    <input
                      type="radio"
                      name={s.key}
                      value={c.value}
                      checked={s.value === c.value}
                      disabled={saving === s.key}
                      onChange={() => choose(s, c.value)}
                      className="h-4 w-4 accent-primary"
                    />
                    <span className="text-foreground">{c.label}</span>
                    {c.value === s.default && <span className="text-xs text-muted-foreground">(as before)</span>}
                    {saving === s.key && s.value !== c.value && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * Settings › Modules (administrators, 28 Dec 2026): the parts of Roy this hospital uses. A page switched off leaves
 * everyone's menu (on top of what User Access hides for one person); a folder with every page off disappears. Nothing
 * is deleted: switch it back on and it returns with its records. Home, My Workspace and Settings always stay.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { identityApi, useIdentity } from "@/lib/identity";
import { NAV_ITEMS } from "@/lib/nav-items";

const ALWAYS_ON = new Set(["/", "/settings", "/workspace"]);
type Group = { label: string; pages: { label: string; href: string }[] };

function groups(): Group[] {
  const out: Group[] = [];
  const loose: Group = { label: "Other pages", pages: [] };
  for (const item of NAV_ITEMS) {
    if (item.children?.length) {
      const seen = new Set<string>();
      const pages = item.children.filter((c) => c.href && !ALWAYS_ON.has(c.href) && !seen.has(c.href) && seen.add(c.href))
        .map((c) => ({ label: c.label, href: c.href }));
      if (pages.length) out.push({ label: item.label, pages });
    } else if (item.href && !ALWAYS_ON.has(item.href)) {
      loose.pages.push({ label: item.label, href: item.href });
    }
  }
  return loose.pages.length ? [...out, loose] : out;
}

export function ModulesPanel() {
  const qc = useQueryClient();
  const { loaded, pagesOff } = useIdentity();
  const [off, setOff] = useState<Set<string>>(new Set(pagesOff));
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState(false);
  const all = useMemo(groups, []);
  const saved = pagesOff.join("|");
  useEffect(() => { setOff(new Set(saved ? saved.split("|") : [])); }, [saved]);

  if (!loaded) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const term = q.trim().toLowerCase();
  const shown = all.map((g) => ({ ...g, pages: g.pages.filter((p) => !term || p.label.toLowerCase().includes(term) || g.label.toLowerCase().includes(term)) }))
    .filter((g) => g.pages.length);
  const changed = [...off].sort().join("|") !== [...pagesOff].sort().join("|");
  const flip = (hrefs: string[], on: boolean) => setOff((s) => { const n = new Set(s); hrefs.forEach((h) => (on ? n.delete(h) : n.add(h))); return n; });

  const save = async () => {
    setSaving(true);
    try {
      qc.setQueryData(["identity"], await identityApi.savePages([...off]));
      toast.success("Saved", { description: "The menu changes for everyone at their next page load." });
    } catch (e: any) {
      toast.error("Not saved", { description: e?.message || "Try again." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4" data-tour-id="settings-modules">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="h-9 pl-8" placeholder="Find a page" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <span className="text-xs text-muted-foreground">{off.size ? `${off.size} page${off.size === 1 ? "" : "s"} off` : "Every page is on"}</span>
        <Button size="sm" className="ml-auto" disabled={!changed || saving} onClick={save}>{saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save modules</Button>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {shown.map((g) => {
          const on = g.pages.filter((p) => !off.has(p.href)).length;
          return (
            <div key={g.label} className="rounded-lg border border-border p-3">
              <div className="mb-2 flex items-center gap-2">
                <span className="flex-1 text-sm font-semibold text-foreground">{g.label}</span>
                <span className="text-xs text-muted-foreground">{on} of {g.pages.length} on</span>
                <Switch checked={on > 0} onCheckedChange={(v) => flip(g.pages.map((p) => p.href), v)} aria-label={`${g.label}: all pages`} />
              </div>
              <ul className="space-y-1">
                {g.pages.map((p) => (
                  <li key={p.href} className="flex items-center gap-2 text-sm">
                    <span className={off.has(p.href) ? "flex-1 text-muted-foreground line-through" : "flex-1 text-foreground"}>{p.label}</span>
                    <Switch checked={!off.has(p.href)} onCheckedChange={(v) => flip([p.href], v)} aria-label={p.label} />
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

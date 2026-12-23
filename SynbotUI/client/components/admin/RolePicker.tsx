/**
 * Pick one or more access roles, and the pages the person will open.
 *
 * Client request (7 Dec 2026): each role is a page template. Ticking a role ticks every page that role opens;
 * the admin can then untick pages, or tick an extra page (which adds the role that opens it, and leaves that role's
 * other pages unticked). What is saved: the roles, plus the pages unticked from their template (hidden_pages),
 * which the sidebar and the route guard leave out. Built on the sidebar's own rules (nav-access.ts), so the
 * checklist cannot drift from the menu the person actually gets (reportGUide.md s4).
 */
import { useMemo } from "react";
import { allPages, roleToOpen, templatePages, type PageOption } from "@/lib/nav-access";
import { cn } from "@/lib/utils";

export type RoleDef = { key: string; label: string; team: string; about: string };

/** Roles + the pages unticked from their template. `auto` = roles added only to open a ticked extra page. */
export type Access = { roles: string[]; hidden: string[]; auto: string[] };

const ALONE = ["viewer", "signing_tablet"];

export const emptyAccess: Access = { roles: [], hidden: [], auto: [] };

/** What is sent to the server: only pages the roles really open can be "hidden". */
export function hiddenToSave(a: Access): string[] {
  const tpl = new Set(templatePages(a.roles));
  return a.hidden.filter((h) => tpl.has(h)).sort();
}

/** The pages this access opens. */
export function openPages(a: Access): string[] {
  return templatePages(a.roles).filter((h) => !a.hidden.includes(h));
}

// Toggle a role. On: its whole template is ticked (even pages unticked before). Off: its pages go with it.
export function toggleRole(a: Access, k: string): Access {
  if (a.roles.includes(k)) {
    const roles = a.roles.filter((x) => x !== k && !(k === "lab" && x === "lab_senior"));      // senior stands on Laboratory
    return { roles, hidden: a.hidden.filter((h) => templatePages(roles).includes(h)), auto: a.auto.filter((x) => x !== k) };
  }
  // Viewer and the signing tablet stand alone: picking a real role replaces them, picking one of them clears the rest.
  const alone = ALONE.includes(k);
  const roles = alone ? [k] : [...a.roles.filter((x) => !ALONE.includes(x) && x !== k), ...(k === "lab_senior" && !a.roles.includes("lab") ? ["lab"] : []), k];
  const fresh = new Set(templatePages([k]));
  return { roles, hidden: alone ? [] : a.hidden.filter((h) => !fresh.has(h)), auto: alone ? [] : a.auto.filter((x) => x !== k) };
}

// Toggle one page.
export function togglePage(a: Access, p: PageOption, catalogKeys: string[]): Access {
  const open = openPages(a);
  if (open.includes(p.href)) {
    let next: Access = { ...a, hidden: [...a.hidden, p.href] };
    // A role added only for extra pages goes again once none of the pages it alone brings is ticked.
    for (const r of a.auto) {
      const others = next.roles.filter((x) => x !== r);
      const onlyFromR = templatePages([r]).filter((h) => !templatePages(others).includes(h));
      if (others.length && !onlyFromR.some((h) => !next.hidden.includes(h))) {
        next = { roles: others, hidden: next.hidden.filter((h) => templatePages(others).includes(h)), auto: next.auto.filter((x) => x !== r) };
      }
    }
    return next;
  }
  if (templatePages(a.roles).includes(p.href)) return { ...a, hidden: a.hidden.filter((h) => h !== p.href) };
  // Not in their template: add the role that opens it, and leave that role's other new pages unticked.
  const r = roleToOpen(p, catalogKeys);
  if (!r) return a;
  const before = new Set(templatePages(a.roles));
  const roles = [...a.roles.filter((x) => !ALONE.includes(x)), r];
  const extra = templatePages(roles).filter((h) => !before.has(h) && h !== p.href);
  return { roles, hidden: [...a.hidden.filter((h) => h !== p.href), ...extra], auto: [...a.auto, r] };
}

/**
 * Job templates (client walkthrough, 8 Dec 2026): a technician works under the department's role, with only the
 * working pages ticked - the pharmacy technician dispenses and keeps stock (no QC, valuation, reports or finance);
 * the laboratory technician runs the lab worklist and the lab store. The job title is set to match.
 */
type JobTemplate = { key: string; label: string; role: string; title: string; about: string; keep: (href: string) => boolean;
  /** also switches on the person's Urology department (a per-person switch, not a role) */ urology?: boolean };
export const JOB_TEMPLATES: JobTemplate[] = [
  { key: "pharmacy_technician", label: "Pharmacy technician", role: "pharmacist", title: "Pharmacy Technician",
    about: "the Pharmacist role with only the technician's pages ticked",
    keep: (href: string) => href.startsWith("/hospital/pharmacy") || href === "/hospital/stores" },
  { key: "lab_technician", label: "Laboratory technician", role: "lab", title: "Laboratory Technician",
    about: "the Laboratory role with only the technician's pages ticked",
    keep: (href: string) => href.startsWith("/hospital/lab") || href === "/hospital/stores/lab" || href === "/hospital/stores" },
  // Admin, 23 Dec 2026: "on the user access, I don't see the urology template at all"
  { key: "urologist", label: "Urologist", role: "doctor", title: "Urologist", urology: true,
    about: "the Doctor role, with the Urology department switched on below", keep: () => true },
  { key: "urology_desk", label: "Urology desk", role: "receptionist", title: "Urology Desk", urology: true,
    about: "the Front desk role, with the Urology department switched on below (its desk, cashier, stock and prices)", keep: () => true },
];

export function applyJobTemplate(a: Access, key: string): Access {
  const t = JOB_TEMPLATES.find((x) => x.key === key);
  if (!t) return a;
  const base = a.roles.includes(t.role) ? a : toggleRole(a, t.role);
  const others = base.roles.filter((r) => r !== t.role);
  const fromOthers = new Set(templatePages(others));
  const hide = templatePages([t.role]).filter((h) => !t.keep(h) && !fromOthers.has(h));
  return { ...base, hidden: Array.from(new Set([...base.hidden, ...hide])) };
}

/** The role templates as one row of buttons: click a role and its pages are ticked in the checklist below. */
export function RolePicker({ catalog, value, onChange, onJobTitle, onUrology }: {
  catalog: RoleDef[]; value: Access; onChange: (v: Access) => void; onJobTitle?: (title: string) => void; onUrology?: () => void;
}) {
  const chosen = catalog.filter((r) => value.roles.includes(r.key));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted-foreground">Job templates:</span>
        {JOB_TEMPLATES.map((t) => (
          <button key={t.key} type="button"
                  title={`${t.label}: ${t.about}`}
                  onClick={() => { onChange(applyJobTemplate(value, t.key)); onJobTitle?.(t.title); if (t.urology) onUrology?.(); }}
                  className="rounded-full border border-dashed px-3 py-1 text-sm hover:border-primary/50 hover:bg-muted">
            {t.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5" data-tour-id="users-role-templates">
        {catalog.map((r) => {
          const on = value.roles.includes(r.key);
          return (
            <button key={r.key} type="button" title={r.about} aria-pressed={on}
                    onClick={() => onChange(toggleRole(value, r.key))}
                    className={cn("rounded-full border px-3 py-1 text-sm transition-colors",
                      on ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-input bg-card font-semibold text-foreground hover:border-primary hover:bg-primary/10")}>
              {r.label}
            </button>
          );
        })}
      </div>
      {chosen.length > 0 && (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          {chosen.map((r) => (
            <p key={r.key}>
              <span className="font-medium text-foreground">{r.label}:</span> {r.about}
              {value.auto.includes(r.key) && <span className="ml-1 text-amber-600">(added for an extra page)</span>}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** The page checklist: ticked = the roles' template minus the pages unticked for this person. */
export function PageAccess({ catalog, value, onChange, original }: {
  catalog: RoleDef[]; value: Access; onChange: (v: Access) => void; original?: Access;
}) {
  const keys = catalog.map((c) => c.key);
  const open = new Set(openPages(value));
  const tpl = new Set(templatePages(value.roles));
  const sections = useMemo(() => {
    const m = new Map<string, PageOption[]>();
    for (const p of allPages().filter((x) => !x.href.startsWith("/finance/books?company="))) m.set(p.section, [...(m.get(p.section) ?? []), p]);
    return Array.from(m.entries());
  }, []);
  const isAdmin = value.roles.includes("admin");
  const unticked = hiddenToSave(value).length;
  const was = original ? new Set(openPages(original)) : null;

  return (
    <div className="rounded-lg border bg-muted/20 p-3 text-xs">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-sm font-medium text-foreground">Pages they can open ({open.size})</div>
        {unticked > 0 && (
          <button type="button" className="text-primary underline-offset-2 hover:underline"
                  onClick={() => onChange({ ...value, hidden: [] })}>
            Reset to the role template ({unticked} unticked)
          </button>
        )}
      </div>
      <p className="mb-2 text-muted-foreground">
        {value.roles.length
          ? <>Ticked from their role{value.roles.length > 1 ? "s" : ""}. Untick a page to keep it out of their menu; tick another
              page to give it to them too{isAdmin ? "" : " (that adds the role that opens it)"}.</>
          : <>Click a role above and the pages it opens are ticked here. You can also tick pages yourself.</>}
      </p>
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        {sections.map(([section, pages]) => (
          <div key={section}>
            <div className="mb-1 font-medium text-foreground">{section}</div>
            <ul className="space-y-0.5">
              {pages.map((p) => {
                const on = open.has(p.href);
                const changed = was ? was.has(p.href) !== on : false;
                const extra = !tpl.has(p.href);
                const canAdd = on || tpl.has(p.href) || !!roleToOpen(p, keys);
                return (
                  <li key={p.href}>
                    <label className={cn("flex items-center gap-2", canAdd ? "cursor-pointer" : "cursor-not-allowed opacity-50")}>
                      <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={on} disabled={!canAdd}
                             onChange={() => onChange(togglePage(value, p, keys))} />
                      <span className={cn(on ? "text-foreground" : "text-muted-foreground", extra && !on && "italic")}>{p.label}</span>
                      {changed && <span className={on ? "text-emerald-600" : "text-red-600"}>{on ? "adds" : "removes"}</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

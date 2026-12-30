import { NAV_ITEMS, type NavChild, type NavItem } from "@/lib/nav-items";

// Single home for "does this role see this item" — was previously copy-pasted
// as private closures in Sidebar.tsx AND tour-config.ts, and reimplemented a
// third time (differently) as ProtectedRoute.tsx's hand-written accessMap.
// That duplication is what let sidebar visibility and router-level access
// drift apart (a receptionist could see "Front Desk" in the sidebar but get
// bounced out on click, etc.) — this is the one function all three now share.
export function canViewByRoles(userRoles: string[], allowed?: string[]): boolean {
  if (!allowed || allowed.length === 0) return true;
  return userRoles.some((role) => allowed.includes(role));
}

/** The Senior Lab Attendant works as the laboratory does (the server: middleware IMPLIED_ROLES). */
export function withImplied(roles: string[]): string[] {
  return roles.includes("lab_senior") && !roles.includes("lab") ? [...roles, "lab"] : roles;
}

/** Holds Scancare Marketing and no other working role: reads the worklist, changes only the referring doctors and rebates. */
export function isMarketingOnly(roles: string[]): boolean {
  return roles.includes("scancare_marketing") && roles.every((r) => r === "scancare_marketing" || r === "viewer");
}

interface FlatNavEntry {
  href: string;
  roles?: string[];
  label: string;
  icon: NavItem["icon"];
  /** Under a per-person switch (the Urology department): never on the User Access checklist, so never unticked. */
  gated?: boolean;
}

// Walks NAV_ITEMS once, emitting one entry per item with an href and one per
// child. A child inherits the PARENT's roles unless it declares its own —
// needed where grouping puts pages with different access under one heading
// (Pharmacy QC belongs to quality_assurance, its siblings do not).
export function flattenNavItems(): FlatNavEntry[] {
  const entries: FlatNavEntry[] = [];
  for (const item of NAV_ITEMS as NavItem[]) {
    const gated = !!item.entitlement;
    if (item.href) entries.push({ href: item.href, roles: item.roles, label: item.label, icon: item.icon, gated });
    if (item.children) {
      for (const child of item.children) {
        // A child may narrow or widen the parent's roles for its own page.
        entries.push({ href: child.href, roles: child.roles ?? item.roles, label: child.label, icon: item.icon, gated });
      }
    }
  }
  return entries;
}

let _flatCache: FlatNavEntry[] | null = null;
function flatCached(): FlatNavEntry[] {
  if (!_flatCache) _flatCache = flattenNavItems();
  return _flatCache;
}

// Exact-href lookup (label/icon/roles) for rendering a quick-access card —
// distinct from resolveRouteRoles below, which does prefix matching for
// route *access*, not exact lookup for card *display*.
export function getNavEntryByHref(href: string): FlatNavEntry | undefined {
  return flatCached().find((e) => e.href === href);
}

// Routes that exist but have no nav-items entry at all (not reachable from
// the sidebar) — a documented escape hatch, not currently needed: every
// dynamic/detail route in App.tsx resolves via boundary-safe prefix match
// against its parent nav entry (e.g. /hospital/patients/:mrn -> the
// /hospital/patients entry's roles). Add here only if a genuinely new
// standalone route needs roles a prefix match can't supply.
const RESIDUAL_ROUTE_ROLES: Record<string, string[]> = {};

// Longest-matching-href-wins, boundary-safe (an href only matches if the
// pathname equals it exactly or continues with "/", so "/hospital/patients"
// never falsely matches "/hospital/patientsomething"). Returns undefined for
// "no restriction" (universal access), matching nav-items' own convention
// for items with no roles array.
export function resolveRouteRoles(pathname: string): string[] | undefined {
  const flat = flatCached();
  let best: FlatNavEntry | undefined;
  for (const entry of flat) {
    const isMatch = pathname === entry.href || pathname.startsWith(entry.href + "/");
    if (!isMatch) continue;
    if (!best || entry.href.length > best.href.length) best = entry;
  }
  if (best) return best.roles;

  for (const [prefix, roles] of Object.entries(RESIDUAL_ROUTE_ROLES)) {
    if (pathname === prefix || pathname.startsWith(prefix + "/")) return roles;
  }
  return undefined;
}

/** Menu placement only (access is canViewByRoles): showFor / hideFor keep, say, a doctor's menu to their
 * own clinical home instead of every page they are allowed to open. hideFor tidies the menu of someone who is ONLY
 * those roles: a person who also holds another role (a chief given every role, a doctor who is also management)
 * keeps the entry - roles widen access, they never take a page away. */
export function shownInMenu(userRoles: string[], entry: { showFor?: string[]; hideFor?: string[] }): boolean {
  if (entry.showFor && !userRoles.some((r) => entry.showFor!.includes(r))) return false;
  if (entry.hideFor && userRoles.length > 0 && userRoles.every((r) => entry.hideFor!.includes(r))) return false;
  return true;
}

/** The children of a folder this person sees in the menu (minus any page unticked for them on User Access).
 *  `shown`: pages put in this person's menu for who they are rather than their role (the imprest's custodian, 29 Dec 2026). */
export function menuChildren(userRoles: string[], item: NavItem, hidden: readonly string[] = [], shown: readonly string[] = []): NavChild[] {
  return (item.children ?? []).filter((c) =>
    canViewByRoles(userRoles, c.roles ?? item.roles) && (shownInMenu(userRoles, c) || shown.includes(c.href)) && !hidden.includes(c.href));
}

// What a set of roles will see in the sidebar: each visible entry with its visible children.
// Same rule as Sidebar.tsx, so User Access's preview cannot drift from the real menu.
export function visibleNav(userRoles: string[], hidden: readonly string[] = []): { label: string; children: string[] }[] {
  return (NAV_ITEMS as NavItem[])
    .map((item) => ({ item, kids: menuChildren(userRoles, item, hidden) }))
    .filter(({ item, kids }) => (item.children ? kids.length > 0 : canViewByRoles(userRoles, item.roles) && !hidden.includes(item.href ?? "")))
    .map(({ item, kids }) => ({ label: item.label, children: kids.map((c) => c.label) }));
}

// ---------------------------------------------------------------------------
// Page templates (client, 7 Dec 2026): on User Access, ticking a role ticks every page that role opens; the
// admin can then untick pages (kept per person as hidden_pages) or tick an extra page (which adds the role
// that opens it). The sidebar and the route guard both honour hidden_pages through the functions below.
// ---------------------------------------------------------------------------

/** One page on the User Access checklist: where it sits in the menu, and who may open it. */
export type PageOption = { href: string; label: string; section: string; roles?: string[]; showFor?: string[]; hideFor?: string[] };

// Never on the checklist: home is everyone's, and Clinical Follow-up has its own per-person switch.
const NOT_ON_CHECKLIST = new Set(["/", "/clinical-followup"]);

let _pagesCache: PageOption[] | null = null;
/** Every page in the sidebar, in menu order, once each (a page listed in two folders appears under the first). */
export function allPages(): PageOption[] {
  if (_pagesCache) return _pagesCache;
  const seen = new Set<string>();
  const out: PageOption[] = [];
  for (const item of NAV_ITEMS as NavItem[]) {
    if (item.entitlement) continue;
    const entries: PageOption[] = item.children
      ? item.children.map((c) => ({ href: c.href, label: c.label, section: item.label, roles: c.roles ?? item.roles, showFor: c.showFor, hideFor: c.hideFor }))
      : item.href ? [{ href: item.href, label: item.label, section: item.label, roles: item.roles }] : [];
    for (const e of entries) {
      if (NOT_ON_CHECKLIST.has(e.href)) continue;
      if (seen.has(e.href)) {
        // listed in two folders (Scancare Books in Finance and in Scancare, 30 Dec 2026): it stays under the first, and
        // every placement counts - any folder's roles open it, and it leaves a menu only when every placement leaves it
        const first = out.find((p) => p.href === e.href)!;
        first.roles = first.roles?.length && e.roles?.length ? [...new Set([...first.roles, ...e.roles])] : undefined;
        first.hideFor = (first.hideFor ?? []).filter((r) => (e.hideFor ?? []).includes(r));
        if (!e.showFor) first.showFor = undefined;
        continue;
      }
      seen.add(e.href);
      out.push({ ...e });
    }
  }
  return (_pagesCache = out);
}

/** The page template for a set of roles: every page they open AND see in the menu. */
export function templatePages(userRoles: string[]): string[] {
  if (!userRoles.length || userRoles.includes("signing_tablet")) return [];   // the tablet opens its signing page only
  const roles = withImplied(userRoles);
  return allPages().filter((p) => canViewByRoles(roles, p.roles) && shownInMenu(roles, p)).map((p) => p.href);
}

/** Has this address been unticked for this person? Uses the same longest-match rule as resolveRouteRoles, so hiding
 * Dispensing (/hospital/pharmacy) never hides Inventory (/hospital/pharmacy/inventory). A path shared by two menu
 * entries (Roy Books for each company) is blocked only when both are unticked. */
export function isPageHidden(pathname: string, hidden: readonly string[]): boolean {
  if (!hidden.length) return false;
  const flat = flatCached();
  let bestLen = -1;
  let owners: string[] = [];
  for (const e of flat) {
    if (e.gated) continue;      // its own switch decides; it is never unticked on User Access
    const path = e.href.split("?")[0];
    if (!(pathname === path || pathname.startsWith(path + "/"))) continue;
    if (path.length > bestLen) { bestLen = path.length; owners = [e.href]; }
    else if (path.length === bestLen) owners.push(e.href);
  }
  return owners.length > 0 && owners.every((h) => hidden.includes(h));
}

/** The role to add so a person can open `page`: one the page allows (never admin unless it is the only way), and
 * the one that brings the fewest other pages, so the extra page does not quietly open much else. */
export function roleToOpen(page: PageOption, catalogKeys: string[]): string | undefined {
  const allowed = (page.roles && page.roles.length ? page.roles : catalogKeys)
    .filter((r) => catalogKeys.includes(r) && (!page.showFor || page.showFor.includes(r)) && !(page.hideFor ?? []).includes(r));
  const ranked = allowed
    .filter((r) => r !== "admin" && r !== "viewer" && r !== "signing_tablet")
    // a cashier's page is opened as a cashier, never as a role that also decides HMO cover
    .sort((a, b) => (page.href.includes("billing") ? Number(b === "cashier") - Number(a === "cashier") : 0) || templatePages([a]).length - templatePages([b]).length);
  return ranked[0] ?? (allowed.includes("admin") ? "admin" : undefined);
}

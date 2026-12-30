// User Access page templates (client, 7 Dec 2026): a role ticks its pages; the admin can untick or add pages.
import { describe, expect, it } from "vitest";
import { allPages, canViewByRoles, isPageHidden, resolveRouteRoles, templatePages } from "@/lib/nav-access";
import { emptyAccess, hiddenToSave, openPages, togglePage, toggleRole } from "@/components/admin/RolePicker";

const KEYS = ["doctor", "nurse", "pharmacist", "lab", "radiology", "scancare_marketing", "scancare_accounts", "physiotherapist", "receptionist", "finance", "hr", "ops",
  "quality_assurance", "hmo", "cashier", "store", "auditor", "management", "admin", "viewer"];
const page = (href: string) => allPages().find((p) => p.href === href)!;

describe("page templates", () => {
  it("lists every menu page once, without home or the Clinical Follow-up switch", () => {
    const hrefs = allPages().map((p) => p.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(hrefs).not.toContain("/");
    expect(hrefs).not.toContain("/clinical-followup");
    expect(hrefs).toContain("/hospital/theatre");
  });

  it("gives every role a template, and ticking Doctor ticks the doctor's pages", () => {
    for (const k of KEYS) expect(templatePages([k]).length, k).toBeGreaterThan(0);
    const a = toggleRole(emptyAccess, "doctor");
    expect(openPages(a)).toEqual(templatePages(["doctor"]));
    expect(openPages(a)).toContain("/hospital/doctor");
    expect(openPages(a)).not.toContain("/admin/users");
  });

  it("Scancare Marketing opens Scancare's working pages and no money page", () => {
    const open = templatePages(["scancare_marketing"]);
    for (const h of ["/hospital/radiology", "/hospital/scancare/referrals", "/hospital/scancare/doctors"]) expect(open).toContain(h);
    expect(open.filter((h) => h.startsWith("/finance") || h.includes("billing") || h.startsWith("/admin"))).toEqual([]);
  });

  it("Scancare Accounts opens Scancare's books and bills, and none of the hospital's money pages", () => {
    const open = templatePages(["scancare_accounts"]);
    for (const h of ["/finance/books?company=SCN", "/hospital/scancare-billing", "/hospital/scancare/doctors"]) expect(open).toContain(h);
    for (const h of ["/finance/books?company=RHL", "/finance/books/billing", "/hospital/hmo", "/finance/ar", "/hospital/urology-billing"]) expect(open).not.toContain(h);
    // the Roy Books tabs open (in Scancare's books) without putting the hospital's Finance folder in the menu
    for (const h of ["/finance/books/ledger", "/finance/books/sales", "/finance/books/banking"]) {
      expect(canViewByRoles(["scancare_accounts"], resolveRouteRoles(h)), h).toBe(true);
      expect(open).not.toContain(h);
    }
    expect(canViewByRoles(["scancare_accounts"], resolveRouteRoles("/finance/books/billing"))).toBe(false);
  });

  it("the signing tablet stands alone and opens no page of the menu", () => {
    const a = toggleRole(toggleRole(emptyAccess, "doctor"), "signing_tablet");
    expect(a.roles).toEqual(["signing_tablet"]);
    expect(openPages(a)).toEqual([]);
    expect(toggleRole(a, "nurse").roles).toEqual(["nurse"]);
    // an extra page never brings the tablet's role with it
    const b = togglePage(toggleRole(emptyAccess, "lab"), page("/hospital/theatre"), [...KEYS, "signing_tablet"]);
    expect(b.roles).not.toContain("signing_tablet");
  });

  it("unticking a page hides it, and re-ticking the role restores the full template", () => {
    let a = toggleRole(emptyAccess, "doctor");
    a = togglePage(a, page("/hospital/theatre"), KEYS);
    expect(openPages(a)).not.toContain("/hospital/theatre");
    expect(hiddenToSave(a)).toEqual(["/hospital/theatre"]);
    a = toggleRole(toggleRole(a, "doctor"), "doctor");
    expect(hiddenToSave(a)).toEqual([]);
  });

  it("ticking an extra page adds the role that opens it and only that page", () => {
    let a = toggleRole(emptyAccess, "doctor");
    const before = openPages(a);
    a = togglePage(a, page("/finance/books/billing"), KEYS);
    expect(a.roles).toContain("cashier");
    expect(openPages(a).filter((h) => !before.includes(h))).toEqual(["/finance/books/billing"]);
    // unticking it again takes the added role away
    a = togglePage(a, page("/finance/books/billing"), KEYS);
    expect(a.roles).toEqual(["doctor"]);
    expect(hiddenToSave(a)).toEqual([]);
  });

  it("blocks a hidden page's address but not a deeper page with its own entry", () => {
    expect(isPageHidden("/hospital/pharmacy", ["/hospital/pharmacy"])).toBe(true);
    expect(isPageHidden("/hospital/pharmacy/inventory", ["/hospital/pharmacy"])).toBe(false);
    expect(isPageHidden("/hospital/theatre/123", ["/hospital/theatre"])).toBe(true);
    // Roy Books for each company share /finance/books: blocked only when both are unticked
    expect(isPageHidden("/finance/books", ["/finance/books?company=RHL"])).toBe(false);
    expect(isPageHidden("/finance/books", ["/finance/books?company=RHL", "/finance/books?company=SCN"])).toBe(true);
    expect(isPageHidden("/hospital/theatre", [])).toBe(false);
  });
});

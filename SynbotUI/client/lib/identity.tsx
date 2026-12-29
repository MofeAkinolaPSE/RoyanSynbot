/**
 * Who this hospital is (stage 3, 28 Dec 2026): its companies and its branding, from Settings › Hospital identity.
 *
 * Every screen that names a company, draws a letterhead or lists the companies reads it here, never from the code, so
 * a new client is a few rows on its own server. code is what records carry (bill.entity); the main company is the
 * hospital itself, and a record with no company belongs to it. Branding left empty means "as the app ships".
 */
import { useQuery } from "@tanstack/react-query";
import React, { useEffect } from "react";
import { apiUrl } from "@/lib/api-base";
import { authClient } from "@/lib/auth-client";
import { ApiError } from "@/lib/api-client";

export type Company = {
  code: string;
  books_code: string | null;
  name: string;
  letterhead_name: string;
  short_name: string;
  kind: string;
  is_main: boolean;
  letterhead_of: string | null;
  address: string;
  contacts: string[];
  logo: string | null;
  colour: string | null;
  /** what it does differently (migration 377) */
  patient_card: boolean;
  follows_hmo_cover: boolean;
  cashier_edits: boolean;
  hmo_receipt_signature: boolean;
  /** the parts of Roy it runs as its own business: "imaging", "urology" */
  runs: string[];
  /** its own bill and receipt numbers (EYB-2027-000001, EYR-2027-01-0001); none: the main company's */
  bill_prefix?: string | null;
  receipt_prefix?: string | null;
};
export type NewCompany = {
  code: string; name: string; short_name?: string; letterhead_name?: string; kind: string; letterhead_of?: string | null;
  own_books: boolean; books_code?: string; bill_prefix?: string; receipt_prefix?: string;
};
export type Identity = { branding: { assistant_name: string; app_colour: string; login_photo?: string }; companies: Company[]; pages_off?: string[]; page_labels?: Record<string, string> };

const FALLBACK: Company = {
  code: "MAIN", books_code: null, name: "Hospital", letterhead_name: "HOSPITAL", short_name: "Hospital", kind: "hospital",
  is_main: true, letterhead_of: null, address: "", contacts: [], logo: null, colour: null,
  patient_card: true, follows_hmo_cover: true, cashier_edits: true, hmo_receipt_signature: true, runs: [],
};

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== "GET") {
    let t = authClient.getAccessToken();
    if (!t && (await authClient.refresh())) t = authClient.getAccessToken();
    if (!t) throw new ApiError("Session expired", 401, "session");
    headers.Authorization = `Bearer ${t}`;
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(apiUrl(`/admin/settings${path}`), { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) {
    let detail: any = null;
    try { detail = (await res.json())?.detail; } catch { /* not JSON */ }
    throw new ApiError(typeof detail === "string" ? detail : res.statusText || `Request failed (${res.status})`, res.status,
      res.status === 403 ? "permission" : res.status >= 500 ? "server" : "validation");
  }
  return res.json();
}

export const identityApi = {
  get: () => call<Identity>("GET", "/identity"),
  saveBranding: (b: Partial<Identity["branding"]>) => call<Identity>("PUT", "/branding", b),
  saveCompany: (code: string, c: Partial<Company>) => call<Identity>("PUT", `/companies/${code}`, c),
  addCompany: (c: NewCompany) => call<Identity>("POST", "/companies", c),
  savePages: (pages_off: string[], page_labels?: Record<string, string>) => call<Identity>("PUT", "/pages", { pages_off, page_labels }),
};

const EMPTY_LABELS: Record<string, string> = {};

export function useIdentity() {
  const { data } = useQuery({ queryKey: ["identity"], queryFn: identityApi.get, staleTime: 5 * 60_000, retry: 2 });
  const companies = data?.companies ?? [];
  const main = companies.find((c) => c.is_main) ?? companies[0] ?? FALLBACK;
  const company = (code?: string | null): Company => {
    const c = String(code ?? "").trim().toUpperCase();
    return companies.find((x) => x.code === c || x.books_code === c) ?? main;
  };
  return {
    loaded: !!data,
    /** Settings › Modules: the pages this hospital does not use, off everyone's menu. */
    pagesOff: data?.pages_off ?? [],
    /** Settings › Modules: this hospital's own names for pages ("/lab") and menu folders ("group:Clinical"). */
    pageLabels: data?.page_labels ?? EMPTY_LABELS,
    assistantName: data?.branding.assistant_name || "Roy",
    appColour: data?.branding.app_colour || "",
    /** The sign-in page's background photo (Royan: its reception); "" for none. */
    loginPhoto: data?.branding.login_photo || "",
    companies,
    main,
    company,
    /** The company whose letterhead a company's papers print on (its own unless it prints on another's). */
    letterheadOf: (code?: string | null): Company => {
      const c = company(code);
      return c.letterhead_of ? company(c.letterhead_of) : c;
    },
    /** The company that runs a part of Roy as its own business ("imaging", "urology"); the main company when none does. */
    running: (part: string): string => (companies.find((c) => c.runs?.includes(part)) ?? main).code,
    /** A bill or patient of another company than the main one: that company's short name, for a badge; else "". */
    badge: (code?: string | null): string => { const c = company(code); return c.is_main ? "" : c.short_name; },
    /** The companies with a letterhead of their own: the choices of the letterhead switch. */
    letterheads: companies.filter((c) => !c.letterhead_of),
  };
}

/** The main company's logo, or its short name in words where it has none; nothing until the identity has loaded. */
export function BrandLogo({ className, style }: { className?: string; style?: React.CSSProperties }) {
  const { loaded, main } = useIdentity();
  if (!loaded) return <div className={className} style={{ ...style, visibility: "hidden" }} aria-hidden />;
  if (main.logo) return <img src={main.logo} alt={main.name} className={className} style={style} />;
  return <span className="relative block text-center text-lg font-bold leading-tight text-white">{main.short_name}</span>;
}

/** "#1957A3" -> "213 73% 37%", the form the theme's colour variables take. */
export function hexToHsl(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return null;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

/** Puts the branding on the page: the tab's title and, when one is chosen, the app's main colour (light and dark). */
export function IdentityEffects() {
  const { loaded, assistantName, appColour, main } = useIdentity();
  useEffect(() => {
    if (loaded) document.title = `${assistantName} — ${main.name}`;
  }, [loaded, assistantName, main.name]);
  useEffect(() => {
    const id = "identity-colour";
    document.getElementById(id)?.remove();
    const hsl = appColour ? hexToHsl(appColour) : null;
    if (!hsl) return;
    const [h, s, l] = hsl;
    const tag = document.createElement("style");
    tag.id = id;
    tag.textContent = `:root{--primary:${h} ${s}% ${l}%;--ring:${h} ${s}% ${l}%}.dark{--primary:${h} ${s}% ${Math.min(l + 21, 72)}%;--ring:${h} ${s}% ${Math.min(l + 21, 72)}%}`;
    document.head.appendChild(tag);
  }, [appColour]);
  return null;
}

/**
 * Names the company of a bill or patient when it is not the main company ("Scancare", "Urology"), nothing otherwise.
 * children shapes it: <CompanyTag code={b.entity}>{(n) => <Badge>{n}</Badge>}</CompanyTag>; plain " · Scancare" by default.
 */
export function CompanyTag({ code, children }: { code?: string | null; children?: (name: string) => React.ReactNode }) {
  const name = useIdentity().badge(code);
  if (!name) return null;
  return <>{children ? children(name) : ` · ${name}`}</>;
}

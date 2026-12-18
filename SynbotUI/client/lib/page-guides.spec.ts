import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PAGE_GUIDES, getGuideForPage } from "./page-guides";
import { WALKTHROUGHS } from "./walkthroughs";

const CLIENT = path.resolve(__dirname, "..");
const source = (() => {
  const out: string[] = [];
  const walk = (d: string) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.tsx$/.test(e.name)) out.push(fs.readFileSync(p, "utf8"));
  });
  for (const d of ["pages", "components"]) walk(path.join(CLIENT, d));
  return out.join("\n").replace(/&amp;/g, "&");
})();

describe("page guides", () => {
  it("every part a guide lights up is still in the app, by its words or its mark", () => {
    const gone: string[] = [];
    for (const g of PAGE_GUIDES) for (const s of g.steps) {
      for (const w of [s.find, s.reveal]) if (w && !source.includes(w.replace(/^table:/, ""))) gone.push(`${g.id}: ${w}`);
      if (s.anchor && !source.includes(`data-tour-id="${s.anchor}"`) && !source.includes(`"data-tour-id": "${s.anchor}"`) && !source.includes(`"${s.anchor}" : undefined`)) gone.push(`${g.id}: #${s.anchor}`);
    }
    expect(gone, gone.join("\n")).toEqual([]);
  });

  it("every page in the app has a guide or a walkthrough of its own", () => {
    const app = fs.readFileSync(path.join(CLIENT, "App.tsx"), "utf8");
    const pages = Array.from(app.matchAll(/<Route\s+path="([^"]+)"\s+element=\{(.+)/g)).filter(([, , el]) => !el.includes("<Navigate")).map((m) => m[1]);
    // no menu bar (print sheets, sign-in, the tablet and the waiting-room screen), or tools for administrators only
    const without = /print|invoice|claims-form|patient-card|login|register$|display|signing-tablet|\*|^\/agents|^\/workflow|reliability|explorer|synbot|:bucket/;
    const missing = pages.filter((p) => !without.test(p) && !getGuideForPage(p.replace(/:\w+/, "1"))
      && !WALKTHROUGHS.some((w) => w.homeRoute && p.startsWith(w.homeRoute)));
    expect(missing, missing.join("\n")).toEqual([]);
  });

  it("inpatients have their own guide, with the prescribed drugs, the bill and the discharge", () => {
    const g = getGuideForPage("/hospital/queue", "?kind=ipd")!;
    const t = g.steps.map((s) => s.title).join(" | ");
    for (const w of ["Prescribed drugs", "The bill so far", "Discharge"]) expect(t).toContain(w);
    expect(getGuideForPage("/hospital/queue")!.id).not.toBe(g.id);
  });

  it("nothing that saves is ever offered as a click", () => {
    expect(PAGE_GUIDES.flatMap((g) => g.steps).filter((s) => s.caution && s.action === "click")).toEqual([]);
  });
});

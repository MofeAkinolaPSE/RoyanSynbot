/**
 * A printed report, not a picture of the screen (client, 29 Dec 2026: "the print... just shows you exactly what the side
 * panel shows you, like a screenshot"). A clean A4 document opens in its own window and prints: the hospital's
 * letterhead (logo, name, address and phones from Settings › Hospital identity), the title and period, then the blocks -
 * key figures as boxes, charts, and tables with the header row in the hospital's colour, numbers right-aligned and a
 * bold total row. The same blocks give a CSV, so one section (Attendance alone) can go to a spreadsheet.
 */
import { totalsRow } from "./csv-totals";
import type { Company } from "@/lib/identity";

export type PrintBlock =
  | { kind: "kpis"; items: { label: string; value: string; sub?: string }[] }
  | { kind: "table"; title?: string; note?: string; columns: string[]; rows: (string | number | null | undefined)[][]; total?: boolean }
  | { kind: "chart"; title?: string; labels: string[]; series: { name: string; colour: string; values: number[] }[]; totals?: number[] }
  | { kind: "heading"; text: string }
  | { kind: "note"; text: string };

export type PrintDoc = { title: string; subtitle?: string; kind?: string; letterhead: Company; blocks: PrintBlock[]; landscape?: boolean };

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const isNum = (v: unknown) => /^[\s(₦$-]*[-+]?[\d,]+(\.\d+)?\s*%?\)?\s*$/.test(String(v ?? "").trim());

function chartSvg(b: Extract<PrintBlock, { kind: "chart" }>): string {
  const W = 900, H = 300, L = 56, R = 12, T = 22, B = 46;
  const stack = b.labels.map((_, i) => b.series.reduce((t, s) => t + (Number(s.values[i]) || 0), 0));
  const shown = b.totals ?? stack;
  const max = Math.max(1, ...stack, ...shown.map(Number));
  const mag = 10 ** Math.floor(Math.log10(max / 4 || 1));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s * 4 >= max) ?? max / 4;
  const top = Math.ceil(max / step) * step;
  const pw = W - L - R, ph = H - T - B, slot = pw / Math.max(b.labels.length, 1), bw = Math.min(slot * 0.62, 46);
  let g = "";
  for (let k = 0; k <= top + 1e-9; k += step) {
    const y = T + ph - (ph * k) / top;
    g += `<line x1="${L}" x2="${L + pw}" y1="${y}" y2="${y}" stroke="#E5E7EB"/><text x="${L - 6}" y="${y + 4}" text-anchor="end" class="ax">${Math.round(k).toLocaleString()}</text>`;
  }
  b.labels.forEach((lab, i) => {
    const x = L + slot * i + (slot - bw) / 2;
    let y = T + ph;
    for (const s of b.series) {
      const v = Number(s.values[i]) || 0;
      if (v <= 0) continue;
      const h = (ph * v) / top;
      g += `<rect x="${x}" y="${y - h}" width="${bw}" height="${h}" fill="${s.colour}" stroke="#fff" stroke-width="0.6"/>`;
      y -= h;
    }
    if (Number(shown[i])) g += `<text x="${x + bw / 2}" y="${y - 4}" text-anchor="middle" class="ax dk">${Number(shown[i]).toLocaleString()}</text>`;
    g += `<text x="${x + bw / 2}" y="${T + ph + 14}" text-anchor="middle" class="ax dk">${esc(lab)}</text>`;
  });
  const used = b.series.filter((s) => s.values.some((v) => Number(v) > 0));
  let lx = L, legend = "";
  for (const s of used) {
    legend += `<rect x="${lx}" y="${H - 16}" width="10" height="10" fill="${s.colour}"/><text x="${lx + 14}" y="${H - 7}" class="ax dk">${esc(s.name)}</text>`;
    lx += 26 + s.name.length * 6.4;
  }
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg">${g}${legend}</svg>`;
}

function blockHtml(b: PrintBlock): string {
  switch (b.kind) {
    case "heading": return `<h2>${esc(b.text)}</h2>`;
    case "note": return `<p class="note">${esc(b.text)}</p>`;
    case "kpis": return `<div class="kpis">${b.items.map((k) => `<div class="kpi"><b>${esc(k.value)}</b><span>${esc(k.label)}</span>${k.sub ? `<i>${esc(k.sub)}</i>` : ""}</div>`).join("")}</div>`;
    case "chart": return `<section class="keep">${b.title ? `<h3>${esc(b.title)}</h3>` : ""}${chartSvg(b)}</section>`;
    case "table": {
      const num = b.columns.map((_, i) => i > 0 && b.rows.some((r) => r[i] != null && r[i] !== "") && b.rows.every((r) => r[i] == null || r[i] === "" || r[i] === "—" || r[i] === "-" || isNum(r[i])));
      const cell = (v: unknown, i: number, tag: string) => `<${tag}${num[i] ? ' class="r"' : ""}>${esc(typeof v === "number" ? v.toLocaleString() : v ?? "")}</${tag}>`;
      const body = b.rows.map((r, n) => `<tr${b.total && n === b.rows.length - 1 ? ' class="tot"' : ""}>${b.columns.map((_, i) => cell(r[i], i, "td")).join("")}</tr>`).join("");
      return `<section>${b.title ? `<h3>${esc(b.title)}</h3>` : ""}${b.note ? `<p class="note">${esc(b.note)}</p>` : ""}<table><thead><tr>${b.columns.map((c, i) => cell(c, i, "th")).join("")}</tr></thead><tbody>${body}</tbody></table></section>`;
    }
  }
}

/** Opens the report in its own window and prints it. */
export function printDocument(d: PrintDoc): void {
  const w = window.open("", "_blank");
  if (!w) return;
  const lh = d.letterhead;
  const colour = lh.colour || "#1E3A5F";
  const logo = lh.logo ? (lh.logo.startsWith("data:") ? lh.logo : new URL(lh.logo, window.location.origin).href) : "";
  const wide = d.landscape ?? d.blocks.some((b) => b.kind === "table" && b.columns.length > 9);
  const now = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(d.title)}</title><style>
    @page { size: A4 ${wide ? "landscape" : "portrait"}; margin: 14mm 14mm 16mm; }
    * { box-sizing: border-box; }
    body { font-family: Calibri, "Segoe UI", Arial, sans-serif; color: #1F2A37; font-size: 11px; margin: 0; }
    .lh { display: flex; align-items: center; gap: 14px; border-bottom: 3px solid ${colour}; padding-bottom: 8px; margin-bottom: 14px; }
    .lh img { height: 54px; }
    .lh .who { margin-left: auto; text-align: right; }
    .lh .who b { display: block; font-size: 18px; color: ${colour}; letter-spacing: .5px; }
    .lh .who span { display: block; font-size: 10px; color: #6B7280; }
    h1 { font-size: 20px; color: ${colour}; margin: 0 0 2px; }
    .sub { font-size: 12px; margin: 0 0 2px; }
    .prep { font-size: 10px; color: #6B7280; margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid #D1D5DB; }
    h2 { font-size: 15px; color: ${colour}; border-bottom: 1.5px solid ${colour}; padding-bottom: 3px; margin: 18px 0 8px; break-after: avoid; }
    h3 { font-size: 12.5px; color: ${colour}; margin: 14px 0 4px; break-after: avoid; }
    .note { font-size: 10px; color: #6B7280; margin: 2px 0 6px; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 6px 0 10px; }
    .kpi { background: #EEF2F7; border-left: 3px solid ${colour}; padding: 8px 10px; break-inside: avoid; }
    .kpi b { display: block; font-size: 20px; color: ${colour}; }
    .kpi span { display: block; font-weight: 700; font-size: 10.5px; }
    .kpi i { display: block; font-style: normal; font-size: 9.5px; color: #6B7280; }
    table { width: 100%; border-collapse: collapse; margin: 4px 0 8px; font-size: 10.5px; }
    thead { display: table-header-group; }
    th { background: ${colour}; color: #fff; text-align: left; padding: 5px 7px; font-weight: 700; }
    td { padding: 4px 7px; border-bottom: 1px solid #E5E7EB; }
    tbody tr:nth-child(even) td { background: #F5F7FA; }
    tr { break-inside: avoid; }
    tr.tot td { font-weight: 700; background: #DCE6F0; border-top: 1.5px solid ${colour}; }
    .r { text-align: right; font-variant-numeric: tabular-nums; }
    .ax { font-size: 10px; fill: #6B7280; } .dk { fill: #374151; }
    .keep { break-inside: avoid; }
    .foot { margin-top: 18px; font-size: 9px; color: #9CA3AF; border-top: 1px solid #E5E7EB; padding-top: 4px; }
  </style></head><body>
    <div class="lh">${logo ? `<img src="${esc(logo)}" alt="">` : ""}<div class="who"><b>${esc(lh.letterhead_name || lh.name)}</b>${lh.address ? `<span>${esc(lh.address)}</span>` : ""}${lh.contacts?.length ? `<span>${esc(lh.contacts.slice(0, 3).join(" · "))}</span>` : ""}${d.kind ? `<span style="color:${colour};font-weight:700">${esc(d.kind)}</span>` : ""}</div></div>
    <h1>${esc(d.title)}</h1>${d.subtitle ? `<p class="sub">${esc(d.subtitle)}</p>` : ""}<p class="prep">Prepared ${esc(now)} · ${esc(lh.name)}</p>
    ${d.blocks.map(blockHtml).join("\n")}
    <p class="foot">${esc(lh.name)} · ${esc(d.title)} · printed ${esc(now)}</p>
    <script>window.onload = function () { setTimeout(function () { window.print(); }, 200); };</script>
  </body></html>`);
  w.document.close();
}

/** The same blocks' tables as a CSV file (each table under its title). */
export function downloadCsv(fileName: string, title: string, tables: { title?: string; columns: string[]; rows: (string | number | null | undefined)[][] }[]): void {
  const q = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines: string[] = [q(title), ""];
  tables.forEach((t, i) => {
    if (i) lines.push("");
    if (t.title && tables.length > 1) lines.push(q(t.title));
    lines.push(t.columns.map(q).join(","));
    for (const r of t.rows) lines.push(t.columns.map((_, j) => q(r[j])).join(","));
    const total = totalsRow(t.columns, t.rows);
    if (total) lines.push(total.map(q).join(","));
  });
  const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName.endsWith(".csv") ? fileName : `${fileName}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

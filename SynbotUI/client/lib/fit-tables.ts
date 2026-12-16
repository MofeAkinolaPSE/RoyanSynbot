/**
 * Every table fits its space (client, 16 Dec 2026: "zoomed in completely, I have to slide - it shouldn't work that way").
 *
 * A browser zoomed in is a narrower page, so this works by the room a table has, not by device:
 *   1. it fits: nothing changes;
 *   2. it is a little too wide: headings wrap and cells tighten ("snug");
 *   3. it still does not fit, or its columns would be a word wide: each row becomes a card, every value beside its
 *      column's name ("stack"). With 900px of room and more, every cell may wrap between words first ("tight"), so a
 *      wide table stays a table on a laptop; only one that still does not fit becomes cards. Nothing slides sideways.
 * Whatever the widths say, a heading is never broken inside a word ("Di-sc-ou-nt"): if one is, the next step is taken.
 * The look is in global.css (table[data-fit]). One watcher covers every table, so pages need nothing.
 * Opt out with data-no-fit on the table or around it (forms that must keep their printed layout).
 */
const ROOM_FOR_A_TABLE = 900;
const NARROWEST_COLUMN = 75;

type Fit = "" | "snug" | "tight" | "stack";

/** What a table should do with the room it has. `plain`, `snug` and `tight` are the widths it needs in those modes. */
export function chooseFit(room: number, plain: number, snug: () => number, tight: () => number, columns: number): Fit {
  if (room <= 0) return "";
  if (room < ROOM_FOR_A_TABLE && columns > 2 && columns * NARROWEST_COLUMN > room) return "stack";
  if (plain <= room + 1) return "";
  if (snug() <= room + 1 || columns < 2) return "snug";
  return room >= ROOM_FOR_A_TABLE && tight() <= room + 1 ? "tight" : "stack";
}

/** The heading over each column, taking headings that span several columns into account. */
export function columnLabels(table: HTMLTableElement): string[] {
  const rows = table.tHead?.rows;
  const labels: string[] = [];
  if (!rows?.length) return labels;
  for (const th of Array.from(rows[rows.length - 1].cells)) {
    const text = (th.textContent ?? "").replace(/\s+/g, " ").trim();
    for (let i = 0; i < th.colSpan; i++) labels.push(text);
  }
  return labels;
}

function label(table: HTMLTableElement) {
  const labels = columnLabels(table);
  for (const section of [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])]) {
    for (const row of Array.from(section.rows)) {
      let col = 0;
      for (const cell of Array.from(row.cells)) {
        const name = cell.colSpan > 1 ? "" : labels[col] ?? "";
        col += cell.colSpan;
        if (cell.getAttribute("data-label") !== name) cell.setAttribute("data-label", name);
        const text = (cell.textContent ?? "").trim();
        const blank = (text === "" || text === "—" || text === "-") && !cell.querySelector("input,button,select,textarea,svg,img,a");
        cell.toggleAttribute("data-blank", blank);
      }
    }
  }
}

const roomOf = (t: HTMLTableElement) => {
  const box = t.parentElement;
  if (!box) return 0;
  const s = getComputedStyle(box);
  return box.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
};

const visibleColumns = (t: HTMLTableElement) => {
  const row = t.tHead?.rows[t.tHead.rows.length - 1] ?? t.rows[0];
  return row ? Array.from(row.cells).filter((c) => c.offsetWidth > 0).reduce((n, c) => n + c.colSpan, 0) : 0;
};

/** True when a heading is so squeezed that one of its words runs onto a second line. */
function headingBroken(table: HTMLTableElement): boolean {
  for (const row of Array.from(table.tHead?.rows ?? [])) {
    const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
      for (const word of n.data.matchAll(/[^\s\-/]{2,}/g)) {
        const r = document.createRange();
        r.setStart(n, word.index!);
        r.setEnd(n, word.index! + word[0].length);
        const lines = new Set(Array.from(r.getClientRects()).filter((b) => b.width > 0).map((b) => Math.round(b.top)));
        if (lines.size > 1) return true;
      }
    }
  }
  return false;
}

function fit(table: HTMLTableElement) {
  if (!table.isConnected || table.closest('[data-no-fit], [role="grid"]')) return;
  table.removeAttribute("data-fit");
  const room = roomOf(table);
  if (room <= 0) return;
  const widthAs = (look: Fit) => () => { table.setAttribute("data-fit", look); return table.offsetWidth; };
  let mode = chooseFit(room, table.offsetWidth, widthAs("snug"), widthAs("tight"), visibleColumns(table));
  const show = () => { if (mode) table.setAttribute("data-fit", mode); else table.removeAttribute("data-fit"); };
  show();
  while (mode !== "stack" && headingBroken(table)) {
    mode = mode === "" ? "snug" : "stack";
    show();
  }
  if (mode === "stack") label(table);
}

let started = false;
export function startFittingTables() {
  if (started || typeof window === "undefined" || typeof ResizeObserver === "undefined") return;
  started = true;
  const due = new Set<HTMLTableElement>();
  const boxes = new WeakMap<Element, number>();
  let frame = 0;
  const flush = () => {
    frame = 0;
    const todo = Array.from(due);
    due.clear();
    for (const t of todo) {
      if (!t.isConnected) continue;
      const box = t.parentElement;
      if (box) { boxes.set(box, box.clientWidth); sizes.observe(box); }
      fit(t);
    }
  };
  const add = (t: HTMLTableElement | null | undefined) => { if (t) { due.add(t); frame ||= requestAnimationFrame(flush); } };
  // only a change of width matters: a table turning into cards changes its own height
  const sizes = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      if (!target.isConnected) { sizes.unobserve(target); boxes.delete(target); continue; }
      if (boxes.get(target) === target.clientWidth) continue;
      boxes.set(target, target.clientWidth);
      target.querySelectorAll<HTMLTableElement>(":scope > table").forEach(add);
    }
  });
  new MutationObserver((changes) => {
    for (const c of changes) {
      const at = c.target instanceof Element ? c.target : c.target.parentElement;
      add(at?.closest("table"));
      c.addedNodes.forEach((n) => {
        if (!(n instanceof Element)) return;
        if (n instanceof HTMLTableElement) add(n);
        n.querySelectorAll("table").forEach(add);
      });
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  // zooming is a resize of the window: look at every table again
  const all = () => document.querySelectorAll("table").forEach(add);
  window.addEventListener("resize", all);
  all();
}

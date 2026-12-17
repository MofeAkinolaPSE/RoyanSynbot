/**
 * Formatted report text (11 Dec 2026): bold, italic, underline, alignment, lists, sizes - Word-style formatting in
 * report writing. A text with no formatting is still stored as plain text (old reports, searches, the AI and every
 * plain-text reader keep working); a formatted one is stored as a small, sanitised piece of HTML. In formatted text a
 * raw newline is a line break, so code that joins sections with "\n" (e.g. "FINDINGS:") still works.
 */

const RICH_TAG = /<\/?(b|strong|i|em|u|s|strike|p|div|br|ul|ol|li|span|font|h[1-4]|blockquote|sub|sup|table|tbody|tr|td|th)\b[^>]*>/i;

/** Does this text carry formatting (HTML), or is it plain text? */
export const isRich = (s?: string | null): boolean => !!s && RICH_TAG.test(s);

const ALLOWED = new Set(["B", "STRONG", "I", "EM", "U", "S", "STRIKE", "P", "DIV", "BR", "UL", "OL", "LI", "SPAN", "FONT",
  "H1", "H2", "H3", "H4", "BLOCKQUOTE", "SUB", "SUP", "TABLE", "TBODY", "TR", "TD", "TH"]);
const DROP_WITH_CONTENT = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "TEMPLATE", "HEAD", "TITLE", "META", "LINK", "XML"]);
const STYLE_OK: Record<string, RegExp> = {
  "text-align": /^(left|right|center|justify)$/,
  "font-weight": /^(bold|bolder|normal|[1-9]00)$/,
  "font-style": /^(italic|normal)$/,
  "text-decoration": /^(underline|line-through|none)(\s+(underline|line-through))?$/,
  "text-decoration-line": /^(underline|line-through|none)(\s+(underline|line-through))?$/,
  "font-size": /^(\d{1,2}(\.\d)?(px|pt|em|rem)|x-small|small|medium|large|x-large)$/,
  "margin-left": /^\d{1,3}px$/,
  "padding-left": /^\d{1,3}px$/,
};

function cleanNode(node: Node, doc: Document): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) { child.remove(); continue; }
    const el = child as HTMLElement;
    if (DROP_WITH_CONTENT.has(el.tagName)) { el.remove(); continue; }
    cleanNode(el, doc);
    if (!ALLOWED.has(el.tagName)) {        // unknown tag (a, o:p from Word...): keep its text, drop the tag
      const frag = doc.createDocumentFragment();
      while (el.firstChild) frag.appendChild(el.firstChild);
      el.replaceWith(frag);
      continue;
    }
    const style = (el.getAttribute("style") ?? "").split(";").map((d) => d.split(":").map((x) => x.trim().toLowerCase()))
      .filter(([k, v]) => k && v && STYLE_OK[k]?.test(v)).map(([k, v]) => `${k}: ${v}`).join("; ");
    const align = el.getAttribute("align");
    const size = el.tagName === "FONT" ? el.getAttribute("size") : null;
    const span = el.tagName === "TD" || el.tagName === "TH" ? el.getAttribute("colspan") : null;
    for (const a of Array.from(el.attributes)) el.removeAttribute(a.name);
    if (style) el.setAttribute("style", style);
    if (align && /^(left|right|center|justify)$/i.test(align)) el.setAttribute("align", align.toLowerCase());
    if (size && /^[1-7]$/.test(size)) el.setAttribute("size", size);
    if (span && /^[1-9]$/.test(span)) el.setAttribute("colspan", span);
  }
}

/** Keep only formatting tags and a few safe styles: no scripts, links, images or event handlers. */
export function sanitizeHtml(html: string): string {
  if (typeof DOMParser === "undefined") return escapeHtml(richToPlain(html));
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  cleanNode(doc.body, doc);
  return doc.body.innerHTML;
}

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Decode &amp; &nbsp; ... in plain text (many reports imported from Hope carry them). */
export function decodeEntities(s: string): string {
  if (!/&[#a-z0-9]+;/i.test(s) || typeof document === "undefined") return s;
  const t = document.createElement("textarea");
  t.innerHTML = s;
  return t.value;
}

/** Plain text or formatted text -> HTML for the editor / viewer. */
export function toHtml(s?: string | null): string {
  const t = String(s ?? "").replace(/\r\n/g, "\n");
  if (!t) return "";
  if (isRich(t)) return sanitizeHtml(t.replace(/\n/g, "<br>"));
  return escapeHtml(decodeEntities(t)).replace(/\n/g, "<br>");
}

/** Formatted text -> plain text (one-line previews, copying into other plain fields). */
export function richToPlain(s?: string | null): string {
  const t = String(s ?? "");
  if (!isRich(t)) return decodeEntities(t);
  const withBreaks = t.replace(/<\/(td|th)>\s*(?=<t[dh])/gi, "    ").replace(/<\/tr>/gi, "\n").replace(/\n/g, "<br>")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/(p|div|h[1-4]|blockquote|li|ul|ol)>/gi, "\n");
  return decodeEntities(withBreaks.replace(/<[^>]+>/g, "")).replace(/\n{3,}/g, "\n\n").trim();
}

const FORMATTING = "table,b,strong,i,em,u,s,strike,font,ul,ol,h1,h2,h3,h4,blockquote,sub,sup,[style],[align]";

/** What the editor's content is stored as: plain text when nothing is formatted, else sanitised HTML on one line. */
export function fromEditor(el: HTMLElement): string {
  if (!el.querySelector(FORMATTING)) return (el.innerText ?? "").replace(/ /g, " ").replace(/\n$/, "");
  return sanitizeHtml(el.innerHTML).replace(/\n/g, " ");
}

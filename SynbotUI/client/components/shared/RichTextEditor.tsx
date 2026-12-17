import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, ClipboardPaste, Copy, Eraser, Indent, Italic, List, ListOrdered,
  Outdent, Redo2, Scissors, Strikethrough, Underline, Undo2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fromEditor, sanitizeHtml, toHtml, escapeHtml, richToPlain } from "@/lib/rich-text";

/**
 * Word-style report writing (11 Dec 2026): bold, italic, underline, strike-through, text size, alignment, bullet and
 * numbered lists, indent, undo / redo, clear formatting. Ctrl+B / I / U work as in Word; selecting text shows a small
 * formatting bar over it, and right-click opens the formatting menu (Shift + right-click for the browser's own menu,
 * e.g. spelling). Pasting from Word keeps bold / italic / underline / lists and drops the rest.
 *
 * The value is plain text while nothing is formatted, and sanitised HTML once something is (see lib/rich-text).
 */
export function RichTextEditor({ value, onChange, placeholder, minRows = 4, className, id, autoFocus, "data-tour-id": tourId }: {
  value: string; onChange: (v: string) => void; placeholder?: string; minRows?: number; className?: string; id?: string;
  autoFocus?: boolean; "data-tour-id"?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);         // the value this editor last sent up: don't reset the caret for it
  const [empty, setEmpty] = useState(!value);
  const [menu, setMenu] = useState<{ x: number; y: number; full: boolean } | null>(null);
  const [, force] = useState(0);                    // re-render the toolbar's on / off states

  // Load a value that came from outside (a template, the prefill, another order) - not one we just emitted.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || value === last.current) return;
    el.innerHTML = toHtml(value);
    last.current = value;
    setEmpty(!value);
  }, [value]);
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    const v = fromEditor(el);
    last.current = v;
    setEmpty(!el.innerText.trim() && !el.querySelector("li"));
    onChange(v);
  };
  const exec = (cmd: string, arg?: string) => {
    ref.current?.focus();
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand(cmd, false, arg);
    emit();
    force((n) => n + 1);
  };
  const on = (cmd: string) => { try { return document.queryCommandState(cmd); } catch { return false; } };
  const inEditor = () => {
    const s = window.getSelection();
    return !!s && s.rangeCount > 0 && !!ref.current?.contains(s.getRangeAt(0).commonAncestorContainer);
  };

  // The small bar over a selection (like Word's mini toolbar), positioned inside the editor's box.
  const showForSelection = () => {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !inEditor() || !wrap.current) { setMenu((m) => (m?.full ? m : null)); return; }
    const r = s.getRangeAt(0).getBoundingClientRect();
    const w = wrap.current.getBoundingClientRect();
    setMenu({ x: Math.max(0, Math.min(r.left - w.left, w.width - 330)), y: Math.max(0, r.top - w.top - 44), full: false });
  };
  useEffect(() => {
    const onSel = () => { force((n) => n + 1); if (!inEditor()) setMenu((m) => (m?.full ? m : null)); };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);
  useEffect(() => {
    if (!menu?.full) return;
    const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [menu?.full]);

  const onPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    const clean = html ? sanitizeHtml(html.replace(/<!--[\s\S]*?-->/g, "")) : escapeHtml(text).replace(/\r?\n/g, "<br>");
    document.execCommand("insertHTML", false, clean);
    emit();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab") return;
    e.preventDefault();
    const at = window.getSelection()?.anchorNode;
    const cell = (at instanceof Element ? at : at?.parentElement)?.closest("td,th");
    if (cell) {        // Tab goes to the next box of a table, as in Word
      const all = Array.from(cell.closest("table")!.querySelectorAll("td"));
      const next = all[all.indexOf(cell as HTMLTableCellElement) + (e.shiftKey ? -1 : 1)];
      if (next) { const r = document.createRange(); r.selectNodeContents(next); const s = window.getSelection(); s?.removeAllRanges(); s?.addRange(r); }
      return;
    }
    const inList = on("insertUnorderedList") || on("insertOrderedList");
    if (e.shiftKey) exec("outdent");
    else if (inList) exec("indent");
    else exec("insertText", "    ");     // a tab stop, as in Word
  };
  const copySel = async (cut: boolean) => {
    const s = window.getSelection()?.toString() ?? "";
    try { await navigator.clipboard.writeText(s); } catch { document.execCommand("copy"); }
    if (cut) exec("delete");
    setMenu(null);
  };
  const pasteText = async () => {
    setMenu(null);
    try { const t = await navigator.clipboard.readText(); ref.current?.focus(); document.execCommand("insertText", false, t); emit(); }
    catch { /* the browser refused clipboard access: Ctrl+V still works */ }
  };

  const B = ({ cmd, arg, title, children, active }: { cmd: string; arg?: string; title: string; children: ReactNode; active?: boolean }) => (
    <button type="button" title={title} tabIndex={-1}
      onMouseDown={(e) => { e.preventDefault(); exec(cmd, arg); }}
      className={cn("inline-flex h-7 min-w-7 items-center justify-center rounded px-1 text-foreground/80 hover:bg-muted hover:text-foreground",
        (active ?? on(cmd)) && "bg-primary/15 text-primary")}>
      {children}
    </button>
  );
  const Sep = () => <span className="mx-0.5 h-5 w-px bg-border" />;
  const ic = "h-4 w-4";
  const sizeSelect = (
    <select tabIndex={-1} title="Text size" className="h-7 rounded border bg-background px-1 text-xs"
      value="" onMouseDown={() => { /* keep the selection */ }}
      onChange={(e) => { if (e.target.value) exec("fontSize", e.target.value); }}>
      <option value="">Size</option><option value="2">Small</option><option value="3">Normal</option>
      <option value="4">Large</option><option value="5">Larger</option><option value="6">Heading</option>
    </select>
  );
  const basic = (
    <>
      <B cmd="bold" title="Bold (Ctrl+B)"><Bold className={ic} /></B>
      <B cmd="italic" title="Italic (Ctrl+I)"><Italic className={ic} /></B>
      <B cmd="underline" title="Underline (Ctrl+U)"><Underline className={ic} /></B>
      <B cmd="strikeThrough" title="Strike-through"><Strikethrough className={ic} /></B>
    </>
  );
  const aligns = (
    <>
      <B cmd="justifyLeft" title="Align left"><AlignLeft className={ic} /></B>
      <B cmd="justifyCenter" title="Centre"><AlignCenter className={ic} /></B>
      <B cmd="justifyRight" title="Align right"><AlignRight className={ic} /></B>
      <B cmd="justifyFull" title="Justify"><AlignJustify className={ic} /></B>
    </>
  );
  const lists = (
    <>
      <B cmd="insertUnorderedList" title="Bullet list"><List className={ic} /></B>
      <B cmd="insertOrderedList" title="Numbered list"><ListOrdered className={ic} /></B>
    </>
  );

  return (
    <div ref={wrap} className={cn("relative rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-1", className)}>
      {/* The toolbar, always there (like Word's ribbon) */}
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-0.5 rounded-t-md border-b bg-muted/40 px-1.5 py-1">
        {basic}<Sep />{sizeSelect}<Sep />{aligns}<Sep />{lists}
        <B cmd="outdent" title="Decrease indent" active={false}><Outdent className={ic} /></B>
        <B cmd="indent" title="Increase indent" active={false}><Indent className={ic} /></B>
        <Sep />
        <B cmd="undo" title="Undo (Ctrl+Z)" active={false}><Undo2 className={ic} /></B>
        <B cmd="redo" title="Redo (Ctrl+Y)" active={false}><Redo2 className={ic} /></B>
        <B cmd="removeFormat" title="Clear formatting" active={false}><Eraser className={ic} /></B>
      </div>
      <div className="relative">
        {empty && placeholder && (
          <div className="pointer-events-none absolute left-3 top-2 whitespace-pre-wrap text-muted-foreground/70">{placeholder}</div>
        )}
        <div ref={ref} id={id} data-tour-id={tourId} role="textbox" aria-multiline="true" contentEditable suppressContentEditableWarning
          spellCheck
          className="rich-text max-w-none overflow-y-auto px-3 py-2 outline-none"
          style={{ minHeight: `${Math.max(2, minRows) * 1.75}rem`, maxHeight: "70vh" }}
          onInput={emit} onPaste={onPaste} onKeyDown={onKeyDown}
          onMouseUp={showForSelection} onKeyUp={(e) => { if (e.shiftKey) showForSelection(); }}
          onBlur={() => setMenu((m) => (m?.full ? m : null))}
          onContextMenu={(e) => {
            if (e.shiftKey) return;            // Shift + right-click: the browser's own menu (spelling suggestions)
            e.preventDefault();
            const w = wrap.current!.getBoundingClientRect();
            setMenu({ x: Math.max(0, Math.min(e.clientX - w.left, w.width - 230)), y: e.clientY - w.top, full: true });
          }} />
      </div>

      {menu && !menu.full && (
        <div className="absolute z-20 flex items-center gap-0.5 rounded-md border bg-popover px-1 py-0.5 shadow-lg" style={{ left: menu.x, top: menu.y }}
             onMouseDown={(e) => e.preventDefault()}>
          {basic}<Sep />{aligns}<Sep />{lists}
        </div>
      )}
      {menu?.full && (
        <div className="absolute z-20 w-56 rounded-md border bg-popover p-1 text-sm shadow-lg" style={{ left: menu.x, top: menu.y }}
             onMouseDown={(e) => e.preventDefault()}>
          <div className="flex flex-wrap items-center gap-0.5 border-b pb-1">{basic}</div>
          <div className="flex flex-wrap items-center gap-0.5 border-b py-1">{aligns}</div>
          <div className="flex flex-wrap items-center gap-0.5 border-b py-1">{lists}{sizeSelect}</div>
          {[
            { label: "Cut", icon: <Scissors className={ic} />, run: () => void copySel(true) },
            { label: "Copy", icon: <Copy className={ic} />, run: () => void copySel(false) },
            { label: "Paste", icon: <ClipboardPaste className={ic} />, run: () => void pasteText() },
            { label: "Clear formatting", icon: <Eraser className={ic} />, run: () => { exec("removeFormat"); setMenu(null); } },
          ].map((a) => (
            <button key={a.label} type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted" onClick={a.run}>
              {a.icon}{a.label}
            </button>
          ))}
          <p className="px-2 pt-1 text-[10px] text-muted-foreground">Shift + right-click for spelling suggestions</p>
        </div>
      )}
    </div>
  );
}

/** Show report text as written: formatting when it has some, else plain text with its line breaks. */
export function RichText({ text, className }: { text?: string | null; className?: string }) {
  if (!text) return null;
  return <div className={cn("rich-text whitespace-pre-wrap", className)} dangerouslySetInnerHTML={{ __html: toHtml(text) }} />;
}

/** One-line previews (tables, summaries): the words without the formatting. */
export const plainPreview = (s?: string | null) => richToPlain(s);

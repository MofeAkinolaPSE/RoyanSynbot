import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export type PersonKind = "nurse" | "doctor" | "radiologist" | "any";

/**
 * A person's name, picked instead of typed (client, 17 Dec 2026): the hospital's own staff of that kind, whoever is
 * signed in first, then names typed here before. Someone who is not on the list can still be typed.
 * `prefillMe`: starts with the signed-in person when they are of that kind (a nurse collecting, a doctor explaining).
 */
export function StaffNameInput({ kind, value, onChange, placeholder, id, className, prefillMe, "aria-label": aria }: {
  kind: PersonKind; value: string; onChange: (name: string, staffId?: string | null) => void;
  placeholder?: string; id?: string; className?: string; prefillMe?: boolean; "aria-label"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);      // the whole list on opening; narrowed only once something is typed
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const { data } = useQuery({ queryKey: ["people", kind], queryFn: () => api.hospital.clinical.people(kind), staleTime: 300_000 });
  const people: any[] = data?.people ?? [];

  const filled = useRef(false);
  useEffect(() => {
    if (!prefillMe || filled.current || value || !people.length) return;
    filled.current = true;
    const me = people.find((p) => p.me);
    if (me) onChange(me.name, me.staff_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people.length, prefillMe]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const words = typed ? value.toLowerCase().replace(/^dr\.?\s+/, "").split(/\s+/).filter(Boolean) : [];
  const shown = people.filter((p) => words.every((w) => `${p.name} ${p.detail ?? ""}`.toLowerCase().includes(w))).slice(0, 60);
  const pick = (p: any) => { onChange(p.name, p.staff_id); setOpen(false); setTyped(false); };

  return (
    <div ref={box} className={cn("relative", className)}>
      <Input id={id} aria-label={aria} role="combobox" aria-expanded={open} autoComplete="off" className="h-9 pr-8" value={value}
        placeholder={placeholder ?? (kind === "nurse" ? "Choose the nurse" : kind === "doctor" ? "Choose the doctor" : "Choose or type a name")}
        onFocus={() => { setOpen(true); setTyped(false); setAt(0); }} onClick={() => setOpen(true)}
        onChange={(e) => { onChange(e.target.value, null); setTyped(true); setOpen(true); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, shown.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          else if (e.key === "Enter" && open && shown[at]) { e.preventDefault(); pick(shown[at]); }
          else if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); }
          else if (e.key === "Tab") setOpen(false);
        }} />
      <ChevronDown className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
      {open && shown.length > 0 && (
        <ul role="listbox" className="absolute z-50 mt-1 max-h-56 w-full min-w-[230px] overflow-y-auto rounded-md border bg-popover py-1 shadow-lg">
          {shown.map((p, i) => (
            <li key={`${p.staff_id ?? ""}${p.name}`} role="option" aria-selected={p.name === value}>
              <button type="button" tabIndex={-1} onClick={() => pick(p)} onMouseEnter={() => setAt(i)}
                className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm", i === at && "bg-muted")}>
                <span className="min-w-0 flex-1 truncate">{p.name}{p.me && <span className="ml-1 text-xs font-medium text-primary">you</span>}</span>
                {p.detail && <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{p.detail}</span>}
                {p.name === value && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

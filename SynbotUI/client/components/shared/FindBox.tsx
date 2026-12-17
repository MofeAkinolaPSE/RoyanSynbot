/**
 * A search box over a list already on the screen (client, 17 Dec 2026: every list needs one). Words can be in any
 * order; they are looked for in everything the row says, and in the patient's card number.
 *
 *   const find = useFind("Name, MRN, card or queue number");
 *   {find.box}   ...   find.only(rows).map(...)
 */
import { useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { cardOf } from "@/components/shared/Mrn";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const said = (row: any): string => {
  if (row == null) return "";
  if (Array.isArray(row)) return row.map(said).join(" ");
  if (typeof row !== "object") return String(row);
  const own = Object.values(row).filter((v) => typeof v === "string" || typeof v === "number").join(" ");
  return `${own} ${cardOf(row.mrn ?? row.patient_mrn) ?? ""}`;
};

export function useFind(placeholder: string, className?: string): { box: ReactNode; term: string; only: <T>(rows: T[]) => T[] } {
  const [text, setText] = useState("");
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return {
    term: text.trim(),
    only: (rows) => (words.length ? rows.filter((r) => { const s = said(r).toLowerCase(); return words.every((w) => s.includes(w)); }) : rows),
    box: (
      <div className={cn("relative w-full max-w-md", className)}>
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input className="h-9 pl-8 pr-8" placeholder={placeholder} aria-label={placeholder} value={text} onChange={(e) => setText(e.target.value)} />
        {text && <button type="button" aria-label="Clear the search" className="absolute right-2 top-2.5 text-muted-foreground hover:text-foreground" onClick={() => setText("")}><X className="h-4 w-4" /></button>}
      </div>
    ),
  };
}

/** Finding a patient in a clinic's queue (the MD, 19 Dec 2026): by name, hospital or card number, phone or ticket. Somebody who
 *  is not in the queue today is found in the hospital's records, one press from their page. */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Loader2, Search, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cardOf, Mrn } from "@/components/shared/Mrn";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/** Every word typed is somewhere in who this is. */
export const inQueue = (e: any, term: string) => {
  const t = `${e.patient_name ?? ""} ${e.mrn ?? ""} ${cardOf(e.mrn) ?? ""} ${e.phone ?? e.patient?.phone ?? ""} ${e.queue_number ?? ""}`.toLowerCase();
  return term.toLowerCase().split(/\s+/).filter(Boolean).every((w) => t.includes(w));
};

export function QueueSearch({ value, onChange, shown, className }: { value: string; onChange: (v: string) => void; /** how many in the queue match */ shown: number; className?: string }) {
  const navigate = useNavigate();
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(value.trim()), 350); return () => clearTimeout(t); }, [value]);
  const look = value.trim().length >= 2 && shown === 0;
  const { data, isFetching } = useQuery({ queryKey: ["queue-search", term], queryFn: () => api.hospital.patients.search(term), enabled: look && term.length >= 2, staleTime: 60_000 });
  const people: any[] = (Array.isArray(data) ? data : data?.patients ?? []).slice(0, 8);
  return (
    <div className={cn("w-full max-w-md", className)} data-tour-id="clinic-search">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input className="h-9 px-9 text-sm" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Find a patient: name, card number or phone" aria-label="Find a patient" />
        {value && <Button size="icon" variant="ghost" className="absolute right-1 top-1 h-7 w-7" aria-label="Clear the search" onClick={() => onChange("")}><X className="h-4 w-4" /></Button>}
      </div>
      {look && (
        <div className="mt-1.5 rounded-md border bg-card text-sm">
          <p className="flex items-center gap-2 px-3 py-2 text-muted-foreground">{isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {people.length ? "Not in this queue now. In the hospital's records:" : isFetching || term !== value.trim() ? "Not in this queue now. Looking in the hospital's records…" : "Nobody by that name, number or phone."}</p>
          {people.map((p) => (
            <button key={p.id} type="button" className="flex w-full items-center justify-between gap-2 border-t px-3 py-1.5 text-left hover:bg-muted" onClick={() => navigate(`/hospital/patients/${p.mrn}`)}>
              <span className="min-w-0"><span className="font-medium">{[p.first_name, p.middle_name, p.last_name].filter(Boolean).join(" ") || p.patient_name || p.name}</span> <span className="text-xs text-muted-foreground"><Mrn v={p.mrn} /></span></span>
              <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-primary">Open record <ExternalLink className="h-3 w-3" /></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

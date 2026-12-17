/**
 * What this patient's HMO (or staff scheme) covers, and the price agreed with it (client, 17 Dec 2026): what it does
 * not cover, and a search for anything else. Shown where a service is chosen or checked: the front desk, the doctor's
 * orders, the HMO Desk and the patient's HMO page. The terms themselves are edited in HMO administration > Service
 * Catalog. Renders nothing for a private patient.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Search, ShieldCheck, XCircle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

export function HmoCover({ patientId, encounterId, className }: { patientId: number | string; encounterId?: number | string; className?: string }) {
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 300); return () => clearTimeout(t); }, [text]);
  const { data } = useQuery({
    queryKey: ["patient-hmo-terms", String(patientId), String(encounterId ?? ""), term],
    queryFn: () => api.hospital.coverage.patientHmoTerms(patientId, { encounter_id: encounterId, q: term }),
    enabled: !!patientId, placeholderData: (old: any) => old, staleTime: 60_000,
  });
  if (!data?.hmo) return null;
  const out: any[] = data.not_covered;
  const rows: any[] = term ? data.rows : [];
  return (
    <section className={cn("space-y-2 rounded-md border p-3 text-sm", className)}>
      <p className="flex flex-wrap items-center gap-1.5 font-semibold"><ShieldCheck className="h-4 w-4 text-primary" /> What {data.hmo.name} covers
        {data.hmo.plan && <span className="font-normal text-muted-foreground">· {data.hmo.plan}</span>}</p>
      <p className="text-muted-foreground">
        {out.length === 0 ? "Nothing is marked as not covered." : <><span className="font-medium text-red-700 dark:text-red-400">Not covered, the patient pays:</span> {out.map((r) => r.name).join("; ")}.</>}
      </p>
      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
        <Input className="h-9 pl-8" placeholder="Check a service or test" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {term && (rows.length === 0 ? <p className="text-muted-foreground">Nothing matches.</p> : (
        <ul className="max-h-56 divide-y overflow-y-auto rounded-md border">
          {rows.map((r) => (
            <li key={`${r.kind}:${r.id}`} className="flex items-center justify-between gap-3 px-2.5 py-1.5">
              <span className="min-w-0">{r.name}{(r.payer_name || r.payer_code) && <span className="block text-xs text-muted-foreground">{[r.payer_name, r.payer_code].filter(Boolean).join(" · ")}</span>}</span>
              {r.covered === false
                ? <span className="flex shrink-0 items-center gap-1 text-red-700 dark:text-red-400"><XCircle className="h-3.5 w-3.5" /> Patient pays {naira(r.list_price)}</span>
                : <span className="flex shrink-0 items-center gap-1 text-green-700 dark:text-green-400"><CheckCircle2 className="h-3.5 w-3.5" /> {naira(r.price ?? r.list_price)}{r.price == null && <span className="text-xs text-muted-foreground">list price</span>}</span>}
            </li>
          ))}
        </ul>
      ))}
    </section>
  );
}

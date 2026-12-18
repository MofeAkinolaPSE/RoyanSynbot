import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { naira } from "@/components/billing/billing-shared";
import { api } from "@/lib/api-client";

export type EarlierVisit = { encounter_id: number; at: string; hmo_share: number; services: string[] };

/** The patient's earlier HMO visits never signed for. One signature can cover them too, when the patient agrees
 *  (client, 18 Dec 2026): all are ticked, and the patient takes off any they do not agree to. */
export function EarlierUnsigned({ visits, off, onOff, large = false }: { visits: EarlierVisit[]; off: number[]; onOff: (ids: number[]) => void; large?: boolean }) {
  if (!visits.length) return null;
  return (
    <div className={large ? "rounded-xl border-2 border-amber-400 bg-amber-50 px-5 py-4 text-slate-900" : "rounded-md border border-amber-400 bg-amber-50 p-3 text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100"}>
      <p className={large ? "text-lg font-semibold" : "text-sm font-semibold"}>{visits.length === 1 ? "An earlier visit was not signed for" : `${visits.length} earlier visits were not signed for`}</p>
      <p className={large ? "text-base text-slate-600" : "text-xs"}>This signature also goes on {visits.length === 1 ? "it" : "them"}. Untick any the patient does not agree to.</p>
      <ul className={large ? "mt-2 space-y-2" : "mt-1.5 space-y-1"}>
        {visits.map((v) => (
          <li key={v.encounter_id}>
            <label className={`flex items-start gap-3 ${large ? "py-1 text-lg" : "text-sm"}`}>
              <input type="checkbox" className={large ? "mt-1 h-6 w-6 shrink-0" : "mt-0.5 h-4 w-4 shrink-0"} checked={!off.includes(v.encounter_id)}
                onChange={(e) => onOff(e.target.checked ? off.filter((x) => x !== v.encounter_id) : [...off, v.encounter_id])} />
              <span className="min-w-0 flex-1"><span className="font-semibold">{new Date(v.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span>
                {v.services?.length ? <span className="break-words">: {v.services.join(", ")}</span> : null}</span>
              <span className="shrink-0 font-semibold tabular-nums">{naira(v.hmo_share)}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The same, fetched for a visit signed on a staff screen. `onAlso` gets the visits still ticked. */
export function EarlierUnsignedOf({ encounterId, off, onOff, onAlso }: { encounterId: number | string; off: number[]; onOff: (ids: number[]) => void; onAlso: (ids: number[]) => void }) {
  const { data } = useQuery({ queryKey: ["hmo-earlier-unsigned", String(encounterId)], queryFn: () => api.hospital.coverage.hmoEarlierUnsigned(encounterId) });
  const visits: EarlierVisit[] = data?.visits ?? [];
  const also = visits.map((v) => v.encounter_id).filter((id) => !off.includes(id)).join(",");
  useEffect(() => { onAlso(also ? also.split(",").map(Number) : []); }, [also]); // eslint-disable-line react-hooks/exhaustive-deps
  return <EarlierUnsigned visits={visits} off={off} onOff={onOff} />;
}

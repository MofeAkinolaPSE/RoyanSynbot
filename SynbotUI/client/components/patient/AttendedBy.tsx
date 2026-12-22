/**
 * Who attended to the patient on this visit, on the patient's page, filled in by itself (client, 22 Dec 2026): the
 * front desk officer who checked them in and every nurse who took vitals, gave a drug or wrote on the chart.
 */
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";

const time = (at?: string | null) =>
  at ? new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

export function AttendedBy({ encounterId }: { encounterId: number | string }) {
  const { data } = useQuery({
    queryKey: ["attended-by", String(encounterId)], staleTime: 60_000,
    queryFn: () => api.hospital.queue.attendedBy(encounterId),
  });
  if (!data || (!data.front_desk && !data.nurses.length)) return null;
  return (
    <span className="mt-0.5 block text-xs text-foreground/80" data-tour-id="attended-by">
      {data.front_desk && (
        <span title={data.front_desk.at ? `Checked in ${time(data.front_desk.at)}` : undefined}>
          Front desk: <strong className="font-medium">{data.front_desk.name}</strong>
        </span>
      )}
      {data.front_desk && data.nurses.length > 0 && " · "}
      {data.nurses.length > 0 && (
        <span>
          {data.nurses.length === 1 ? "Nurse" : "Nurses"}:{" "}
          {data.nurses.map((n, i) => (
            <span key={n.name} title={`${n.did.join(", ")}${n.at ? ` · last ${time(n.at)}` : ""}`}>
              {i > 0 && ", "}<strong className="font-medium">{n.name}</strong> <span className="text-muted-foreground">({n.did.join(", ")})</span>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

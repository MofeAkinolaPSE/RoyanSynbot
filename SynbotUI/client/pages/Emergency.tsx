/** The emergencies: open ones first, then the last thirty. One of them on its own page is the board (components/emergency). */
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Siren } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { EmergencyTypesEditor } from "@/components/emergency/EmergencyTypesEditor";
import { useEmergencies } from "@/components/emergency/EmergencyAlert";
import { EmergencyBoard, ran } from "@/components/emergency/EmergencyBoard";
import { EmergencyButton } from "@/components/shared/EmergencyButton";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/workspace/PageHeader";
import { api } from "@/lib/api-client";

const when = (at: string) => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function Emergency() {
  const { id } = useParams();
  return id ? <EmergencyBoard key={id} id={id} /> : <List />;
}

function List() {
  const { roles } = useAuth();
  const { data } = useEmergencies();
  const recentQ = useQuery({ queryKey: ["emergency-recent"], queryFn: () => api.hospital.emergency.recent() });
  const open: any[] = data?.emergencies ?? [];
  const past: any[] = Array.isArray(recentQ.data) ? recentQ.data : (recentQ.data?.emergencies ?? []);
  return (
    <div className="space-y-5">
      <PageHeader icon={Siren} title="Emergencies" subtitle="Open ones first, then the last thirty" actions={<><EmergencyButton /><ShowMeHow only={["emergency"]} /></>} />
      {open.length === 0 ? <p className="text-sm text-muted-foreground">No emergency is open.</p> : open.map((e) => (
        <Link key={e.id} to={`/hospital/emergency/${e.id}`} className="flex flex-wrap items-center gap-3 rounded-lg border-2 border-red-600 p-3 text-sm hover:bg-muted">
          <Siren className="h-4 w-4 text-red-600" /><b>{e.patient_name}</b>
          <span className="min-w-0 flex-1">{[e.type_label, e.complaint, e.place].filter(Boolean).join(" · ")}</span><span>{ran(e.opened_at)}</span>
        </Link>
      ))}
      <Card>
        <CardHeader><CardTitle className="text-base">Past emergencies</CardTitle></CardHeader>
        <CardContent className="divide-y text-sm">
          {past.length === 0 && <p className="text-muted-foreground">None yet.</p>}
          {past.map((e) => (
            <Link key={e.id} to={`/hospital/emergency/${e.id}`} className="grid gap-x-4 py-2 hover:bg-muted sm:grid-cols-[9rem_1fr_1fr_11rem]">
              <span className="text-muted-foreground">{when(e.opened_at)}</span><span className="font-medium">{e.patient_name}</span>
              <span>{e.type_label ?? e.complaint ?? ""}</span>
              <span className="text-muted-foreground">{e.first_answer ? `First answer in ${ran(e.opened_at, e.first_answer)}` : "Nobody answered in the app"}</span>
            </Link>
          ))}
        </CardContent>
      </Card>
      {roles.some((r) => r === "admin" || r === "management") && <EmergencyTypesEditor />}
    </div>
  );
}

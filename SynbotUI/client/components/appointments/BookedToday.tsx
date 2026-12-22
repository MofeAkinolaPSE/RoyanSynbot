/** Front desk: who is booked today and has not come in yet. Check in opens the visit with their doctor and bills it. */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, CalendarPlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { BookAppointmentDialog, refreshAppointments } from "./BookAppointmentDialog";
import { lineAmount, registrationLine, TakeOffRegistration } from "@/components/frontdesk/RegistrationFee";
import { isoDay } from "./days";

/** What to tell the patient once they are checked in: ticket, doctor, room, and what to pay. */
export function arrivedMessage(r: any): string {
  const due = Number(r?.bill?.bill?.patient_balance ?? 0);
  return [
    r?.already_active ? "Already on the queue from an earlier visit today" : r?.queue_number && `Ticket ${r.queue_number}`,
    r?.doctor_name && `to see ${r.doctor_name}`,
    r?.consulting_room,
    due > 0 && `₦${due.toLocaleString()} to pay at the cashier first`,
    r?.bill?.error,
  ].filter(Boolean).join(" · ");
}

export function BookedToday() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [book, setBook] = useState(false);
  const [justIn, setJustIn] = useState<{ name: string; bill: any; amount: number } | null>(null);   // registration fee charged at check-in
  const today = isoDay(new Date());
  const q = useQuery({
    queryKey: ["booked-today", today], refetchInterval: 60_000,
    queryFn: () => api.hospital.appointments.calendar({ date_from: today, date_to: today }),
  });
  useRealtimeChannel("appointment_updates", () => { void qc.invalidateQueries({ queryKey: ["booked-today"] }); });
  const waiting: any[] = (q.data?.appointments ?? []).filter((a: any) => ["booked", "confirmed"].includes(a.status) && !a.external_source);
  const arrive = useMutation({
    mutationFn: (a: any) => api.hospital.appointments.arrive(String(a.id)),
    onSuccess: (r, a) => {
      refreshAppointments(qc);
      for (const k of ["fd-hospital-status", "doctors-today", "clinical-queue"]) void qc.invalidateQueries({ queryKey: [k] });
      toast({ title: `${a.patient_name ?? "Patient"} checked in`, description: arrivedMessage(r) });
      const reg = registrationLine((r as any)?.bill?.items);
      setJustIn(reg && (r as any).bill?.bill ? { name: a.patient_name ?? "Patient", bill: (r as any).bill.bill, amount: lineAmount(reg) } : null);
    },
    onError: (e: any) => toast({ title: "Could not check in", description: e.message, variant: "destructive" }),
  });
  return (
    <Card data-tour-id="frontdesk-booked">
      <CardHeader className="flex-row items-center gap-2 space-y-0 pb-2">
        <CalendarCheck className="h-4 w-4 text-muted-foreground" />
        <CardTitle className="text-sm">Booked today, not in yet ({waiting.length})</CardTitle>
        <Button size="sm" variant="outline" className="ml-auto h-7 gap-1 text-xs" onClick={() => setBook(true)}><CalendarPlus className="h-3.5 w-3.5" />Book</Button>
      </CardHeader>
      <CardContent className="max-h-72 space-y-1.5 overflow-y-auto pt-0">
        {justIn && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs">
            <span className="min-w-0 flex-1">{justIn.name}: registration fee ₦{justIn.amount.toLocaleString()} on bill {justIn.bill.bill_number}</span>
            <TakeOffRegistration billId={justIn.bill.id} amount={justIn.amount} className="bg-card" onDone={() => setJustIn(null)} />
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setJustIn(null)}>Keep it</Button>
          </div>
        )}
        {waiting.length === 0 && <p className="text-xs text-muted-foreground">{q.isLoading ? "Loading..." : "Nobody is waiting to be checked in."}</p>}
        {waiting.map((a) => (
          <div key={a.id} className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
            <span className="w-12 shrink-0 font-mono text-xs">{String(a.slot_time ?? "").slice(0, 5)}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate">{a.patient_name ?? a.mrn}</p>
              <p className="truncate text-xs text-muted-foreground">{a.doctor_name}</p>
            </div>
            <Button size="sm" variant="outline" className="h-7 text-xs" disabled={arrive.isPending} onClick={() => arrive.mutate(a)}>
              {arrive.isPending && arrive.variables?.id === a.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Check in"}
            </Button>
          </div>
        ))}
      </CardContent>
      <BookAppointmentDialog open={book} onOpenChange={setBook} />
    </Card>
  );
}

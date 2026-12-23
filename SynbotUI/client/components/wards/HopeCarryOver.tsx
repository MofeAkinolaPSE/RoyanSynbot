import { Mrn } from "@/components/shared/Mrn";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BedDouble, Check, ChevronRight, FlaskConical, HeartPulse, Loader2, Pill, Stethoscope, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { SectionLabel } from "@/components/shared/panel-shared";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";

/** Times from Hope come without a zone and are shown as Hope showed them. */
const when = (s?: string | null) =>
  s ? new Date(s).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "time not recorded";
const place = (r: any) => [r.ward_name, r.room_name, r.bed_label && `bed ${r.bed_label}`].filter(Boolean).join(" / ");

function NoteText({ note, empty }: { note: any; empty: string }) {
  if (!note) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <p className="text-xs text-muted-foreground">{when(note.at)}{note.by ? ` · ${note.by}` : ""}</p>
      {note.parts.map((p: any) => (
        <div key={p.label}>
          <p className="text-xs font-medium text-muted-foreground">{p.label}</p>
          <p className="whitespace-pre-wrap break-words">{p.text}</p>
        </div>
      ))}
    </div>
  );
}

function ReviewSheet({ row, onClose, onDone }: { row: any; onClose: () => void; onDone: (r: any) => void }) {
  const { toast } = useToast();
  const [bedId, setBedId] = useState<string>(row.bed_id ? String(row.bed_id) : "");
  const [complaint, setComplaint] = useState<string>(row.fill.chief_complaint);
  const [diagnosis, setDiagnosis] = useState<string>(row.fill.diagnosis);
  const [note, setNote] = useState("");
  const [leaving, setLeaving] = useState(false);
  const [reason, setReason] = useState("");

  const { data: bedData } = useQuery({ queryKey: ["available-beds"], queryFn: () => api.hospital.wards.availableBeds() });
  const beds: any[] = bedData?.beds ?? [];

  const fail = (title: string) => (e: any) => toast({ title, description: e.message, variant: "destructive" });
  const confirmMut = useMutation({
    mutationFn: () => api.hospital.wards.carryOverConfirm(row.stay_id, {
      bed_id: bedId ? Number(bedId) : null, chief_complaint: complaint, diagnosis, note: note.trim() || null,
    }),
    onSuccess: () => {
      toast({ title: `${row.name} is in the bed`, description: "The notes and vitals from Hope are on the stay. Take a fresh set of vitals; the doctor prescribes what should continue." });
      onDone(row);
    },
    onError: fail("Not confirmed"),
  });
  const leftMut = useMutation({
    mutationFn: () => api.hospital.wards.carryOverGoneHome(row.stay_id, reason.trim()),
    onSuccess: () => { toast({ title: `${row.name} taken off the list` }); onDone(row); },
    onError: fail("Not saved"),
  });
  const busy = confirmMut.isPending || leftMut.isPending;

  const v = row.vitals;
  const vitals = v ? [
    v.bp_systolic && v.bp_diastolic && `BP ${v.bp_systolic}/${v.bp_diastolic}`, v.pulse && `Pulse ${v.pulse}`,
    v.temperature && `Temp ${v.temperature}°C`, v.respiratory_rate && `RR ${v.respiratory_rate}`, v.spo2 && `SpO2 ${v.spo2}%`,
    v.blood_glucose && `Glucose ${v.blood_glucose}`, v.weight && `Weight ${v.weight} kg`,
  ].filter(Boolean).join(" · ") : "";
  const pending = [...row.results_pending.map((x: any) => ({ ...x, name: x.name ?? "Lab test (name not recorded)" })),
                   ...row.scans_pending.map((x: any) => ({ ...x, name: x.name ?? "Scan (name not recorded)" }))];

  return (
    <Sheet open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-2xl">
        <SheetHeader className="border-b px-5 py-4 text-left">
          <SheetTitle className="text-base">{row.name}</SheetTitle>
          <SheetDescription>
            {[row.mrn, row.age != null && `${row.age} years`, row.gender, row.blood_group, row.hmo].filter(Boolean).join(" · ")}
            <br />
            {place(row)} · in hospital since {when(row.admitted_at)}
            {row.moves.length > 0 && ` (moved from ${row.moves.map((m: any) => [m.ward, m.room !== m.ward && m.room].filter(Boolean).join(" ")).join(", then ")})`}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <div className={row.allergies.length
            ? "rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm"
            : "rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"}>
            <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-4 w-4" /> Allergies</p>
            <p>{row.allergies.length
              ? row.allergies.map((a: any) => a.allergen + (a.reaction ? ` (${a.reaction})` : "")).join(", ")
              : "None in Hope's allergy list. Ask the patient and read the notes."}</p>
          </div>

          <section className="space-y-2">
            <SectionLabel icon={<Stethoscope className="h-3.5 w-3.5" />} label="Doctor's latest note" />
            <NoteText note={row.doctor_note} empty="No doctor's note on this stay in Hope." />
          </section>
          <section className="space-y-2">
            <SectionLabel icon={<HeartPulse className="h-3.5 w-3.5" />} label="Nurse's latest note and vitals" />
            <NoteText note={row.nurse_note} empty="No nursing note on this stay in Hope." />
            <p className="text-sm">{vitals
              ? <>{vitals} <span className="text-muted-foreground">({when(v.at)})</span></>
              : <span className="text-muted-foreground">No vitals in Hope for this stay: use the paper chart.</span>}</p>
          </section>

          <section className="space-y-2">
            <SectionLabel icon={<Pill className="h-3.5 w-3.5" />} label="Drugs on this stay" />
            {row.orders.length > 0 && (
              <div className="rounded-md border text-sm">
                <p className="border-b px-3 py-1.5 text-xs font-medium text-muted-foreground">Ordered by the doctor (see the notes for the dose)</p>
                <ul className="divide-y">
                  {row.orders.map((o: any, i: number) => (
                    <li key={i} className="flex justify-between gap-3 px-3 py-1.5">
                      <span>{o.drug}{o.stopped && <Badge variant="secondary" className="ml-2">Stopped</Badge>}
                        <span className="block text-xs text-muted-foreground">{[o.every, o.days && `${o.days} day${o.days === 1 ? "" : "s"}`, o.instruction].filter(Boolean).join(" · ")}</span></span>
                      <span className="shrink-0 text-xs text-muted-foreground">{when(o.ordered_at)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {row.drugs.length > 0 ? (
              <div className="rounded-md border text-sm">
                <p className="border-b px-3 py-1.5 text-xs font-medium text-muted-foreground">Given out by the pharmacy, latest first</p>
                <ul className="divide-y">
                  {row.drugs.map((d: any) => (
                    <li key={d.drug} className="flex justify-between gap-3 px-3 py-1.5">
                      <span>{d.drug} <span className="text-muted-foreground">× {d.quantity}</span></span>
                      <span className="shrink-0 text-xs text-muted-foreground">last {when(d.last_at)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : <p className="text-sm text-muted-foreground">Nothing given out by the pharmacy on this stay.</p>}
            <p className="text-xs text-muted-foreground">For information: the doctor prescribes here what should continue.</p>
          </section>

          {(row.results.length > 0 || pending.length > 0) && (
            <section className="space-y-2">
              <SectionLabel icon={<FlaskConical className="h-3.5 w-3.5" />} label="Tests" />
              {pending.length > 0 && (
                <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-sm">
                  No result yet in Hope: {pending.map((x: any) => `${x.name}, asked ${when(x.at)}`).join("; ")}
                </p>
              )}
              {row.results.length > 0 && (
                <details className="rounded-md border text-sm">
                  <summary className="cursor-pointer px-3 py-1.5">{row.results.length} result{row.results.length === 1 ? "" : "s"}</summary>
                  <ul className="divide-y border-t">
                    {row.results.map((x: any, i: number) => (
                      <li key={i} className="px-3 py-1.5">
                        {x.name && <span className="font-medium">{x.name}: </span>}{x.value} {x.unit}
                        <span className="text-xs text-muted-foreground">{x.range ? ` (normal ${x.range})` : ""} · {when(x.at)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}

          <section className="space-y-3 rounded-md border bg-muted/30 p-3">
            <p className="text-sm font-medium">What goes on the visit (change anything that is wrong)</p>
            <div className="space-y-1">
              <Label className="text-xs">Bed</Label>
              <Select value={bedId} onValueChange={setBedId}>
                <SelectTrigger><SelectValue placeholder="Choose the bed the patient is in" /></SelectTrigger>
                <SelectContent>
                  {beds.map((b) => (
                    <SelectItem key={b.id} value={String(b.id)}>{[b.ward_name, b.room_name, `bed ${b.bed_number}`].filter(Boolean).join(" / ")}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {row.bed_note && !bedId && <p className="text-xs text-amber-700 dark:text-amber-400">{row.bed_note}</p>}
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="carry-complaint">Why they were admitted</Label>
              <Textarea id="carry-complaint" rows={3} value={complaint} onChange={(e) => setComplaint(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="carry-diagnosis">Diagnosis</Label>
              <Textarea id="carry-diagnosis" rows={2} value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)}
                placeholder="Not written in Hope; the doctor can add it later" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="carry-note">Condition now, drips, oxygen, anything the next shift needs (optional)</Label>
              <Textarea id="carry-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground">
              The room is charged here from now on.{row.room_nights > 0 && ` Hope charged ${row.room_nights} night${row.room_nights === 1 ? "" : "s"}, the last on ${when(row.room_charged_to)}.`}
            </p>
          </section>
        </div>

        <div className="border-t px-5 py-3">
          {leaving ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input className="min-w-48 flex-1" autoFocus value={reason} onChange={(e) => setReason(e.target.value)}
                aria-label="Why the patient is not here" placeholder="e.g. Discharged on Tuesday evening" />
              <Button variant="destructive" disabled={reason.trim().length < 3 || busy} onClick={() => leftMut.mutate()}>Take off the list</Button>
              <Button variant="ghost" disabled={busy} onClick={() => setLeaving(false)}>Back</Button>
            </div>
          ) : (
            <div className="flex justify-between gap-2">
              <Button variant="outline" disabled={busy} onClick={() => setLeaving(true)}>No longer here</Button>
              <Button className="gap-2" disabled={!bedId || busy} onClick={() => confirmMut.mutate()}>
                {confirmMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Confirm
              </Button>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Going live: the patients who were on the ward in Hope. The nurse checks each one and confirms, and the stay is here.
 *  Nothing is shown once the list is empty and the last decision is a week old. */
export function HopeCarryOver() {
  const { roles } = useAuth();
  const allowed = (roles ?? []).some((r: string) => ["nurse", "doctor", "admin"].includes(r));
  const qc = useQueryClient();
  const { toast } = useToast();
  const [openId, setOpenId] = useState<number | null>(null);
  const { data } = useQuery({
    queryKey: ["hope-carry-over"],
    queryFn: () => api.hospital.wards.carryOver(),
    enabled: allowed,
    refetchInterval: 60_000,
  });
  const waiting: any[] = data?.waiting ?? [];
  // once confirmed, a patient leaves this card (admin, 23 Dec 2026): only the last hour's are kept, to undo a slip
  const done: any[] = (data?.done ?? []).filter((r: any) => r.carry_at && Date.now() - new Date(r.carry_at).getTime() < 3_600_000);
  const open = waiting.find((r) => r.stay_id === openId);
  // confirmed by somebody else while this one was open
  useEffect(() => { if (openId != null && data && !open) setOpenId(null); }, [openId, data, open]);

  const refresh = () => {
    for (const key of ["hope-carry-over", "available-beds", "beds", "wards", "nurse-wards", "inpatient-queue"])
      void qc.invalidateQueries({ queryKey: [key] });
  };
  const undoMut = useMutation({
    mutationFn: (id: number) => api.hospital.wards.carryOverUndo(id),
    onSuccess: () => { toast({ title: "Back on the list" }); refresh(); },
    onError: (e: any) => toast({ title: "Could not undo it", description: e.message, variant: "destructive" }),
  });

  if (!allowed || (!waiting.length && !done.length)) return null;
  return (
    <Card className={waiting.length ? "border-amber-500/50" : undefined}>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <BedDouble className="h-4 w-4 text-amber-600" /> On the ward in Hope
          {waiting.length > 0 && <Badge variant="outline">{waiting.length} to confirm</Badge>}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {waiting.length ? "Open each patient, check the details against the bedside, and confirm." : "Everyone has been confirmed."}
        </p>
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y border-t">
          {waiting.map((r) => (
            <li key={r.stay_id}>
              <button type="button" onClick={() => setOpenId(r.stay_id)}
                className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-muted/40">
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{r.name} <span className="font-mono text-xs text-muted-foreground"><Mrn v={r.mrn} /></span></span>
                  <span className="line-clamp-1 break-words text-xs text-muted-foreground">
                    {place(r)} · since {when(r.admitted_at)}{r.fill.diagnosis && ` · ${r.fill.diagnosis}`}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-xs text-primary">Check <ChevronRight className="h-4 w-4" /></span>
              </button>
            </li>
          ))}
        </ul>
        {done.length > 0 && (
          <details className="border-t px-4 py-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer">{done.length} done in the last hour (Undo a slip here)</summary>
            <ul className="mt-1 space-y-1">
              {done.map((r) => (
                <li key={r.stay_id} className="flex items-center justify-between gap-2">
                  <span>{r.name} (<Mrn v={r.mrn} />): {r.carry_status === "confirmed" ? "confirmed" : `no longer here, ${r.carry_note}`}
                    {r.carry_by_name && ` by ${r.carry_by_name}`}, {new Date(r.carry_at).toLocaleString()}</span>
                  <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" disabled={undoMut.isPending} onClick={() => undoMut.mutate(r.stay_id)}>
                    <Undo2 className="h-3 w-3" /> Undo
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
      {open && <ReviewSheet key={open.stay_id} row={open} onClose={() => setOpenId(null)} onDone={() => { setOpenId(null); refresh(); }} />}
    </Card>
  );
}

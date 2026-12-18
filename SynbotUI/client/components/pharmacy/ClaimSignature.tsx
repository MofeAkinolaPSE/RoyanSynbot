import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, Tablet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthProvider";
import { EarlierUnsignedOf } from "@/components/hmo/EarlierUnsigned";
import { SignaturePad } from "@/components/pharmacy/SignaturePad";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { ClaimsForm } from "@/pages/HospitalInvoice";

/**
 * The claims form's signature at the pharmacy (walkthrough, 9 Dec 2026; made one flow by the client, 16 Dec 2026).
 * Opening this sends the form to the signing tablet by itself. The patient signs there and the form is complete: the
 * claim is settled, and nobody confirms it again (client, 18 Dec 2026). Only the patient's signature is on the form; the pharmacist confirms with one
 * click, kept on record with their name and the time.
 * Fallback: the patient signs on this screen. A private patient has no claims form, so nothing is sent.
 */
export function ClaimSignature({ encounterId, onClose }: { encounterId: number | string; onClose?: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { roles } = useAuth();
  const [here, setHere] = useState(false);          // signing on this screen instead
  const [file, setFile] = useState<File | null>(null);
  const [off, setOff] = useState<number[]>([]);     // earlier unsigned visits the patient did not agree to
  const [also, setAlso] = useState<number[]>([]);
  const [again, setAgain] = useState(false);        // the patient signs again on purpose
  const autoSent = useRef(false);
  const key = ["claim-signing", String(encounterId)];

  const { data: s, isLoading, error } = useQuery({
    queryKey: key,
    queryFn: () => api.hospital.coverage.signVisit(encounterId),
    refetchInterval: (q: any) => (q.state.data?.request?.status === "pending" && !q.state.data?.request?.lapsed ? 1_500 : 15_000),
    staleTime: 0,
  });
  const pending = s?.request?.status === "pending" && !s.request.lapsed;
  const signed = !!s?.signed_at && !again;
  const form = useQuery({
    queryKey: ["hospital-claims-form", `enc-${encounterId}`, s?.signed_at ?? null],
    queryFn: () => api.hospital.billing.claimsFormByEncounter(encounterId),
    enabled: !!s?.is_hmo && !s.drugs_to_post.length,
    placeholderData: (p: any) => p,
  });
  const reload = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ["hmo-desk"] });
  };
  const fail = (title: string) => (e: any) => toast({ title, description: e?.message, variant: "destructive" });

  const send = useMutation({
    mutationFn: (first: boolean) => api.hospital.coverage.signRequest(encounterId, "pharmacy", first),
    onSuccess: reload, onError: fail("Not sent to the tablet"),
  });
  const cancel = useMutation({
    mutationFn: () => api.hospital.coverage.signRequestCancel(s!.request.id),
    onSuccess: () => { setAgain(false); reload(); },
  });
  const save = useMutation({
    mutationFn: () => api.hospital.coverage.hmoDeskSignature(encounterId, file!, s?.signed_at ? [] : also),
    onSuccess: () => {
      if (pending) void api.hospital.coverage.signRequestCancel(s!.request.id);
      setHere(false); setFile(null); setAgain(false); reload();
    },
    onError: fail("Signature not saved"),
  });
  const pharmacist = useMutation({
    mutationFn: () => api.hospital.coverage.signAsPharmacist(encounterId),
    onSuccess: () => { toast({ title: "Confirmed", description: "Your name and the time are on record." }); reload(); },
    onError: fail("Not confirmed"),
  });

  // Opening the signature is the one click: the form goes to the tablet now.
  useEffect(() => {
    if (!s || autoSent.current) return;
    autoSent.current = true;
    if (s.is_hmo && !s.signed_at && !s.drugs_to_post.length && !pending) send.mutate(false);
  }, [s]); // eslint-disable-line react-hooks/exhaustive-deps
  // Signing again: done once a newer signature arrives.
  const signedAt = useRef<string | null>(null);
  useEffect(() => {
    if (again && s?.signed_at && s.signed_at !== signedAt.current) setAgain(false);
  }, [s?.signed_at, again]);

  const canSignAsPharmacist = roles.includes("pharmacist") || roles.includes("admin");

  if (isLoading) return <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Opening…</p>;
  if (error || !s) return <p className="py-6 text-sm text-red-600">The claims form could not be opened. {(error as any)?.message}</p>;
  if (!s.is_hmo) return <p className="rounded-md border p-3 text-sm text-muted-foreground">This patient is paying privately for this visit, so there is no claims form to sign.</p>;
  if (s.drugs_to_post.length) {
    return (
      <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
        <span className="font-semibold">Dispense first.</span> Still to be given or marked not given: {s.drugs_to_post.join(", ")}. The patient signs for what they received.
      </p>
    );
  }

  const step = (n: number, done: boolean, title: string, body: React.ReactNode) => (
    <li className="flex gap-3">
      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${done ? "bg-green-600 text-white" : "border-2 border-primary text-primary"}`}>
        {done ? <CheckCircle2 className="h-4 w-4" /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-2"><p className="font-semibold">{title}</p>{body}</div>
    </li>
  );
  const time = (t?: string | null) => (t ? new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  const ahead: any[] = s.request?.ahead ?? [];

  return (
    <section className="space-y-4 text-sm">
      <ol className="space-y-4">
        {step(1, signed, signed ? "The patient has signed" : "The patient signs", signed ? (
          <div className="flex flex-wrap items-center gap-3">
            {s.signature && <img src={s.signature} alt="Patient's signature" className="h-12 max-w-[200px] rounded border bg-white object-contain p-1" />}
            <span className="text-muted-foreground">{time(s.signed_at)}</span>
            <Button size="sm" variant="ghost" onClick={() => { signedAt.current = s.signed_at; setAgain(true); send.mutate(false); }}>Sign again</Button>
          </div>
        ) : here ? (
          <div className="space-y-2">
            {!s.signed_at && <EarlierUnsignedOf encounterId={encounterId} off={off} onOff={setOff} onAlso={setAlso} />}
            <SignaturePad onChange={setFile} />
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => { setHere(false); setFile(null); }}>Back</Button>
              <Button className="flex-1" disabled={!file || save.isPending} onClick={() => save.mutate()}>
                {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Save
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {pending || send.isPending ? (
              ahead.length > 0 ? (
                <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
                  The tablet is with {String(ahead[0].patient_name).split(" (")[0]}. This form comes up next.
                  <Button size="sm" variant="outline" className="ml-2 h-7" disabled={send.isPending} onClick={() => send.mutate(true)}>Show this one now</Button>
                </div>
              ) : (
                <p className="flex items-center gap-2 rounded-md border-2 border-primary/40 bg-primary/5 p-3 font-medium">
                  <Tablet className="h-5 w-5 text-primary" /> The form is on the tablet. Waiting for the patient to sign…
                  <Loader2 className="ml-auto h-4 w-4 animate-spin" />
                </p>
              )
            ) : (
              <div className="space-y-2">
                {s.request?.status === "cancelled" && <p className="text-muted-foreground">The form came back from the tablet without a signature.</p>}
                <Button className="w-full gap-1.5" onClick={() => send.mutate(false)}><Tablet className="h-4 w-4" /> Send to the tablet</Button>
              </div>
            )}
            {!s.tablet_on && (
              <p className="flex items-start gap-2 text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                No tablet is open at the pharmacy right now. Open the signing page on it and the form comes up, or sign on this screen.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setHere(true)}>Sign on this screen instead</Button>
              {pending && <Button size="sm" variant="ghost" onClick={() => cancel.mutate()}>Take it off the tablet</Button>}
              {again && !pending && <Button size="sm" variant="ghost" onClick={() => setAgain(false)}>Keep the signature already there</Button>}
            </div>
          </div>
        ))}
        {step(2, signed && !!s.pharmacist_signed_at, "The pharmacist confirms", !signed ? (
          <p className="text-muted-foreground">After the patient signs. Nothing to sign here: it is one click, kept on record.</p>
        ) : s.pharmacist_signed_at ? (
          <p className="text-muted-foreground">Confirmed by {s.pharmacist_name} · {time(s.pharmacist_signed_at)}</p>
        ) : canSignAsPharmacist ? (
          <Button className="w-full gap-1.5" disabled={pharmacist.isPending} onClick={() => pharmacist.mutate()}>
            {pharmacist.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Confirm the drugs were given as listed
          </Button>
        ) : <p className="text-muted-foreground">A pharmacist confirms this here.</p>)}
      </ol>

      {signed && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-green-600/40 bg-green-50 p-3 text-green-900 dark:bg-green-950/30 dark:text-green-200">
          <span className="font-medium">Claims form complete. Nothing more to confirm.</span>
          {onClose && <Button size="sm" onClick={onClose}>Done</Button>}
        </div>
      )}

      <div>
        <div className="mb-1 flex items-center justify-between">
          <p className="font-semibold">Claims form</p>
          <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" onClick={() => window.open(`#/hospital/encounter/${encounterId}/claims-form`, "_blank")}>
            <ExternalLink className="h-3.5 w-3.5" /> Open to print
          </Button>
        </div>
        <div className="overflow-x-auto rounded-md border bg-slate-100 p-1">
          {form.data ? <div><ClaimsForm f={form.data} embedded compact /></div>
            : <p className="p-6 text-center text-muted-foreground">{form.error ? "The form could not be shown." : "Loading the form…"}</p>}
        </div>
      </div>
    </section>
  );
}

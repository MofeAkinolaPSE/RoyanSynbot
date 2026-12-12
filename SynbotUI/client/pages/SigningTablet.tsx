import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, PenLine, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";
import { ClaimsForm } from "@/pages/HospitalInvoice";

/**
 * The signing tablet (walkthrough, 9 Dec 2026). A pen tablet at the pharmacy stays open on this page, signed in.
 * When the pharmacist presses "Send to signing tablet", the patient's name and what they are signing for appear here
 * with a large pad; the patient signs with the pen (or a finger) and taps Done. The signature goes straight onto the
 * visit's HMO claims form, and the pharmacist's screen shows it as signed.
 *
 * Open it at  https://<server>/#/signing-tablet  (add ?station=<name> if more than one desk has a tablet).
 */
export default function SigningTablet() {
  const station = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("station") || "pharmacy";
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["signing-station", station],
    queryFn: () => api.hospital.coverage.signStation(station),
    refetchInterval: 2_000,
  });
  const req = data?.request ?? null;
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 4000);
    return () => clearTimeout(t);
  }, [done]);

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 p-6 text-slate-900">
      <div className="mb-4 flex items-center justify-between">
        <span className="flex items-center gap-2 text-lg font-semibold"><PenLine className="h-5 w-5" /> Royan Hospital - patient signature</span>
        <span className="text-sm text-slate-500">Station: {station}</span>
      </div>
      {done ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <CheckCircle2 className="h-16 w-16 text-green-600" />
          <p className="text-2xl font-semibold">Thank you, {done}</p>
          <p className="text-slate-500">Your signature has been received. Please hand the tablet back.</p>
        </div>
      ) : !req ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-slate-500">
          <PenLine className="h-14 w-14 opacity-40" />
          <p className="text-xl">Waiting for the next signature</p>
          <p className="text-sm">The pharmacist sends it from the prescription's Signature tab.</p>
        </div>
      ) : (
        <Pad key={req.id} req={req} onSigned={() => { setDone(String(req.patient_name ?? "").split(" (")[0]); void qc.invalidateQueries({ queryKey: ["signing-station", station] }); }} />
      )}
    </div>
  );
}

function Pad({ req, onSigned }: { req: any; onSigned: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isClaim = req.purpose !== "receipt" && !!req.encounter_id;
  const form = useQuery({
    queryKey: ["signing-claims-form", req.encounter_id],
    queryFn: () => api.hospital.billing.claimsFormByEncounter(req.encounter_id),
    enabled: isClaim,
  });

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio;
    c.height = c.offsetHeight * ratio;
    const ctx = c.getContext("2d")!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#111";
  }, []);

  const pt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const clear = () => {
    const c = canvas.current;
    if (c) c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
  };
  const submit = async () => {
    const c = canvas.current;
    if (!c) return;
    setSaving(true);
    setError(null);
    try {
      await api.hospital.coverage.signComplete(req.id, c.toDataURL("image/png"));
      onSigned();
    } catch (e: any) {
      setError(e?.message ?? "The signature was not saved - please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-1 flex-col gap-3">
      <div className="rounded-lg bg-white p-4 shadow">
        <p className="text-2xl font-semibold">{req.patient_name}</p>
        <p className="text-slate-600">{req.summary}</p>
        <p className="mt-1 text-sm text-slate-500">
          {isClaim ? "Please read your claims form below, then sign at the bottom." : "By signing you confirm you received these services / drugs today."}
        </p>
      </div>
      {/* The client (11 Dec 2026): the HMO patient sees the whole claims form - what was actually given - before signing */}
      {isClaim && (
        <div className="rounded-lg border bg-slate-200/60 p-2">
          {form.isLoading && <p className="flex items-center gap-2 p-6 text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /> Loading the claims form…</p>}
          {form.error && <p className="p-6 text-red-600">The claims form could not be loaded. The pharmacist can show it on their screen.</p>}
          {form.data && <ClaimsForm f={form.data} embedded />}
        </div>
      )}
      {isClaim && <p className="text-center text-lg font-semibold">Sign here to confirm you received the drugs and services above</p>}
      <canvas ref={canvas}
        className={`${isClaim ? "h-[340px] shrink-0" : "min-h-[300px] flex-1"} w-full touch-none rounded-lg border-2 border-dashed border-slate-400 bg-white`}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; const ctx = e.currentTarget.getContext("2d")!; const p = pt(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); }}
        onPointerMove={(e) => { if (!drawing.current) return; const ctx = e.currentTarget.getContext("2d")!; const p = pt(e); ctx.lineTo(p.x, p.y); ctx.stroke(); if (empty) setEmpty(false); }}
        onPointerUp={() => { drawing.current = false; }} onPointerLeave={() => { drawing.current = false; }} />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-3">
        <Button variant="outline" className="h-14 flex-1 gap-2 text-lg" onClick={clear}><RotateCcw className="h-5 w-5" /> Clear</Button>
        <Button className="h-14 flex-[2] gap-2 text-lg" disabled={empty || saving} onClick={() => void submit()}>
          {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-5 w-5" />} Done - I have signed
        </Button>
      </div>
    </div>
  );
}

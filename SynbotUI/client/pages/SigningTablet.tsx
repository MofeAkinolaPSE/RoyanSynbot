import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, LogOut, PenLine, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthProvider";
import { EarlierUnsigned } from "@/components/hmo/EarlierUnsigned";
import { api } from "@/lib/api-client";

/**
 * The signing tablet (walkthrough, 9 Dec 2026; client, 16 Dec 2026). An iPad at the pharmacy stays open here, signed in
 * with its own account (role "Signing tablet"), which opens nothing else. When the pharmacist opens the patient's
 * signature, the whole claims form comes up here by itself; the patient taps the signature line, signs on the pad that
 * opens, and presses Save. The signature goes onto the claims form and the pharmacist's screen shows it.
 *
 * The screen is kept awake while this page is open (where the browser allows it; the iPad's Auto-Lock set to Never does
 * the same). The cashier's tablet is the same page with "Cashier" chosen, for receipts.
 */
const STATIONS = [{ key: "pharmacy", label: "Pharmacy" }, { key: "cashier", label: "Cashier" }];
const STORE = "signing-station";

/** Keep the screen on. The lock is dropped whenever the page is hidden, so it is asked for again when it comes back. */
function useScreenAwake() {
  useEffect(() => {
    let lock: any = null;
    let gone = false;
    const take = async () => {
      if (document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        const l = await (navigator as any).wakeLock?.request("screen");
        if (gone) void l?.release(); else lock = l;
      } catch { /* not allowed (low battery, old iPad): Auto-Lock = Never covers it */ }
    };
    void take();
    document.addEventListener("visibilitychange", take);
    document.addEventListener("pointerdown", take);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", take);
      document.removeEventListener("pointerdown", take);
      void lock?.release?.();
    };
  }, []);
}

export default function SigningTablet() {
  useScreenAwake();
  const { logout } = useAuth();
  const fromUrl = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("station");
  const [station, setStation] = useState(() => fromUrl || localStorage.getItem(STORE) || "pharmacy");
  const qc = useQueryClient();
  const { data, isError } = useQuery({
    queryKey: ["signing-station", station],
    queryFn: () => api.hospital.coverage.signStation(station),
    refetchInterval: 1_500,
    refetchIntervalInBackground: true,
    staleTime: 0,
  });
  const [done, setDone] = useState<string | null>(null);
  // What is on the screen stays until it is signed or taken back: the next patient's form never slides in under a pen.
  const req = data?.request ?? null;

  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 4000);
    return () => clearTimeout(t);
  }, [done]);

  // The page stays open for weeks: while nobody is signing and the server answers, load the newest version twice a day.
  const idle = !req && !done && !!data && !isError;
  useEffect(() => {
    if (!idle) return;
    const t = setTimeout(() => window.location.reload(), 12 * 3600_000);
    return () => clearTimeout(t);
  }, [idle]);

  const next = () => void qc.invalidateQueries({ queryKey: ["signing-station", station] });
  const choose = (k: string) => { localStorage.setItem(STORE, k); setStation(k); };

  if (done) {
    return (
      <Screen>
        <CheckCircle2 className="h-20 w-20 text-green-600" />
        <p className="text-3xl font-semibold">Thank you, {done}</p>
        <p className="text-lg text-slate-500">Your signature is saved. Please hand the tablet back.</p>
      </Screen>
    );
  }
  if (req) {
    return <ToSign key={req.id} req={req} onSigned={() => { setDone(String(req.patient_name ?? "").split(" (")[0]); next(); }} onDeclined={next} />;
  }
  return (
    <Screen foot={<>
        This tablet is at:
        {(STATIONS.some((s) => s.key === station) ? STATIONS : [...STATIONS, { key: station, label: station }]).map((s) => (
          <button key={s.key} type="button" onClick={() => choose(s.key)} aria-pressed={s.key === station}
            className={`rounded-full border px-4 py-1.5 ${s.key === station ? "border-slate-500 font-semibold text-slate-700" : "border-slate-300"}`}>{s.label}</button>
        ))}
        <button type="button" className="flex items-center gap-1 px-3 py-1.5" onClick={() => { if (window.confirm("Sign this tablet out? It will need its email and password to open again.")) void logout(); }}>
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      </>}>
      <img src="/royan-logo.png" alt="Royan Hospital" className="mb-4 h-20 w-auto object-contain" onError={(e) => { e.currentTarget.style.display = "none"; }} />
      <PenLine className="h-14 w-14 text-slate-300" />
      <p className="text-2xl font-medium text-slate-600">{isError ? "Reconnecting…" : "Ready for the next signature"}</p>
      <p className="max-w-md text-slate-400">
        {isError ? "The tablet cannot reach the hospital's server. It tries again by itself; check the Wi-Fi if this stays."
          : "The form to sign appears here by itself."}
      </p>
    </Screen>
  );
}

/* min-h-screen first: an older Android browser does not know dvh, the page collapsed and its lines lay over each other
   (client, 16 Dec 2026). The foot is a row of its own, so it can never cover the message. */
const Screen = ({ children, foot }: { children: React.ReactNode; foot?: React.ReactNode }) => (
  <div className="flex min-h-screen flex-col bg-slate-50 text-center text-slate-900 supports-[min-height:100dvh]:min-h-[100dvh]">
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">{children}</div>
    {foot && <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 p-4 text-sm text-slate-500">{foot}</div>}
  </div>
);

function ToSign({ req, onSigned, onDeclined }: { req: any; onSigned: () => void; onDeclined: () => void }) {
  const isClaim = req.purpose !== "receipt" && !!req.encounter_id;
  const [pad, setPad] = useState(!isClaim);
  const name = String(req.patient_name ?? "").split(" (")[0];
  const form = useQuery({
    queryKey: ["signing-claims-form", req.id],
    queryFn: () => api.hospital.coverage.signForm(req.id),
    enabled: isClaim,
    refetchOnWindowFocus: false,
  });
  const toShow = form.data;
  const [off, setOff] = useState<number[]>([]);      // earlier visits the patient does not agree to
  const earlier: any[] = toShow?.earlier_unsigned ?? [];
  const decline = () => {
    if (!window.confirm("Send this back without signing?")) return;
    void api.hospital.coverage.signDecline(req.id).finally(onDeclined);
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 supports-[min-height:100dvh]:min-h-[100dvh] text-slate-900">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b bg-white px-5 py-3 shadow-sm">
        <div className="min-w-0">
          <p className="truncate text-xl font-semibold">{name}</p>
          <p className="truncate text-sm text-slate-500">{isClaim ? "Please check what you received today, then sign" : req.summary}</p>
        </div>
        <button type="button" onClick={decline} className="shrink-0 rounded-md px-3 py-2 text-sm text-slate-500 underline-offset-2 hover:underline">Not my form</button>
      </div>
      {isClaim ? (
        <>
          <div className="flex-1 px-2 pb-2">
            {form.isLoading && <p className="flex items-center justify-center gap-2 p-16 text-lg text-slate-500"><Loader2 className="h-6 w-6 animate-spin" /> Opening your claims form…</p>}
            {form.error && (
              <div className="space-y-3 p-16 text-center">
                <p className="text-lg text-red-700">The claims form did not open.</p>
                <Button variant="outline" onClick={() => void form.refetch()}>Try again</Button>
              </div>
            )}
            {toShow && <ClaimToRead f={toShow} />}
            {earlier.length > 0 && <div className="mx-auto max-w-5xl pb-3"><EarlierUnsigned large visits={earlier} off={off} onOff={setOff} /></div>}
          </div>
          {toShow && (
            <div className="sticky bottom-0 border-t bg-white p-3 shadow-[0_-4px_12px_rgba(0,0,0,0.08)]">
              <Button className="h-16 w-full gap-3 text-xl" onClick={() => setPad(true)}><PenLine className="h-6 w-6" /> Tap to sign</Button>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6">
          <p className="max-w-xl text-center text-xl">{req.summary}</p>
          <Button className="h-16 gap-3 px-10 text-xl" onClick={() => setPad(true)}><PenLine className="h-6 w-6" /> Tap to sign</Button>
        </div>
      )}
      {pad && <PadSheet req={req} name={name} isClaim={isClaim} also={earlier.map((v) => v.encounter_id).filter((id) => !off.includes(id))} onClose={() => setPad(false)} onSigned={onSigned} />}
    </div>
  );
}

const money = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

/** The claims form as a patient reads it on the tablet (client, 17 Dec 2026): who they are, what was done, what they were
 *  given and the total, in large type. The printed form for the HMO keeps its own layout. */
function ClaimToRead({ f }: { f: any }) {
  const services: [string, any[]][] = [
    ["Consultation", f.consultation], ["Tests and scans", f.investigations], ["Procedures", f.procedures], ["Admission", f.admission], ["Other", f.other],
  ].filter(([, rows]) => (rows as any[] | undefined)?.length) as any;
  const drugs: any[] = f.medications ?? [];
  const about: [string, any][] = [
    ["HMO", f.hmo_name], ["Card number", f.health_card_no], ["Hospital number", f.mrn],
    ["Date", f.date_of_attendance && new Date(f.date_of_attendance).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "long", year: "numeric" })],
  ];
  const line = (key: string, name: React.ReactNode, detail: string, cost: any) => (
    <li key={key} className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0"><p className="text-lg font-medium leading-snug break-words">{name}</p>{detail && <p className="text-base text-slate-500">{detail}</p>}</div>
      <span className="shrink-0 text-lg tabular-nums">{Number(cost) ? money(cost) : ""}</span>
    </li>
  );
  const card = "rounded-xl bg-white px-5 py-4 shadow-sm";
  const head = "text-sm font-semibold uppercase tracking-wide text-slate-500";
  return (
    <div className="mx-auto max-w-5xl space-y-3 py-3">
      <div className={`${card} grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-4`}>
        {about.map(([k, v]) => <div key={k} className="min-w-0"><p className="text-sm text-slate-500">{k}</p><p className="text-lg font-semibold leading-snug break-words">{v || "-"}</p></div>)}
        {f.primary_diagnosis && <div className="col-span-full"><p className="text-sm text-slate-500">Treated for</p><p className="text-lg leading-snug">{f.primary_diagnosis}</p></div>}
      </div>
      <div className="grid items-start gap-3 landscape:grid-cols-2">
        <section className={card}>
          <h2 className={head}>Medicines you received</h2>
          <ul className="divide-y">
            {drugs.length ? drugs.map((m, i) => line(`d${i}`, m.name, [m.quantity ? `Quantity ${m.quantity}` : "", m.dosage, m.duration].filter(Boolean).join(" · "), m.cost))
              : <li className="py-3 text-lg text-slate-500">None on this visit</li>}
          </ul>
        </section>
        <section className={card}>
          <h2 className={head}>Services</h2>
          <ul className="divide-y">
            {services.length ? services.flatMap(([g, rows]) => rows.map((r, i) => line(`${g}${i}`, r.description, g, r.cost)))
              : <li className="py-3 text-lg text-slate-500">None on this visit</li>}
          </ul>
        </section>
      </div>
      <div className={`${card} flex items-center justify-between gap-4`}>
        <span className="text-xl font-semibold">Total sent to your HMO</span><span className="text-2xl font-bold tabular-nums">{money(f.total)}</span>
      </div>
      {(f.not_covered ?? []).length > 0 && (
        <section className={card}>
          <h2 className={head}>Not covered by your HMO (you pay for these)</h2>
          <ul className="divide-y">{f.not_covered.map((n: any, i: number) => line(`n${i}`, n.description, "", n.cost))}</ul>
        </section>
      )}
    </div>
  );
}

/** The pad that comes up over the form: sign, then Save. */
function PadSheet({ req, name, isClaim, also, onClose, onSigned }: { req: any; name: string; isClaim: boolean; also: number[]; onClose: () => void; onSigned: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const inked = useRef(false);
  const [empty, setEmpty] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prepare = useCallback(() => {
    const c = canvas.current;
    if (!c) return;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio;
    c.height = c.offsetHeight * ratio;
    const ctx = c.getContext("2d")!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 3.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#111";
    inked.current = false;
    setEmpty(true);
  }, []);
  // Turning the tablet changes the pad's size, which would stretch or lose the ink: start the pad again.
  useEffect(() => {
    prepare();
    window.addEventListener("resize", prepare);
    return () => window.removeEventListener("resize", prepare);
  }, [prepare]);

  const pt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const submit = async () => {
    const c = canvas.current;
    if (!c || !inked.current) return;
    setSaving(true);
    setError(null);
    try {
      await api.hospital.coverage.signComplete(req.id, trimmed(c), also);
      onSigned();
    } catch (e: any) {
      setError(e?.message ?? "The signature was not saved. Please press Save again.");
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/50">
      <div className="flex max-h-screen flex-col gap-3 rounded-t-2xl bg-white p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-2xl font-semibold">Sign here, {name}</p>
            <p className="text-slate-500">{isClaim ? "To confirm you received the drugs and services on the form." + (also.length ? ` It also goes on ${also.length} earlier visit${also.length === 1 ? "" : "s"}.` : "") : "To confirm this receipt."}</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} disabled={saving} className="rounded-full p-3 text-slate-500 hover:bg-slate-100"><X className="h-6 w-6" /></button>
        </div>
        <div className="relative">
          <canvas ref={canvas} className="h-[42vh] min-h-[180px] w-full touch-none select-none rounded-lg border-2 border-slate-400 bg-white"
            onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; const ctx = e.currentTarget.getContext("2d")!; const p = pt(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); }}
            onPointerMove={(e) => { if (!drawing.current) return; const ctx = e.currentTarget.getContext("2d")!; const p = pt(e); ctx.lineTo(p.x, p.y); ctx.stroke(); if (!inked.current) { inked.current = true; setEmpty(false); } }}
            onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }} />
          <div className="pointer-events-none absolute inset-x-10 bottom-12 border-b-2 border-dotted border-slate-300" />
        </div>
        {error && <p className="rounded-md bg-red-50 p-3 text-red-700">{error}</p>}
        <div className="flex gap-3">
          <Button variant="outline" className="h-16 flex-1 gap-2 text-lg" disabled={saving} onClick={prepare}><RotateCcw className="h-5 w-5" /> Clear</Button>
          <Button className="h-16 flex-[2] gap-2 text-xl" disabled={empty || saving} onClick={() => void submit()}>
            {saving ? <Loader2 className="h-6 w-6 animate-spin" /> : <CheckCircle2 className="h-6 w-6" />} Save
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The signature without the empty space around it, so it prints at a readable size on the form's signature line. */
function trimmed(c: HTMLCanvasElement): string {
  const { width: w, height: h } = c;
  const d = c.getContext("2d")!.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (d[(y * w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 <= x0 || y1 <= y0) return c.toDataURL("image/png");
  const m = 12;
  x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(w, x1 + m); y1 = Math.min(h, y1 + m);
  const scale = Math.min(1, 900 / (x1 - x0));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round((x1 - x0) * scale));
  out.height = Math.max(1, Math.round((y1 - y0) * scale));
  out.getContext("2d")!.drawImage(c, x0, y0, x1 - x0, y1 - y0, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

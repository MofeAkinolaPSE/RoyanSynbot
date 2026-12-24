import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, LogOut, PenLine, RotateCcw, Wifi, WifiOff, X } from "lucide-react";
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

// ── The link to the hospital's server (client, 24 Dec 2026: "can the tablet signing be local, not online") ─────────────────
// The tablet already talks only to the hospital's own server over the hospital's Wi-Fi; nothing goes through the internet.
// What failed was the Wi-Fi between the tablet and the server. So the page now (A) shows how good that link is and can test
// it, and (B) recovers by itself: it asks again the moment the Wi-Fi is back, reloads itself when it has been stuck, and a
// signature that could not be sent is kept on the tablet and sent as soon as the link returns, so nobody signs twice.
const OUTBOX = "signing-outbox";
type Waiting = { id: number; image: string; also: number[]; name: string; at: number };
const readOutbox = (): Waiting[] => { try { return JSON.parse(localStorage.getItem(OUTBOX) || "[]"); } catch { return []; } };
const writeOutbox = (l: Waiting[]) => { try { localStorage.setItem(OUTBOX, JSON.stringify(l)); } catch { /* full: it is retried from memory */ } };
/** No answer at all, or the server failing: worth sending again. A refusal (already signed, not allowed) is not. */
const linkTrouble = (e: any) => !e?.status || e.status === 0 || e.kind === "transport" || e.status >= 500;
type Link = { ms: number | null; lastOk: number; fails: number };
const linkState = (l: Link): "good" | "slow" | "down" => (l.fails >= 2 ? "down" : (l.ms ?? 0) > 1500 ? "slow" : "good");
/** Is Roy opened at an address inside the hospital (a private network address or a local name)? */
function insideHospital(host: string): boolean {
  const h = host.split(":")[0].toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".lan")) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export default function SigningTablet() {
  useScreenAwake();
  const { logout } = useAuth();
  const fromUrl = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("station");
  const [station, setStation] = useState(() => fromUrl || localStorage.getItem(STORE) || "pharmacy");
  const qc = useQueryClient();
  const [link, setLink] = useState<Link>({ ms: null, lastOk: Date.now(), fails: 0 });
  const { data, isError, refetch } = useQuery({
    queryKey: ["signing-station", station],
    queryFn: async () => {
      const t0 = performance.now();
      try {
        const r = await api.hospital.coverage.signStation(station);
        const ms = Math.round(performance.now() - t0);
        setLink((l) => (l.fails === 0 && l.ms != null && Math.abs(l.ms - ms) < 150 && Date.now() - l.lastOk < 10_000 ? l : { ms, lastOk: Date.now(), fails: 0 }));
        return r;
      } catch (e) {
        setLink((l) => ({ ...l, fails: l.fails + 1 }));
        throw e;
      }
    },
    refetchInterval: 1_500,
    refetchIntervalInBackground: true,
    staleTime: 0,
    retry: false,
  });
  const [done, setDone] = useState<{ name: string; queued: boolean } | null>(null);
  const [outbox, setOutbox] = useState<Waiting[]>(readOutbox);
  const [refused, setRefused] = useState<string | null>(null);
  const keep = (l: Waiting[]) => { writeOutbox(l); setOutbox(l); };

  // B: send what is waiting on the tablet; a refused one (already signed, taken back) leaves the list
  const sending = useRef(false);
  const flush = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      for (const w of readOutbox()) {
        try {
          await api.hospital.coverage.signComplete(w.id, w.image, w.also);
        } catch (e: any) {
          if (linkTrouble(e)) break;                        // still no link: try again shortly
          if (e?.status !== 409) setRefused(`${w.name}'s signature was not accepted (${e?.message ?? "refused"}). Ask them to sign again.`);
        }
        keep(readOutbox().filter((x) => x.id !== w.id));
      }
    } finally {
      sending.current = false;
    }
  }, []);
  useEffect(() => {
    if (!outbox.length) return;
    void flush();
    const t = setInterval(() => void flush(), 4000);
    return () => clearInterval(t);
  }, [outbox.length, flush]);

  // B: the Wi-Fi is back, or the tablet wakes up: ask at once instead of waiting
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") { void refetch(); void flush(); } };
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    return () => { window.removeEventListener("online", again); document.removeEventListener("visibilitychange", again); };
  }, [refetch, flush]);

  // What is on the screen stays until it is signed or taken back: the next patient's form never slides in under a pen.
  // One signed on this tablet and waiting to be sent is not shown again.
  const req = data?.request && !outbox.some((w) => w.id === data.request.id) ? data.request : null;

  // B: stuck for a minute with nothing on the screen: load the page again (at most every 3 minutes), as "close and reopen" did
  useEffect(() => {
    if (req || done) return;
    const t = setInterval(() => {
      const stuck = Date.now() - link.lastOk > 60_000;
      const last = Number(sessionStorage.getItem("signing-reloaded") || 0);
      if (stuck && navigator.onLine !== false && Date.now() - last > 180_000) {
        sessionStorage.setItem("signing-reloaded", String(Date.now()));
        window.location.reload();
      }
    }, 10_000);
    return () => clearInterval(t);
  }, [req, done, link.lastOk]);

  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 4000);
    return () => clearTimeout(t);
  }, [done]);

  // The page stays open for weeks: while nobody is signing and the server answers, load the newest version twice a day.
  const idle = !req && !done && !!data && !isError && !outbox.length;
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
        <p className="text-3xl font-semibold">Thank you, {done.name}</p>
        <p className="text-lg text-slate-500">{done.queued ? "Your signature is kept on this tablet and is sent by itself in a moment. Please hand the tablet back." : "Your signature is saved. Please hand the tablet back."}</p>
      </Screen>
    );
  }
  if (req) {
    const name = String(req.patient_name ?? "").split(" (")[0];
    return <ToSign key={req.id} req={req} link={link}
      onSigned={(w) => { if (w) keep([...readOutbox().filter((x) => x.id !== w.id), w]); setDone({ name, queued: !!w }); next(); }} onDeclined={next} />;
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
        <div className="basis-full" />
        <ConnectionCheck station={station} link={link} waiting={outbox.length} />
      </>}>
      <img src="/royan-logo.png" alt="Royan Hospital" className="mb-4 h-20 w-auto object-contain" onError={(e) => { e.currentTarget.style.display = "none"; }} />
      <PenLine className="h-14 w-14 text-slate-300" />
      <p className="text-2xl font-medium text-slate-600">{isError ? "Reconnecting…" : "Ready for the next signature"}</p>
      <p className="max-w-md text-slate-400">
        {isError ? "The tablet cannot reach the hospital's server. It tries again by itself and reloads itself if it stays stuck; check the Wi-Fi if this stays."
          : "The form to sign appears here by itself."}
      </p>
      {outbox.length > 0 && <p className="max-w-md rounded-md bg-amber-50 px-3 py-2 text-amber-800">{outbox.length} signature{outbox.length === 1 ? "" : "s"} kept on this tablet, sent as soon as the server answers.</p>}
      {refused && <p className="max-w-md rounded-md bg-red-50 px-3 py-2 text-red-700">{refused} <button type="button" className="underline" onClick={() => setRefused(null)}>OK</button></p>}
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

function ToSign({ req, link, onSigned, onDeclined }: { req: any; link: Link; onSigned: (kept?: Waiting) => void; onDeclined: () => void }) {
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
        <div className="flex shrink-0 items-center gap-2">
          <LinkDot link={link} />
          <button type="button" onClick={decline} className="rounded-md px-3 py-2 text-sm text-slate-500 underline-offset-2 hover:underline">Not my form</button>
        </div>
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
function PadSheet({ req, name, isClaim, also, onClose, onSigned }: { req: any; name: string; isClaim: boolean; also: number[]; onClose: () => void; onSigned: (kept?: Waiting) => void }) {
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
    const image = trimmed(c);
    try {
      await api.hospital.coverage.signComplete(req.id, image, also);
      onSigned();
    } catch (e: any) {
      if (linkTrouble(e)) {
        // the Wi-Fi dropped: the signature is kept on the tablet and sent when the link is back - the patient does not sign again
        onSigned({ id: Number(req.id), image, also, name, at: Date.now() });
        return;
      }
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

/** Green: answering quickly. Amber: slow Wi-Fi. Red: not reaching the server (it keeps trying). */
function LinkDot({ link }: { link: Link }) {
  const s = linkState(link);
  const [cls, words] = s === "good" ? ["bg-green-500", "Connected"] : s === "slow" ? ["bg-amber-500", "Slow Wi-Fi"] : ["bg-red-500", "Reconnecting"];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500" title={link.ms != null ? `The server answered in ${link.ms} ms` : undefined}>
      <span className={`h-2.5 w-2.5 rounded-full ${cls}`} /> {words}
    </span>
  );
}

/** A: what this tablet is connected to and how well, and a test anybody can run, with what to do about the result. */
function ConnectionCheck({ station, link, waiting }: { station: string; link: Link; waiting: number }) {
  const [open, setOpen] = useState(false);
  const [test, setTest] = useState<{ ok: number; of: number; avg: number | null; worst: number | null } | "running" | null>(null);
  const host = window.location.host;
  const inside = insideHospital(host);
  const net: any = (navigator as any).connection;
  const run = async () => {
    setTest("running");
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      try { await api.hospital.coverage.signStation(station); times.push(performance.now() - t0); } catch { /* counted as not answered */ }
    }
    setTest({ ok: times.length, of: 5, avg: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null, worst: times.length ? Math.round(Math.max(...times)) : null });
  };
  const advice = test && test !== "running"
    ? test.ok === 0
      ? (navigator.onLine === false
        ? "The tablet is not on any Wi-Fi. Open the tablet's Settings, Wi-Fi, and join the hospital's own network."
        : "The tablet is on a network that cannot reach the hospital's server. Join the hospital's own Wi-Fi (not the guest Wi-Fi, not mobile data) and open Roy at the hospital's server address.")
      : test.ok < test.of || (test.avg ?? 0) > 800
        ? "The Wi-Fi signal here is weak or busy. Bring the tablet nearer the Wi-Fi point, or ask IT to add a Wi-Fi point near this desk. Signatures are kept and sent by themselves meanwhile."
        : "The connection is good."
    : null;
  return (
    <div className="w-full max-w-md text-left">
      <button type="button" onClick={() => setOpen(!open)} className="mx-auto flex items-center gap-2 rounded-full border border-slate-300 px-4 py-1.5" data-tour-id="signing-connection">
        {linkState(link) === "down" ? <WifiOff className="h-4 w-4 text-red-600" /> : <Wifi className="h-4 w-4" />} Connection <LinkDot link={link} />
      </button>
      {open && (
        <div className="mt-2 space-y-1.5 rounded-lg border bg-white p-3 text-sm text-slate-600">
          <p>Server: <b>{host}</b> {inside ? "(inside the hospital: nothing goes over the internet)" : "(not a hospital network address: if this is an internet address, signatures travel over the internet; open Roy at the hospital's own server address instead)"}</p>
          <p>Last answer: {link.ms != null ? `${link.ms} ms` : "none yet"}, {Math.round((Date.now() - link.lastOk) / 1000)} s ago{net?.effectiveType ? ` · network ${net.effectiveType}` : ""}</p>
          {waiting > 0 && <p className="text-amber-700">{waiting} signature{waiting === 1 ? "" : "s"} kept on this tablet, waiting to be sent.</p>}
          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" variant="outline" disabled={test === "running"} onClick={() => void run()}>
              {test === "running" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Test the connection
            </Button>
            {test && test !== "running" && <span>{test.ok} of {test.of} answered{test.avg != null ? `, ${test.avg} ms on average, slowest ${test.worst} ms` : ""}</span>}
          </div>
          {advice && <p className={advice === "The connection is good." ? "text-green-700" : "text-amber-800"}>{advice}</p>}
        </div>
      )}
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

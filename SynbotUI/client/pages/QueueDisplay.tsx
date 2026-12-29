/**
 * The waiting-room screen. Numbers only, never names. Opened full screen on the television (no sign-in needed).
 * Called patients are the largest thing on it, with the room; a new call also comes up over the whole screen for a few
 * seconds, "The doctor will see you now" (client, 17 Dec 2026).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { DoorOpen, FlaskConical, Stethoscope, Users } from "lucide-react";
import { useRealtimeChannel } from "@/hooks/use-realtime-channel";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { BrandLogo } from "@/lib/identity";

interface Ticket { queue_number: string; room?: string | null; for_results?: boolean; ready?: boolean }
interface DisplayData { called: Ticket[]; now_serving: Ticket[]; waiting_next: Ticket[]; waiting_count?: number; results?: Ticket[] }

const EMPTY: DisplayData = { called: [], now_serving: [], waiting_next: [], results: [] };
const CALL_SECONDS = 9;
const keyOf = (t: Ticket) => `${t.queue_number}|${t.room ?? ""}|${t.for_results ? "r" : ""}`;

export default function QueueDisplay() {
  const [now, setNow] = useState(new Date());
  const [data, setData] = useState<DisplayData>(EMPTY);
  const [offline, setOffline] = useState(false);
  const [popups, setPopups] = useState<Ticket[]>([]);
  const seen = useRef<Set<string> | null>(null);   // null until the first load: what was already called is not announced again

  const load = useCallback(async () => {
    try {
      const d: DisplayData = await api.hospital.display.getQueue();
      if (!d) return;
      setData({ ...EMPTY, ...d });
      setOffline(false);
      const keys = new Set(d.called.map(keyOf));
      if (seen.current) {
        const fresh = d.called.filter((t) => !seen.current!.has(keyOf(t)));
        if (fresh.length) setPopups((p) => [...p, ...fresh]);
      }
      seen.current = keys;
    } catch { setOffline(true); }
  }, []);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 5_000);
    const tick = setInterval(() => setNow(new Date()), 1_000);
    return () => { clearInterval(poll); clearInterval(tick); };
  }, [load]);
  useRealtimeChannel("encounter_updates", () => { void load(); });

  const popup = popups[0];
  useEffect(() => {
    if (!popup) return;
    const t = setTimeout(() => setPopups((p) => p.slice(1)), CALL_SECONDS * 1000);
    return () => clearTimeout(t);
  }, [popup]);

  const [latest, ...earlier] = data.called;
  return (
    <div className="flex min-h-screen select-none flex-col bg-gradient-to-br from-sky-50 via-white to-blue-100 text-slate-900">
      <header className="flex items-center justify-between gap-6 bg-gradient-to-r from-[#0b2a6b] via-[#12409c] to-[#1a5fd0] px-[2.5vw] py-[1.6vh] text-white shadow-lg">
        <div className="flex items-center gap-5">
          <span className="rounded-xl bg-white px-4 py-2 shadow"><BrandLogo className="h-[6vh] min-h-10 w-auto object-contain" textClassName="text-slate-900" /></span>
          <p className="text-[clamp(1.1rem,2vw,2.2rem)] font-semibold">Welcome. Please wait for your number.</p>
        </div>
        <div className="text-right">
          <p className="text-[clamp(1.6rem,3.2vw,3.6rem)] font-bold leading-none tabular-nums">{now.toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}</p>
          <p className="mt-1 text-[clamp(0.8rem,1.1vw,1.2rem)] text-blue-100">{now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</p>
        </div>
      </header>

      <main className="grid flex-1 gap-[1.6vw] p-[1.6vw] lg:grid-cols-[1.5fr_1fr]">
        <section className="flex flex-col gap-[1.6vw]">
          <div className={cn("flex min-h-[38vh] flex-1 flex-col items-center justify-center rounded-3xl p-8 text-center shadow-xl",
            latest ? "bg-gradient-to-br from-[#0f3d99] to-[#1e6fe0] text-white" : "border-2 border-dashed border-blue-200 bg-white/70 text-slate-500")}>
            {latest ? (
              <>
                <p className="text-[clamp(1.1rem,2.2vw,2.4rem)] font-medium text-blue-100">The doctor will see you now</p>
                <p className="my-[1vh] text-[clamp(4rem,13vw,14rem)] font-extrabold leading-none tabular-nums">{latest.queue_number}</p>
                <p className="flex items-center gap-4 text-[clamp(1.6rem,3.6vw,4rem)] font-bold"><DoorOpen className="h-[1em] w-[1em]" />{latest.room || "Go to the nurses' station"}</p>
                {latest.for_results && <p className="mt-2 text-[clamp(1rem,1.5vw,1.6rem)] text-blue-100">Your results are ready</p>}
              </>
            ) : <p className="text-[clamp(1.2rem,2.4vw,2.6rem)]">Nobody is being called right now</p>}
          </div>
          {earlier.length > 0 && (
            <div className="grid gap-[1vw] sm:grid-cols-2 xl:grid-cols-3">
              {earlier.map((t, i) => (
                <div key={keyOf(t) + i} className="flex items-center justify-between gap-3 rounded-2xl border-l-8 border-[#1e6fe0] bg-white px-5 py-4 shadow-md">
                  <span className="text-[clamp(1.6rem,2.8vw,3rem)] font-bold tabular-nums text-[#0f3d99]">{t.queue_number}</span>
                  <span className="text-right text-[clamp(0.9rem,1.3vw,1.4rem)] font-medium text-slate-600">{t.room || "Nurses' station"}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <aside className="flex flex-col gap-[1.2vw]">
          <Panel title="With the doctor" icon={<Stethoscope />} tone="green" empty="No consultation going on" items={data.now_serving}
                 render={(t) => <><b>{t.queue_number}</b>{t.room && <span className="ml-auto text-[0.6em] font-medium text-slate-500">{t.room}</span>}</>} />
          <Panel title={`Next${data.waiting_count ? ` (${data.waiting_count} waiting)` : ""}`} icon={<Users />} tone="amber" empty="Nobody is waiting" items={data.waiting_next} chips
                 render={(t) => <b>{t.queue_number}</b>} />
          {(data.results ?? []).length > 0 && (
            <Panel title="Waiting for results" icon={<FlaskConical />} tone="teal" empty="" items={data.results!} chips
                   render={(t) => <><b>{t.queue_number}</b>{t.ready && <span className="ml-2 text-[0.55em] font-semibold text-teal-700">ready, doctor is reading</span>}</>} />
          )}
        </aside>
      </main>

      <footer className={cn("px-[2.5vw] py-[1vh] text-center text-[clamp(0.8rem,1.1vw,1.2rem)]", offline ? "bg-amber-100 font-medium text-amber-900" : "text-slate-500")}>
        {offline ? "Reconnecting. Please ask at the front desk if you have been waiting long." : "If you leave the waiting area, please tell the front desk."}
      </footer>

      {popup && (
        <div role="alert" key={keyOf(popup)} className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-[2vh] bg-gradient-to-br from-[#0b2a6b] to-[#1e6fe0] p-8 text-center text-white motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95">
          <p className="text-[clamp(1.6rem,4vw,4.5rem)] font-semibold">The doctor will see you now</p>
          <p className="text-[clamp(6rem,24vw,26rem)] font-extrabold leading-none tabular-nums">{popup.queue_number}</p>
          <p className="flex items-center gap-5 text-[clamp(2rem,6vw,7rem)] font-bold"><DoorOpen className="h-[1em] w-[1em]" />{popup.room || "Nurses' station"}</p>
        </div>
      )}
    </div>
  );
}

const TONES = {
  green: "border-emerald-500 text-emerald-700", amber: "border-amber-500 text-amber-700", teal: "border-teal-500 text-teal-700",
} as const;

function Panel({ title, icon, tone, items, empty, render, chips }: {
  title: string; icon: React.ReactNode; tone: keyof typeof TONES; items: Ticket[]; empty: string; render: (t: Ticket) => React.ReactNode; chips?: boolean;
}) {
  return (
    <section className={cn("rounded-2xl border-t-8 bg-white p-5 shadow-md", TONES[tone].split(" ")[0])}>
      <h2 className={cn("mb-3 flex items-center gap-3 text-[clamp(1rem,1.6vw,1.7rem)] font-bold [&_svg]:h-[1.1em] [&_svg]:w-[1.1em]", TONES[tone].split(" ")[1])}>{icon}{title}</h2>
      {items.length === 0 ? <p className="text-[clamp(0.9rem,1.2vw,1.3rem)] text-slate-500">{empty}</p> : (
        <ul className={chips ? "flex flex-wrap gap-2.5" : "space-y-2"}>
          {items.map((t, i) => (
            <li key={t.queue_number + i} className={cn("flex items-center rounded-xl bg-slate-50 px-4 py-2 text-[clamp(1.1rem,1.8vw,2rem)] tabular-nums text-slate-800", chips && "border border-slate-200")}>{render(t)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, PackagePlus, Plus, Stethoscope, Utensils, Wind, X } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { WhoPays } from "@/components/billing/WhoPays";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api-client";
import { PRICE_LOCKED, useGrant } from "@/hooks/use-grants";
import { cn } from "@/lib/utils";

/**
 * What an admitted patient has besides drugs, tests and scans (client, 18 Dec 2026): oxygen with how long it was used, the
 * specialist who came to see them, meals, and any other service or item a doctor asked for. Each joins the bill of the stay.
 * The daily nursing fee adds itself; a meal is on the bill only when somebody chose it here. The price of each can be changed
 * for this patient before it is added (the admin manager, 21 Dec 2026). When a note says oxygen was used or names a specialist and the bill has nothing for
 * it, StayPrompts asks whoever opens the patient.
 */
type Item = { id: number; name: string; price: number };
type Kind = "oxygen" | "specialist" | "meals" | "service";
type Prompt = { kind: string; specialty?: string; on: string; at: string; by?: string; what: string; words?: string; doctor?: string };
const naira = (v: any) => `₦${Number(v ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
const KINDS: [Kind, string, any][] = [["oxygen", "Oxygen", Wind], ["specialist", "Specialist's visit", Stethoscope], ["meals", "Meals", Utensils], ["service", "Service or item", PackagePlus]];
const MARK: Record<Kind, object> = { oxygen: { "data-tour-id": "stay-oxygen" }, specialist: { "data-tour-id": "stay-specialist" }, meals: { "data-tour-id": "stay-meals" }, service: { "data-tour-id": "stay-service" } };

function useStay(encounterId: number | string) {
  return useQuery({ queryKey: ["stay-services", String(encounterId)], queryFn: () => api.hospital.billing.stayServices(encounterId), refetchInterval: 60_000 });
}
function useRefresh() {
  const qc = useQueryClient();
  return () => { for (const k of ["stay-services", "encounter-charges", "open-stays", "stay-activity", "inpatient-queue"]) void qc.invalidateQueries({ queryKey: [k] }); };
}

/** The buttons that open the form, each on its own part. */
export function StayServiceButtons({ encounterId, kinds, className, disabled }: { encounterId?: number | string | null; kinds?: Kind[]; className?: string; disabled?: boolean }) {
  const [open, setOpen] = useState<Kind | null>(null);
  return (
    <>
      {KINDS.filter(([k]) => !kinds || kinds.includes(k)).map(([k, label, Icon]) => (
        <Button key={k} type="button" size="sm" variant="outline" className={cn("h-8 gap-1.5", className)} disabled={disabled || !encounterId} {...MARK[k]} onClick={() => setOpen(k)}>
          <Icon className="h-3.5 w-3.5" /> {label}
        </Button>
      ))}
      {open && encounterId && <StayServiceDialog encounterId={encounterId} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Asks about what the notes say and the bill does not. Nothing to ask: nothing is shown. */
export function StayPrompts({ encounterId, className }: { encounterId: number | string; className?: string }) {
  const { data } = useStay(encounterId);
  const refresh = useRefresh();
  const { toast } = useToast();
  const [adding, setAdding] = useState<Prompt | null>(null);
  const no = useMutation({
    mutationFn: (kind: string) => api.hospital.billing.stayAnswer(encounterId, kind, "no"), onSuccess: refresh,
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  const list: Prompt[] = data?.prompts ?? [];
  if (!list.length && !adding) return null;
  return (
    <div className={cn("space-y-2", className)} data-tour-id="stay-prompts">
      {list.map((p) => {
        const oxygen = p.kind === "oxygen";
        return (
          <div key={p.kind} role="status" className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2.5">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-900 dark:text-amber-300">
              {oxygen ? <Wind className="h-4 w-4 shrink-0" /> : <Stethoscope className="h-4 w-4 shrink-0" />}
              {oxygen ? "Was this patient given oxygen? It is not on the bill." : p.doctor ? `${p.doctor} saw this patient. The fee is not on the bill.` : `Did the ${p.specialty} specialist see this patient? There is no fee on the bill.`}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              From {p.what}{p.by && !p.doctor ? ` by ${p.by}` : ""}, {new Date(p.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{p.words && <>: <span className="italic">“{p.words}”</span></>}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" className="h-8" onClick={() => setAdding(p)}>{oxygen ? "Add the oxygen" : "Add the fee"}</Button>
              <Button size="sm" variant="outline" className="h-8 bg-card" disabled={no.isPending} onClick={() => no.mutate(p.kind)}>{oxygen ? "Not used" : "Did not come"}</Button>
            </div>
          </div>
        );
      })}
      {adding && <StayServiceDialog encounterId={encounterId} start={adding.kind === "oxygen" ? "oxygen" : "specialist"} from={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}

/** Whether the daily nursing fee is on this stay, and the cashier's button to stop or start it. */
export function NursingFeeLine({ encounterId }: { encounterId: number | string }) {
  const { data } = useStay(encounterId);
  const { roles } = useAuth();
  const refresh = useRefresh();
  const { toast } = useToast();
  const set = useMutation({
    mutationFn: (v: "on" | "off") => api.hospital.billing.stayAnswer(encounterId, "nursing_fee", v),
    onSuccess: (_r, v) => { refresh(); toast({ title: v === "on" ? "The nursing fee is added every day" : "The nursing fee is stopped for this stay" }); },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  const n = data?.nursing;
  if (!n || !data?.admitted) return null;
  const may = (roles ?? []).some((r: string) => ["admin", "finance", "management", "cashier"].includes(String(r).toLowerCase()));
  const says = n.why === "no_price" ? "No price is set for the daily nursing fee, so it is not charged."
    : n.on ? `Nursing fee: ${naira(n.price)} a day, added by itself at 12 midnight. ${n.days} day${n.days === 1 ? "" : "s"} so far.`
      : n.why === "stopped" ? `Nursing fee stopped for this stay${n.by ? ` by ${n.by}` : ""}.`
        : "Nursing fee not added: this HMO has no agreed price for it and pays it inside the room.";
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-tour-id="nursing-fee">
      <span className="min-w-0 flex-1">{says}</span>
      {may && n.why !== "no_price" && (
        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={set.isPending} onClick={() => set.mutate(n.on ? "off" : "on")}>{n.on ? "Stop it" : "Charge it"}</Button>
      )}
    </p>
  );
}

function Choice({ on, onClick, name, sub, right }: { on: boolean; onClick: () => void; name: string; sub?: string; right?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cn("flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm", on ? "border-primary bg-primary/10 font-semibold" : "bg-card hover:bg-muted")}>
      <span className="min-w-0">{name}{sub && <span className="block text-xs font-normal text-muted-foreground">{sub}</span>}</span>
      {right && <span className="shrink-0 tabular-nums">{right}</span>}
    </button>
  );
}

function StayServiceDialog({ encounterId, start, from, onClose }: { encounterId: number | string; start: Kind; from?: Prompt; onClose: () => void }) {
  const { data, isLoading } = useStay(encounterId);
  const refresh = useRefresh();
  const { toast } = useToast();
  const canPrice = useGrant("prices");      // the list's price, unless an admin or Can change prices types another
  const [kind, setKind] = useState<Kind>(start);
  const [day, setDay] = useState(from?.on ?? today());
  const [asked, setAsked] = useState("");
  const [patientPays, setPatientPays] = useState(false);
  // oxygen
  const [oxygen, setOxygen] = useState<number | null>(null);
  const [long, setLong] = useState("");
  const [unit, setUnit] = useState<"hours" | "days">("hours");
  // specialist
  const [spec, setSpec] = useState(from?.specialty ?? "");
  const [visit, setVisit] = useState<"first" | "again" | null>(null);
  const [who, setWho] = useState(from?.doctor ?? "");
  // meals, services
  const [meals, setMeals] = useState<number[]>([]);
  const [picked, setPicked] = useState<(Item & { qty: number })[]>([]);
  // what was typed over the list price, by service
  const [prices, setPrices] = useState<Record<number, string>>({});
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 250); return () => clearTimeout(t); }, [text]);

  const doctors = useQuery({ queryKey: ["bookable-doctors"], queryFn: () => api.hospital.appointments.bookableDoctors(), staleTime: 300_000 });
  const names = Array.from(new Set((doctors.data?.doctors ?? []).map((d) => d.full_name)));
  const me = (doctors.data?.doctors ?? []).find((d) => d.id === doctors.data?.me)?.full_name;
  const list = useQuery({ queryKey: ["counter-services", "stay", term], queryFn: () => api.hospital.coverage.services({ q: term, limit: 40 }), enabled: kind === "service" && term.length >= 2, staleTime: 60_000 });
  const found = ((list.data?.services ?? []) as any[]).filter((s) => !["lab", "imaging", "immunisation"].includes(s.category) && !picked.some((p) => p.id === s.id))
    .map((s): Item => ({ id: s.id, name: s.name, price: Number(s.base_price ?? 0) }));

  const oxygens: Item[] = data?.oxygen ?? [];
  const ox = oxygens.find((o) => o.id === oxygen) ?? oxygens.find((o) => /consumption/i.test(o.name)) ?? oxygens[0];
  const n = Number(long) || 0;
  const days = n <= 0 ? 0 : unit === "days" ? Math.ceil(n) : Math.ceil(n / 24);
  const fees: any[] = data?.consultations ?? [];
  const fee = fees.find((f) => f.specialty === spec);
  const which = visit ?? (fee?.seen && fee?.again ? "again" : fee?.first ? "first" : "again");
  const visitItem: Item | null = fee?.[which] ?? null;
  const had = (data?.today ?? {}) as Record<string, number>;
  const often: Item[] = (data?.often ?? []).filter((o: Item) => !picked.some((p) => p.id === o.id));

  type Line = { service_id: number; quantity: number; detail?: string; name: string; price: number };
  const lines: Line[] = kind === "oxygen" ? (ox && days ? [{ service_id: ox.id, quantity: days, detail: `${n} ${n === 1 ? unit.slice(0, -1) : unit}`, name: ox.name, price: ox.price }] : [])
    : kind === "specialist" ? (visitItem && who.trim() ? [{ service_id: visitItem.id, quantity: 1, detail: who.trim(), name: visitItem.name, price: visitItem.price }] : [])
      : kind === "meals" ? (data?.meals ?? []).filter((m: Item) => meals.includes(m.id)).map((m: Item) => ({ service_id: m.id, quantity: 1, name: m.name, price: m.price }))
        : picked.map((p) => ({ service_id: p.id, quantity: p.qty, name: p.name, price: p.price }));
  const typed = (l: Line) => (prices[l.service_id] === undefined || prices[l.service_id].trim() === "" ? null : Math.max(0, Number(prices[l.service_id]) || 0));
  const total = lines.reduce((t, l) => t + l.quantity * (typed(l) ?? l.price), 0);
  const askedBy = asked || (me ?? "");

  const add = useMutation({
    mutationFn: () => api.hospital.billing.addVisitServices(encounterId, lines.map((l) => ({
      service_id: l.service_id, quantity: l.quantity, detail: l.detail, used_on: day, unit_price: typed(l) ?? undefined, patient_pays: !!data?.by_hmo && patientPays,
      asked_by: kind === "meals" ? undefined : askedBy.trim() || undefined }))),
    onSuccess: (r) => {
      refresh();
      toast({ title: "Added to the bill of this stay", description: r.unpriced?.length ? `No price yet for ${r.unpriced.join(", ")}: the cashier sets it.` : lines.map((l) => l.name).join(", ") });
      onClose();
    },
    onError: (e: any) => toast({ title: "Not added", description: e?.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl" onOpenAutoFocus={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()}>
        <DialogHeader><DialogTitle>Add to the bill of this stay</DialogTitle>
          <DialogDescription>It shows on the running bill and the invoice at once. Drugs, gloves, syringes and drips come from the pharmacy: use Ask the pharmacy.</DialogDescription></DialogHeader>
        <div className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1 sm:grid-cols-4" role="tablist">
          {KINDS.map(([k, label, Icon]) => (
            <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
              className={cn("flex items-center justify-center gap-1.5 rounded px-2 py-1.5 text-sm font-medium", kind === k ? "bg-primary text-primary-foreground shadow" : "hover:bg-card")}>
              <Icon className="h-3.5 w-3.5" /> {label}</button>
          ))}
        </div>
        {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
          <div className="space-y-3">
            {kind === "oxygen" && (oxygens.length === 0 ? <p className="text-sm text-muted-foreground">Oxygen is not on the price list. Finance adds it on Fee Schedule.</p> : (
              <>
                <div className="space-y-1.5">{oxygens.map((o) => <Choice key={o.id} on={ox?.id === o.id} onClick={() => setOxygen(o.id)} name={o.name} right={o.price ? `${naira(o.price)} a day` : "no price"} />)}</div>
                <div className="space-y-1">
                  <Label htmlFor="ox-long">How long was it used?</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input id="ox-long" autoFocus type="number" min={1} className="w-28" value={long} onChange={(e) => setLong(e.target.value)} />
                    <span className="inline-flex rounded-md border bg-muted p-0.5">{(["hours", "days"] as const).map((u) => (
                      <button key={u} type="button" aria-pressed={unit === u} onClick={() => setUnit(u)} className={cn("rounded px-3 py-1 text-sm font-medium", unit === u ? "bg-primary text-primary-foreground shadow" : "hover:bg-card")}>{u}</button>))}</span>
                    {days > 0 && ox && <span className="text-sm">charged as <b>{days} day{days === 1 ? "" : "s"}</b></span>}
                  </div>
                  <p className="text-xs text-muted-foreground">The price is per day, so part of a day is charged as one day. The hours are written on the bill.</p>
                </div>
              </>
            ))}

            {kind === "specialist" && (
              <>
                <div className="space-y-1">
                  <Label htmlFor="sp-spec">Specialty</Label>
                  <select id="sp-spec" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={spec} onChange={(e) => { setSpec(e.target.value); setVisit(null); }}>
                    <option value="">Choose</option>
                    {fees.map((f) => <option key={f.specialty} value={f.specialty}>{f.specialty}</option>)}
                  </select>
                </div>
                {fee && (
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {fee.first && <Choice on={which === "first"} onClick={() => setVisit("first")} name="First visit" sub={fee.first.name} right={fee.first.price ? naira(fee.first.price) : "no price"} />}
                    {fee.again && <Choice on={which === "again"} onClick={() => setVisit("again")} name="Follow-up visit" sub={fee.again.name} right={fee.again.price ? naira(fee.again.price) : "no price"} />}
                  </div>
                )}
                <div className="space-y-1">
                  <Label htmlFor="sp-who">Name of the specialist</Label>
                  <Input id="sp-who" list="stay-doctors" placeholder="Type the name, also if they are from outside" value={who} onChange={(e) => setWho(e.target.value)} />
                </div>
              </>
            )}

            {kind === "meals" && <p className="text-xs text-muted-foreground">Choose what the patient ate. Nothing is added by itself.</p>}
            {kind === "meals" && (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {(data?.meals ?? []).map((m: Item) => (
                  <Choice key={m.id} on={meals.includes(m.id)} onClick={() => setMeals(meals.includes(m.id) ? meals.filter((x) => x !== m.id) : [...meals, m.id])}
                    name={m.name} sub={day === today() && had[m.id] ? `${had[m.id]} added today already` : undefined} right={m.price ? naira(m.price) : "no price"} />
                ))}
              </div>
            )}

            {kind === "service" && (
              <div className="space-y-2">
                {picked.map((p) => (
                  <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-1.5 text-sm">
                    <span className="min-w-0 flex-1">{p.name}</span>
                    <Input aria-label={`How many: ${p.name}`} type="number" min={1} className="h-7 w-16" value={p.qty} onChange={(e) => setPicked(picked.map((x) => (x === p ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x)))} />
                    <span className="tabular-nums">{p.price ? naira(p.price * p.qty) : "no price"}</span>
                    <Button size="icon" variant="ghost" className="h-6 w-6" aria-label={`Remove ${p.name}`} onClick={() => setPicked(picked.filter((x) => x !== p))}><X className="h-3.5 w-3.5" /></Button>
                  </div>
                ))}
                <Input placeholder="Search the price list (e.g. suctioning, dressing, catheter)" value={text} onChange={(e) => setText(e.target.value)} />
                {term.length >= 2 ? (
                  <div className="max-h-52 overflow-y-auto rounded-md border">
                    {list.isLoading && <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin" /></div>}
                    {!list.isLoading && !found.length && <p className="px-3 py-3 text-xs text-muted-foreground">Not on the price list. Finance adds it on Fee Schedule. Lab tests and scans are ordered with Order lab and Order scan.</p>}
                    {found.map((s) => (
                      <button key={s.id} type="button" className="flex w-full justify-between gap-3 px-3 py-1.5 text-left text-sm hover:bg-muted" onClick={() => { setPicked([...picked, { ...s, qty: 1 }]); setText(""); }}>
                        <span>{s.name}</span><span className="text-muted-foreground">{s.price ? naira(s.price) : "no price"}</span></button>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {often.map((o) => <Button key={o.id} type="button" size="sm" variant="outline" className="h-auto gap-1 whitespace-normal py-1 text-left text-xs" onClick={() => setPicked([...picked, { ...o, qty: 1 }])}><Plus className="h-3 w-3 shrink-0" /> {o.name}</Button>)}
                  </div>
                )}
              </div>
            )}

            {lines.length > 0 && (
              <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2" data-tour-id="stay-price">
                <p className="text-xs font-semibold">Price for this patient{kind === "oxygen" ? ", for each day" : ""}</p>
                {lines.map((l) => (
                  <div key={l.service_id} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1">{l.name}{l.quantity > 1 && <span className="text-muted-foreground"> × {l.quantity}</span>}</span>
                    <span className="text-muted-foreground">₦</span>
                    <Input aria-label={`Price of ${l.name}`} type="number" min={0} className="h-8 w-32 text-right tabular-nums" value={prices[l.service_id] ?? String(l.price || "")}
                      disabled={!canPrice} title={canPrice ? undefined : PRICE_LOCKED}
                      onChange={(e) => setPrices({ ...prices, [l.service_id]: e.target.value })} />
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">Change it if this patient pays another price. The bill keeps a record of the list price.</p>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1"><Label htmlFor="sv-day">{kind === "oxygen" ? "Day it started" : "Day"}</Label>
                <Input id="sv-day" type="date" max={today()} value={day} onChange={(e) => setDay(e.target.value || today())} /></div>
              {kind !== "meals" && <div className="space-y-1"><Label htmlFor="sv-asked">Asked for by (doctor)</Label>
                <Input id="sv-asked" list="stay-doctors" placeholder={me ?? "Type or choose the name"} value={asked} onChange={(e) => setAsked(e.target.value)} /></div>}
            </div>
            <datalist id="stay-doctors">{names.map((d) => <option key={d} value={d} />)}</datalist>
            {data?.by_hmo && <WhoPays patientPays={patientPays} onChange={setPatientPays} />}
          </div>
        )}
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-sm">{lines.length > 0 && <>Total: <b className="tabular-nums">{naira(total)}</b>{data?.by_hmo && <span className="block text-xs text-muted-foreground">The HMO's agreed price is used on the bill, unless you changed the price.</span>}</>}</span>
          <span className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button disabled={!lines.length || add.isPending} onClick={() => add.mutate()}>{add.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Add to the bill</Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

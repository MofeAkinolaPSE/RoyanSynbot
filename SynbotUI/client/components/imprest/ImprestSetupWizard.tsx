import { ReactNode, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CheckCircle2, Lightbulb, Loader2, Search, Wallet, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { books, fmtDate, naira, today } from "@/lib/books-api";
import { cn } from "@/lib/utils";

/** Setting up the imprest, one question at a time (client, 29 Dec 2026): finance sets it up themselves, so each step
 *  says what to decide, why it matters and what Royan usually chooses. The same form, all on one card, stays on the
 *  Setup tab for later changes. */

type Person = { id: string; name: string; roles?: string[]; job?: string | null; department?: string | null };

const KIND: Record<string, string> = { PETTY_CASH: "petty cash", CASH: "cash", BANK: "bank" };
const kindOf = (k?: string) => KIND[String(k ?? "").toUpperCase()] ?? String(k ?? "").toLowerCase().replace("_", " ");

export function blankSetup(o: any, imp: any) {
  const petty = (o?.bank_accounts ?? []).find((b: any) => b.kind === "PETTY_CASH");
  return imp
    ? { name: imp.name, bank_account_id: imp.bank_account_id, topup_from_id: imp.topup_from_id ?? "", float_amount: imp.float_amount, warn_below: imp.warn_below,
        spend_limit: imp.spend_limit ?? "", custodians: imp.custodians ?? [], approvers: imp.approvers ?? [], start_date: String(imp.start_date).slice(0, 10) }
    : { name: "Hospital imprest", bank_account_id: petty?.id ?? "", topup_from_id: "", float_amount: 200000, warn_below: 20000, spend_limit: "",
        custodians: [], approvers: [], start_date: today(), opening_amount: "", opening_from_id: "" };
}

export function setupBody(f: any) {
  return { ...f, float_amount: Number(f.float_amount), warn_below: Number(f.warn_below), spend_limit: f.spend_limit ? Number(f.spend_limit) : null,
    topup_from_id: f.topup_from_id || null, opening_amount: f.opening_amount ? Number(f.opening_amount) : null, opening_from_id: f.opening_from_id || null };
}

/** Pick people from everyone who can sign in to Roy: by name, job, department or role. */
export function PersonPick({ label, staff, value, onChange, single, testId }: { label?: string; staff: Person[]; value: string[]; onChange: (v: string[]) => void; single?: boolean; testId?: string }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const t = text.trim().toLowerCase();
  const hay = (p: Person) => [p.name, p.job, p.department, ...(p.roles ?? [])].filter(Boolean).join(" ").toLowerCase();
  const list = staff.filter((p) => !value.includes(p.id) && (!t || hay(p).includes(t))).slice(0, 60);
  const who = (id: string) => staff.find((p) => p.id === id);
  const line = (p?: Person) => p ? [p.job, p.department].filter(Boolean).join(" · ") || (p.roles ?? []).join(", ") : "";
  return (
    <div className="space-y-1.5" data-tour-id={testId}>
      {label && <Label>{label}</Label>}
      {!!value.length && <div className="flex flex-wrap gap-1.5">{value.map((id) => (
        <Badge key={id} variant="secondary" className="gap-1.5 py-1 text-sm">{who(id)?.name ?? id}
          {line(who(id)) && <span className="text-xs font-normal text-muted-foreground">{line(who(id))}</span>}
          <button type="button" aria-label="Remove" onClick={() => onChange(value.filter((x) => x !== id))}><X className="h-3 w-3" /></button></Badge>))}</div>}
      {!(single && value.length) && (
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={text} onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            placeholder="Type a name, a job or a department" className="h-9 pl-8" />
          {open && (
            <div className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-md border bg-popover text-sm shadow">
              {list.length ? list.map((p) => (
                <button key={p.id} type="button" className="block w-full px-3 py-1.5 text-left hover:bg-muted"
                  onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(single ? [p.id] : [...value, p.id]); setText(""); setOpen(false); }}>
                  <span className="font-medium">{p.name}</span> <span className="text-xs text-muted-foreground">{line(p)}</span>
                </button>)) : <p className="px-3 py-2 text-muted-foreground">Nobody with that name can sign in to Roy. Add them in Users &amp; Access first.</p>}
            </div>)}
        </div>)}
    </div>
  );
}

function Choice({ on, onClick, title, sub, tag }: { on: boolean; onClick: () => void; title: string; sub?: string; tag?: string }) {
  return (
    <button type="button" onClick={onClick}
      className={cn("flex w-full items-start gap-3 rounded-md border p-2.5 text-left text-sm", on ? "border-primary bg-primary/10 ring-1 ring-primary" : "hover:bg-muted")}>
      <span className={cn("mt-0.5 h-4 w-4 shrink-0 rounded-full border-2", on ? "border-primary bg-primary" : "border-muted-foreground/40")} />
      <span className="min-w-0 flex-1"><span className="font-medium">{title}</span>{tag && <Badge variant="outline" className="ml-2 text-xs">{tag}</Badge>}
        {sub && <span className="block text-xs text-muted-foreground">{sub}</span>}</span>
    </button>
  );
}

function Tip({ children }: { children: ReactNode }) {
  return <p className="flex gap-2 rounded-md bg-muted/60 p-2.5 text-xs text-muted-foreground"><Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" /><span>{children}</span></p>;
}

type Step = { key: string; label: string; title: string; why: string; ok?: boolean; problem?: string; body: ReactNode };

export function ImprestSetupWizard({ open, onClose, s, after }: { open: boolean; onClose: () => void; s: any; after?: ReactNode }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const imp = s?.imprest ?? null;
  const { data: o } = useQuery({ queryKey: ["imprest-options"], queryFn: () => books.get<any>("/imprest/options"), enabled: open });
  const [f, setF] = useState<any>(null);
  const [i, setI] = useState(0);
  const [done, setDone] = useState(false);
  const [created, setCreated] = useState(false);
  useEffect(() => { if (open && o) { setF(blankSetup(o, imp)); setI(0); setDone(false); } }, [open, o]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => books.post<any>("/imprest/setup", setupBody(f)),
    onSuccess: (r) => {
      toast({ title: r.created ? "The imprest is set up" : "Saved", description: "The people named have been told, and it is in their menu." });
      ["imprest", "imprest-mine", "imprest-book"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
      setCreated(!!r.created); setDone(true);
    },
    onError: (e: any) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });

  const banks: any[] = o?.bank_accounts ?? [];
  const staff: Person[] = o?.staff ?? [];
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const acct = (id: string) => banks.find((b) => b.id === id);
  const who = (ids: string[]) => ids.map((id) => staff.find((p) => p.id === id)?.name ?? id).join(", ");

  const steps: Step[] = !f ? [] : [
    { key: "start", label: "Start", title: imp ? "Change the imprest, step by step" : "Set up the imprest, step by step",
      why: "The imprest is the hospital's petty-cash float. The admin officer spends from it, every spend posts in the books at once, and the MD approves each top-up.",
      body: (
        <div className="space-y-3 text-sm">
          <p>You will decide, one at a time:</p>
          <ol className="list-decimal space-y-1 pl-5">
            <li>The account the cash sits in</li>
            <li>The float: how much the box holds when full</li>
            <li>Who keeps the cash (the custodian)</li>
            <li>Who approves the top-ups (the MD)</li>
            <li>Where the top-up money comes from</li>
            {!imp && <li>The first day in Roy, and the cash in the box that day</li>}
          </ol>
          <Tip>It takes about three minutes. Nothing is saved until the last step, and everything can be changed later on the Setup tab.</Tip>
        </div>) },
    { key: "account", label: "Cash account", title: "Which account does the imprest cash sit in?",
      why: "Every spend comes out of this account, and every top-up goes into it. It is the cash box in the books.",
      ok: !!f.bank_account_id, problem: "Choose the account",
      body: (
        <div className="space-y-2">
          {banks.filter((b) => b.kind === "PETTY_CASH").length === 0 && (
            <p className="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm dark:bg-amber-950/30">There is no petty-cash account yet. Add one in <Link className="underline" to="/finance/books/banking">Roy Books › Banking</Link> (type: Petty cash, on 1001 Petty cash), then come back.</p>)}
          <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
            {banks.map((b) => <Choice key={b.id} on={f.bank_account_id === b.id} onClick={() => setF({ ...f, bank_account_id: b.id, topup_from_id: f.topup_from_id === b.id ? "" : f.topup_from_id, opening_from_id: f.opening_from_id === b.id ? "" : f.opening_from_id })}
              title={`${b.gl_code} ${b.name}`} sub={kindOf(b.kind)} tag={b.kind === "PETTY_CASH" ? "Petty cash" : undefined} />)}
          </div>
          {imp && <Tip>Once money has moved through it, the account cannot change.</Tip>}
          <Tip>Royan: <b>1001 Petty cash</b>.</Tip>
        </div>) },
    { key: "float", label: "Float", title: "How much does the box hold when it is full?",
      why: "This is the float. Each top-up brings the cash back to this amount. Raise it here whenever it is not enough.",
      ok: Number(f.float_amount) > 0 && Number(f.warn_below) >= 0 && Number(f.warn_below) < Number(f.float_amount),
      problem: "The float must be above zero, and the warning level below it",
      body: (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1"><Label>The float (₦)</Label><Input type="number" value={f.float_amount} onChange={(e) => set("float_amount", e.target.value)} />
            <p className="text-xs text-muted-foreground">Royan: ₦200,000</p></div>
          <div className="space-y-1"><Label>Warn when cash is below (₦)</Label><Input type="number" value={f.warn_below} onChange={(e) => set("warn_below", e.target.value)} />
            <p className="text-xs text-muted-foreground">Roy tells the custodian to retire</p></div>
          <div className="space-y-1"><Label>Largest single spend (₦)</Label><Input type="number" value={f.spend_limit} onChange={(e) => set("spend_limit", e.target.value)} placeholder="No limit" />
            <p className="text-xs text-muted-foreground">Optional. Bigger ones go through a request to finance</p></div>
          <div className="sm:col-span-3"><Tip>Pick a warning level that leaves enough for a few days while the MD approves the top-up.</Tip></div>
        </div>) },
    { key: "custodian", label: "Custodian", title: "Who keeps the cash and records the spends?",
      why: "The custodian (the admin officer) enters each spend as it happens and retires them when the cash runs low. Choose them from the people who can sign in to Roy.",
      ok: f.custodians.length > 0, problem: "Choose at least one custodian",
      body: (
        <div className="space-y-3">
          <PersonPick staff={staff} value={f.custodians} onChange={(v) => set("custodians", v)} testId="imprest-wizard-custodian" />
          <Tip>From today the imprest is in their menu (My Workspace › Imprest) and on their My Workspace page, with the cash left. Roy tells them they were named, and warns them when the cash is low. Name a second person to cover leave.</Tip>
        </div>) },
    { key: "approver", label: "Approver", title: "Who approves the top-ups?",
      why: "When the custodian retires the spends, the approver checks the sheet and approves the top-up, or sends it back with a note.",
      body: (
        <div className="space-y-3">
          <PersonPick staff={staff} value={f.approvers} onChange={(v) => set("approvers", v)} testId="imprest-wizard-approver" />
          <Tip>Royan: the MD. Roy tells them when a retirement is waiting, and it shows on their My Workspace page. If nobody is named, admin and management approve. A custodian cannot approve their own retirement.</Tip>
        </div>) },
    { key: "topup", label: "Top-up from", title: "Where does the top-up money usually come from?",
      why: "When the approver approves, Roy moves the money from this account into the imprest and records it in the books.",
      body: (
        <div className="space-y-2">
          <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
            <Choice on={!f.topup_from_id} onClick={() => set("topup_from_id", "")} title="The approver chooses each time" sub="Roy asks on every top-up" />
            {banks.filter((b) => b.id !== f.bank_account_id).map((b) => <Choice key={b.id} on={f.topup_from_id === b.id} onClick={() => set("topup_from_id", b.id)} title={`${b.gl_code} ${b.name}`} sub={kindOf(b.kind)} />)}
          </div>
          <Tip>The approver can change it on any one top-up, for example when the main bank is low.</Tip>
        </div>) },
    ...(!imp ? [{ key: "start-day", label: "First day", title: "The first day in Roy, and the cash in the box that day",
      why: "Spends can be entered back to this day, so missed days can be caught up. The cash in the box that day is where the cash book starts.",
      ok: !!f.start_date && f.start_date <= today(), problem: "Choose a day, not in the future",
      body: (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label>First day run in Roy</Label><Input type="date" max={today()} value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></div>
            <div className="space-y-1"><Label>Cash in the box that day (₦)</Label><Input type="number" value={f.opening_amount} onChange={(e) => set("opening_amount", e.target.value)} placeholder="Count it" /></div>
          </div>
          {Number(f.opening_amount) > 0 && (
            <div className="space-y-1.5"><Label>Where is that cash in the books?</Label>
              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                <Choice on={!f.opening_from_id} onClick={() => set("opening_from_id", "")} title="Already in the opening balances" sub="It is recorded on the cash book, not posted again" />
                {banks.filter((b) => b.id !== f.bank_account_id).map((b) => <Choice key={b.id} on={f.opening_from_id === b.id} onClick={() => set("opening_from_id", b.id)} title={`Moved from ${b.gl_code} ${b.name}`} sub="Posted as a transfer into the imprest on the first day" />)}
              </div></div>)}
          <Tip>Not sure? Ask: does the trial balance already show this cash on the petty-cash account? If yes, choose "Already in the opening balances".</Tip>
        </div>) }] : []),
    { key: "check", label: "Check", title: "Check, then save",
      why: imp ? "Save the changes. Anyone newly named is told." : "Set up the imprest. The custodian and approver are told, and it is in their menu at once.",
      body: (
        <div className="space-y-1 text-sm">
          {[
            ["Cash sits in", acct(f.bank_account_id) ? `${acct(f.bank_account_id).gl_code} ${acct(f.bank_account_id).name}` : "-", "account"],
            ["Float", `${naira(f.float_amount)} · warn below ${naira(f.warn_below)}${f.spend_limit ? ` · largest spend ${naira(f.spend_limit)}` : ""}`, "float"],
            ["Custodian", who(f.custodians) || "-", "custodian"],
            ["Approver", who(f.approvers) || "Admin and management", "approver"],
            ["Top-ups from", f.topup_from_id && acct(f.topup_from_id) ? `${acct(f.topup_from_id).gl_code} ${acct(f.topup_from_id).name}` : "The approver chooses each time", "topup"],
            ...(!imp ? [["First day", `${fmtDate(f.start_date)}${Number(f.opening_amount) > 0 ? ` · ${naira(f.opening_amount)} in the box, ${f.opening_from_id && acct(f.opening_from_id) ? `moved from ${acct(f.opening_from_id).name}` : "already in the opening balances"}` : " · no opening cash"}`, "start-day"]] : []),
          ].map(([k, v, step]) => (
            <div key={k} className="flex items-start justify-between gap-3 border-b py-1.5 last:border-0">
              <span className="w-28 shrink-0 text-muted-foreground">{k}</span><span className="flex-1 font-medium">{v}</span>
              <button type="button" className="text-xs text-primary underline" onClick={() => setI(steps.findIndex((x) => x.key === step))}>Change</button>
            </div>))}
        </div>) },
  ];

  const step = steps[Math.min(i, steps.length - 1)];
  const last = i === steps.length - 1;
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        {!o || !f ? <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
        : done ? (
          <>
            <DialogHeader><DialogTitle className="flex items-center gap-2"><CheckCircle2 className="h-5 w-5 text-green-600" /> {created ? "The imprest is set up" : "Saved"}</DialogTitle>
              <DialogDescription>{who(f.custodians)} can record spends now, from My Workspace › Imprest.</DialogDescription></DialogHeader>
            <div className="space-y-3 text-sm">
              <p className="font-semibold">Two more things, on the Setup tab:</p>
              <ol className="list-decimal space-y-1 pl-5">
                <li><b>Spend types</b>: the drop-down the custodian chooses from (Telephone, Transport, Fuel…). Check each posts to the right expense account; add a type or words if needed.</li>
                <li><b>Old sheets</b>: load the IMPREST RETIREMENT CHART workbook so the old months are kept as history. It is not posted in the books. You can do it now:</li>
              </ol>
              {after}
              <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap gap-1">{steps.map((x, n) => (
              <button key={x.key} type="button" disabled={n > i && steps.slice(0, n).some((y) => y.ok === false)} onClick={() => setI(n)}
                className={cn("rounded-full px-2.5 py-0.5 text-xs", n === i ? "bg-primary text-primary-foreground" : n < i ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground")}>
                {n + 1}. {x.label}</button>))}</div>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Wallet className="h-5 w-5 text-primary" /> {step.title}</DialogTitle>
              <DialogDescription>{step.why}</DialogDescription>
            </DialogHeader>
            <div data-tour-id={`imprest-wizard-${step.key}`}>{step.body}</div>
            <div className="flex items-center justify-between gap-2 border-t pt-3">
              <Button variant="ghost" disabled={i === 0} onClick={() => setI(i - 1)}><ArrowLeft className="mr-1.5 h-4 w-4" /> Back</Button>
              <span className="text-xs text-red-600">{step.ok === false ? step.problem : ""}</span>
              {last
                ? <Button disabled={save.isPending || steps.some((x) => x.ok === false)} onClick={() => save.mutate()}>
                    {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{imp ? "Save the changes" : "Set up the imprest"}</Button>
                : <Button disabled={step.ok === false} onClick={() => setI(i + 1)}>Next <ArrowRight className="ml-1.5 h-4 w-4" /></Button>}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Settings › Hospital identity › Add company (28 Dec 2026): a subsidiary, clinic or department that bills on its own.
 * Its money goes into its own books in Roy Books, or into the main company's books. With its own books it numbers its
 * own bills and receipts; without, it may still have its own numbers or share the main company's.
 * CompanyServices: which services a company bills (each goes on that company's bill when it is ordered).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api-client";
import { identityApi, type Company, type Identity, type NewCompany } from "@/lib/identity";

const KINDS: [string, string][] = [["clinic", "Clinic or department"], ["diagnostics", "Diagnostics"], ["pharmacy", "Pharmacy"], ["hospital", "Hospital"], ["other", "Other"]];
const BLANK: NewCompany = { code: "", name: "", short_name: "", kind: "clinic", letterhead_of: "", own_books: false, books_code: "", bill_prefix: "", receipt_prefix: "" };
const caps = (v: string, n: number) => v.toUpperCase().replace(/[^A-Z0-9_]/g, "").slice(0, n);

export function AddCompanyDialog({ open, onClose, companies, main, onSaved }: {
  open: boolean; onClose: () => void; companies: Company[]; main: Company; onSaved: (out: Identity) => void;
}) {
  const [f, setF] = useState<NewCompany>(BLANK);
  const [ownNumbers, setOwnNumbers] = useState(false);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof NewCompany, v: any) => setF((x) => ({ ...x, [k]: v }));
  const numbers = f.own_books || ownNumbers;
  const ready = f.code.length >= 2 && f.name.trim() && (!f.own_books || (f.books_code ?? "").length >= 2)
    && (!numbers || ((f.bill_prefix ?? "").length >= 2 && (f.receipt_prefix ?? "").length >= 2));

  const close = () => { setF(BLANK); setOwnNumbers(false); onClose(); };
  const save = async () => {
    setSaving(true);
    try {
      onSaved(await identityApi.addCompany({
        ...f, name: f.name.trim(), short_name: (f.short_name || f.name).trim(), letterhead_of: f.letterhead_of || null,
        books_code: f.own_books ? f.books_code : undefined, bill_prefix: numbers ? f.bill_prefix : undefined, receipt_prefix: numbers ? f.receipt_prefix : undefined,
      }));
      toast.success(`${f.name.trim()} added`, { description: "Open it below to add its address, contacts and logo, and choose the services it bills." });
      close();
    } catch (e: any) {
      toast.error("Not added", { description: e?.message || "Try again." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a company</DialogTitle>
          <DialogDescription>A subsidiary, clinic or department that bills on its own.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="nc-name">Name</Label>
            <Input id="nc-name" value={f.name} maxLength={160} placeholder="Eye Clinic"
              onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, name: v, code: x.code && x.code !== caps(x.name.replace(/\s+/g, "_"), 20) ? x.code : caps(v.trim().replace(/\s+/g, "_"), 20) })); }} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="nc-short">Short name</Label>
            <Input id="nc-short" value={f.short_name} maxLength={40} placeholder={f.name || "Eye"} onChange={(e) => set("short_name", e.target.value)} />
            <p className="text-xs text-muted-foreground">On badges and lists.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="nc-code">Code</Label>
            <Input id="nc-code" className="font-mono" value={f.code} onChange={(e) => set("code", caps(e.target.value, 20))} />
            <p className="text-xs text-muted-foreground">Fixed once added. Records carry it.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="nc-kind">Kind</Label>
            <select id="nc-kind" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.kind} onChange={(e) => set("kind", e.target.value)}>
              {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="nc-lh">Its papers print on</Label>
            <select id="nc-lh" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.letterhead_of ?? ""} onChange={(e) => set("letterhead_of", e.target.value)}>
              <option value="">Its own letterhead</option>
              {companies.filter((c) => !c.letterhead_of).map((c) => <option key={c.code} value={c.code}>{c.short_name}'s letterhead</option>)}
            </select>
          </div>

          <fieldset className="space-y-2 rounded-md border border-border p-3 sm:col-span-2">
            <legend className="px-1 text-sm font-medium">Where its money goes</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="nc-books" className="mt-1" checked={!f.own_books} onChange={() => set("own_books", false)} />
              <span>Into {main.short_name}'s books<span className="block text-xs text-muted-foreground">Its bills are {main.short_name}'s income in Roy Books, shown as its own on its bills and reports.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="nc-books" className="mt-1" checked={f.own_books} onChange={() => set("own_books", true)} />
              <span>Its own books<span className="block text-xs text-muted-foreground">A company of its own in Roy Books: its own ledger, bank and cash, profit and loss, from {main.short_name}'s go-live date.</span></span>
            </label>
            {f.own_books && (
              <div className="flex items-center gap-2 pl-6">
                <Label htmlFor="nc-books-code" className="text-xs">Roy Books code</Label>
                <Input id="nc-books-code" className="h-8 w-24 font-mono" value={f.books_code} placeholder="EYE" onChange={(e) => set("books_code", caps(e.target.value, 5).replace(/[0-9_]/g, ""))} />
              </div>
            )}
          </fieldset>

          <fieldset className="space-y-2 rounded-md border border-border p-3 sm:col-span-2">
            <legend className="px-1 text-sm font-medium">Bill and receipt numbers</legend>
            {!f.own_books && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={ownNumbers} onChange={(e) => setOwnNumbers(e.target.checked)} /> Numbers of its own (otherwise {main.short_name}'s)
              </label>
            )}
            {numbers && (
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-2"><Label htmlFor="nc-bp" className="text-xs">Bills start with</Label>
                  <Input id="nc-bp" className="h-8 w-20 font-mono" value={f.bill_prefix} placeholder="EYB" onChange={(e) => set("bill_prefix", caps(e.target.value, 4).replace(/[0-9_]/g, ""))} /></span>
                <span className="flex items-center gap-2"><Label htmlFor="nc-rp" className="text-xs">Receipts start with</Label>
                  <Input id="nc-rp" className="h-8 w-20 font-mono" value={f.receipt_prefix} placeholder="EYR" onChange={(e) => set("receipt_prefix", caps(e.target.value, 4).replace(/[0-9_]/g, ""))} /></span>
                <span className="text-xs text-muted-foreground">e.g. {f.bill_prefix || "EYB"}-{new Date().getFullYear()}-000001</span>
              </div>
            )}
          </fieldset>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button disabled={!ready || saving} onClick={save}>{saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Add company</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Which services a company bills: find one and move it to this company's bill, or back to the main company's. */
export function CompanyServices({ c, main }: { c: Company; main: Company }) {
  const qc = useQueryClient();
  const [term, setTerm] = useState("");
  const mine = useQuery({ queryKey: ["company-services", c.code], queryFn: () => api.hospital.coverage.services({ company: c.code, limit: 500 }) });
  const found = useQuery({ queryKey: ["company-services-find", term.trim()], queryFn: () => api.hospital.coverage.services({ q: term.trim(), limit: 20 }),
    enabled: term.trim().length >= 3 });
  const move = useMutation({
    mutationFn: ({ id, to }: { id: number; to: string }) => api.hospital.coverage.updateService(id, { company: to }),
    onSuccess: (_d, v) => {
      toast.success(v.to ? `Now on ${c.short_name}'s bills` : `Back on ${main.short_name}'s bills`, { description: "Bills made from now on. Bills already made stay as they are." });
      for (const k of ["company-services", "company-services-find", "urology-prices", "service-price-list"]) void qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: any) => toast.error("Not changed", { description: e?.message }),
  });
  const own: any[] = mine.data?.services ?? [];
  const list: any[] = (found.data?.services ?? []).filter((s: any) => s.service_code !== "PHARM-GENERIC");
  const row = (s: any) => {
    const ours = s.company === c.code;
    return (
      <li key={s.id} className="flex flex-wrap items-center gap-2 py-1.5">
        <span className="min-w-[10rem] flex-1 text-sm">{s.name}</span>
        <span className="text-xs text-muted-foreground">{ours ? `${c.short_name} bills it` : s.company ? `${s.company} bills it` : `${main.short_name} bills it`}</span>
        <Button size="sm" variant="outline" className="h-7" disabled={move.isPending} onClick={() => move.mutate({ id: s.id, to: ours ? "" : c.code })}>
          {ours ? `Back to ${main.short_name}` : `Make it ${c.short_name}'s`}
        </Button>
      </li>
    );
  };
  return (
    <div className="space-y-2 sm:col-span-2">
      <Label>Services it bills</Label>
      <p className="text-xs text-muted-foreground">When one of these is ordered it goes on {c.short_name}'s bill. Everything else stays on {main.short_name}'s.</p>
      {mine.isLoading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        : own.length ? <ul className="divide-y rounded-md border px-3">{own.map(row)}</ul>
        : <p className="text-xs text-muted-foreground">None yet.</p>}
      <div className="relative max-w-sm"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input className="h-9 pl-8" placeholder="Find a service (3 letters or more)" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
      {term.trim().length >= 3 && (found.isFetching ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        : list.length ? <ul className="divide-y rounded-md border px-3">{list.map(row)}</ul>
        : <p className="text-xs text-muted-foreground">Nothing by that name.</p>)}
    </div>
  );
}

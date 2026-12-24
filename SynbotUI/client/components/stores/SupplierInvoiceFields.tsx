/**
 * The supplier's invoice, entered where stock is received (item 6.1; rec 160): supplier, invoice number, date, amount
 * and a photo or scan. Used by the pharmacy's receive forms; the department stores' reorder dialog has the same fields.
 * The server records it once and posts the supplier bill when the stock went into the books, otherwise keeps it for
 * Finance (Purchases & Payables > Invoices from stores).
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AddSupplierDialog } from "@/components/stores/AddSupplier";
import { api } from "@/lib/api-client";

/** free: received free of charge (a trial or donation, pharmacy meeting Dec 2026) - no invoice, nil cost, and what is
 *  left can be archived later (Pharmacy > Inventory > Free stock). */
export type InvoiceState = { supplier_id: string; supplier_name: string; number: string; date: string; amount: string; file: File | null; free?: boolean };
export const emptyInvoice = (): InvoiceState => ({
  supplier_id: "", supplier_name: "", number: "", date: new Date().toISOString().slice(0, 10), amount: "", file: null, free: false,
});

/** The receive request's invoice fields (the supplier's name also fills the batch's free-text supplier). */
export function invoicePayload(v: InvoiceState) {
  if (v.free) return { free: true, supplier: v.supplier_name.trim() || undefined, supplier_id: v.supplier_id || undefined };
  return {
    supplier: v.supplier_name.trim() || undefined,
    supplier_id: v.supplier_id || undefined,
    supplier_invoice_number: v.number.trim() || undefined,
    invoice_date: v.number.trim() ? v.date || undefined : undefined,
    invoice_amount: v.number.trim() && Number(v.amount) > 0 ? Number(v.amount) : undefined,
  };
}

/** No invoice number = no invoice; with one, the supplier and an amount (or a unit cost) are needed. */
export function invoiceReady(v: InvoiceState, unitCost?: string | number) {
  return !!v.free || !v.number.trim() || (!!v.supplier_name.trim() && (Number(v.amount) > 0 || Number(unitCost) > 0));
}

/** After the receive call: attach the photo/scan and say where the invoice went. */
/** The server stops the same quantity of the same item received twice in a day (pharmacy, 23 Dec 2026: one delivery
 *  went in three times). Ask; send again only when it really is a second delivery. */
export async function askIfRepeat<T>(send: (repeatOk: boolean) => Promise<T>): Promise<T> {
  try {
    return await send(false);
  } catch (e: any) {
    const msg = String(e?.message ?? "");
    if (!/already received/i.test(msg)) throw e;
    if (window.confirm(`${msg}\n\nPress OK only if this is a second delivery. Cancel if it is the same one.`)) return send(true);
    throw new Error("Not received again: it is already in stock.");
  }
}

/** Add Drug: a drug already on the list looks like the one typed (pharmacy, 24 Dec 2026: "Glimepiride 2mg" made a
 *  second copy of GLIMEPIRIDE 2MG TAB, so its new batch and expiry never reached the one on sale). OK puts the stock
 *  into that drug; a real new drug is confirmed and added. */
export async function askIfSimilar<T>(send: (same: { into_formulary_id?: number; new_drug_ok?: boolean }) => Promise<T>): Promise<T> {
  try {
    return await send({});
  } catch (e: any) {
    const msg = String(e?.message ?? "");
    const m = /similar drug on the list: (.*?) \[#(\d+)\]/i.exec(msg);
    if (!m) throw e;
    const shown = msg.replace(/ \[#\d+\]/, "");
    if (window.confirm(`${shown}\n\nPress OK to add this stock to ${m[1]}.\nCancel if it is a different drug.`)) return send({ into_formulary_id: Number(m[2]) });
    if (window.confirm(`Add it as a new drug, separate from ${m[1]}?`)) return send({ new_drug_ok: true });
    throw new Error("Nothing was added.");
  }
}

export async function afterReceive(result: any, file: File | null, notify: (title: string, description?: string, bad?: boolean) => void) {
  const price = result?.price;
  if (price) notify(price.ok ? `Sells at \u20A6${Number(price.selling_price).toLocaleString()}` : "The stock is in; the selling price was not changed", price.why, !price.ok);
  const inv = result?.invoice;
  if (!inv) return;
  if (file && inv.invoice_id) {
    try { await api.hospital.supplierInvoices.upload(inv.invoice_id, file); }
    catch (e: any) { notify("Invoice saved, but the photo did not attach", e?.message, true); }
  }
  notify(inv.status === "BILLED" ? `Bill ${inv.bill_number} posted to Purchases & Payables` : "Invoice saved for Finance", inv.status_note ?? undefined);
}

/**
 * Bought or free: the first question when stock comes in, asked as two plain choices at the top of every receive
 * form (pharmacy and department stores) instead of a small toggle further down.
 */
export function StockKindChoice({ free, onChange, className }: { free: boolean; onChange: (free: boolean) => void; className?: string }) {
  const opt = (on: boolean, title: string, sub: string, isFree: boolean) => (
    <button type="button" onClick={() => onChange(isFree)} aria-pressed={on}
      className={`flex-1 rounded-lg border-2 px-3 py-2 text-left transition-colors ${on
        ? (isFree ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-500/10" : "border-primary bg-primary/[0.06]")
        : "border-border hover:border-primary/40 hover:bg-muted/40"}`}>
      <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <span className={`flex h-4 w-4 items-center justify-center rounded-full border-2 ${on ? (isFree ? "border-emerald-600" : "border-primary") : "border-muted-foreground/40"}`}>
          {on && <span className={`h-2 w-2 rounded-full ${isFree ? "bg-emerald-600" : "bg-primary"}`} />}
        </span>
        {title}
      </span>
      <span className="mt-0.5 block pl-6 text-xs text-muted-foreground">{sub}</span>
    </button>
  );
  return (
    <div className={className} data-tour-id="receive-free-toggle">
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Is this stock free?</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        {opt(!free, "Bought stock", "Paid for: a supplier's invoice and a unit cost.", false)}
        {opt(free, "Free stock", "A trial or donation: no invoice, nil cost, kept as its own batch.", true)}
      </div>
    </div>
  );
}

export function SupplierInvoiceFields({ value, onChange, goods, kindAbove }: { value: InvoiceState; onChange: (v: InvoiceState) => void; goods?: number;
  /** The Bought / Free choice is shown above the form (StockKindChoice): leave the toggle out here. */
  kindAbove?: boolean }) {
  const set = (p: Partial<InvoiceState>) => onChange({ ...value, ...p });
  const [search, setSearch] = useState(value.supplier_name);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  useEffect(() => { setSearch(value.supplier_name); }, [value.supplier_name]);
  const sup = useQuery({
    queryKey: ["store-suppliers", search],
    queryFn: () => api.hospital.stores.get("/suppliers", { search }),
    enabled: open && search.trim().length >= 2,
    staleTime: 60_000,
  });
  const list: any[] = sup.data?.suppliers ?? [];
  const amount = Number(value.amount) || 0;
  const free = !!value.free;

  return (
    <div className="grid grid-cols-2 gap-3 rounded-md border p-3">
      <div className="col-span-2 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground" data-tour-id="supplier-invoice">How it came in</p>
          {!kindAbove && <div className="inline-flex rounded-md border p-0.5 text-xs" data-tour-id="receive-free-toggle">
            <button type="button" className={`rounded px-2.5 py-1 ${!free ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => set({ free: false })}>Supplier's invoice</button>
            <button type="button" className={`rounded px-2.5 py-1 ${free ? "bg-emerald-600 text-white" : "hover:bg-muted"}`} onClick={() => set({ free: true, number: "", amount: "" })}>Free stock</button>
          </div>}
        </div>
        {free ? (
          <p className="rounded-md bg-emerald-500/10 px-2 py-1.5 text-[11px] text-emerald-900 dark:text-emerald-200">
            Free stock (a trial or a donation): no invoice and no cost. It sells at the drug's selling price with nothing against it, and no bill goes to Finance.
            It is kept as its own batch, so whatever is left can be archived at your cut-off (for example 1 January) from Inventory &gt; Free stock.
            Only free stock can be archived.
          </p>
        ) : (
          <p className="text-[11px] text-muted-foreground">Enter the invoice that came with the delivery and attach a photo. It goes to Finance as a supplier bill. Leave the invoice number blank if there was none.</p>
        )}
      </div>
      <div className="relative col-span-2 space-y-1 sm:col-span-1">
        <Label className="text-xs">{free ? "Given by (supplier, optional)" : "Supplier"}</Label>
        <Input value={search} placeholder="Search suppliers…"
          onChange={(e) => { setSearch(e.target.value); setOpen(true); onChange({ ...value, supplier_id: "", supplier_name: e.target.value }); }}
          onBlur={() => setTimeout(() => setOpen(false), 150)} />
        {open && list.length > 0 && !value.supplier_id && (
          <div className="absolute z-50 mt-1 max-h-40 w-full overflow-y-auto rounded-md border bg-popover shadow-md">
            {list.map((s) => (
              <button key={s.id} type="button" className="w-full px-3 py-1.5 text-left text-sm hover:bg-accent"
                onMouseDown={() => { set({ supplier_id: String(s.id), supplier_name: s.name }); setOpen(false); }}>{s.name}</button>
            ))}
          </div>
        )}
        {value.supplier_id ? <p className="text-[11px] text-emerald-600 dark:text-emerald-400">On the supplier list.</p>
          : <button type="button" className="text-xs font-medium text-primary hover:underline" data-tour-id="add-supplier" onClick={() => setAdding(true)}>
              {value.supplier_name.trim().length >= 2 ? `Not on the list? Add ${value.supplier_name.trim()} as a new supplier` : "Add a new supplier"}</button>}
        <AddSupplierDialog open={adding} name={value.supplier_name} onClose={() => setAdding(false)} onAdded={(s) => { set({ supplier_id: s.id, supplier_name: s.name }); setOpen(false); }} />
      </div>
      {!free && <>
      <div className="space-y-1">
        <Label className="text-xs">Invoice no.</Label>
        <Input value={value.number} onChange={(e) => set({ number: e.target.value })} />
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Invoice date</Label>
        <Input type="date" value={value.date} onChange={(e) => set({ date: e.target.value })} />
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Invoice amount (₦)</Label>
        <Input type="number" value={value.amount} onChange={(e) => set({ amount: e.target.value })} placeholder={goods ? String(goods) : "total on the invoice"} />
        {!!goods && amount > goods && <p className="text-[11px] text-muted-foreground">₦{(amount - goods).toLocaleString()} over the stock value - booked as delivery / other charges.</p>}
      </div>
      <div className="col-span-2 space-y-1">
        <Label className="text-xs">Photo or scan of the invoice (PDF, JPG, PNG - up to 10 MB)</Label>
        <Input type="file" accept="application/pdf,image/*" capture="environment" onChange={(e) => set({ file: e.target.files?.[0] ?? null })} />
      </div>
      </>}
    </div>
  );
}

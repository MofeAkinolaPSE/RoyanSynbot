import { useIdentity } from "@/lib/identity";
import { StartRefundButton } from "@/components/billing/Refunds";
import { PaysPrivatelyTag } from "@/components/shared/PayerTag";
import { Mrn } from "@/components/shared/Mrn";
import { Fragment, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ShowMeHow } from "@/components/tour/ShowMeHow";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  User, ReceiptText, CreditCard, Building, Plus, ExternalLink, Loader2,
  ShieldOff, Ban, Pencil, Printer, Percent, Undo2, Unlock, FileText, Wallet, LogOut
} from "lucide-react";
import { api } from "@/lib/api-client";
import { HmoServicesCheck } from "@/components/hmo/HmoServicesCheck";
import { ServiceWalkIn } from "@/components/billing/ServiceWalkIn";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/components/AuthProvider";
import { SectionLabel, PANEL_WIDTH } from "@/components/shared/panel-shared";
import { NO_WAY, PaidWays, waysProblem, withRest, type PaidWay } from "@/components/billing/PaidWays";
import { cn } from "@/lib/utils";
import { CorrectionPen } from "@/components/billing/CorrectionPen";
import { VisitPayerSwitch } from "@/components/shared/VisitPayer";
import { lineAmount, registrationLine, TakeOffRegistration } from "@/components/frontdesk/RegistrationFee";
import { PatientWalletCard } from "@/components/billing/PatientWalletCard";
import { HopeCardCheck } from "@/components/billing/HopeCardCheck";
import { books } from "@/lib/books-api";
import { askConfirm, askText } from "@/lib/ask";
import { PayAfterCareButton, PayAfterCareTag } from "@/components/billing/PayAfterCare";
import { InvoiceRecalls } from "@/components/recalls/RecallWorkspace";
import { BillLinesEditor } from "@/components/billing/BillLinesEditor";
import { BillHeldBack } from "@/components/billing/BillHeldBack";
import { StayOtherBills } from "@/components/billing/StayOtherBills";
import { ChargeRow } from "@/components/billing/ChargeBreakdown";
import { OwedBanner } from "@/components/billing/OwedBanner";
import { ReceiptSignatureDialog } from "@/components/billing/ReceiptSignatureDialog";
import { PrintReceipt, receiptUrl } from "@/components/billing/PrintReceipt";
import {
  fmtDate, elapsed, naira, BillBadge, ClaimBadge, DetailRow,
  PAYMENT_METHODS, PAYMENT_METHOD_LABELS, chequeRef, chequeAgain, CLAIM_STATUSES, OPEN_BILL_STATUSES,
  RoomLine,
} from "@/components/billing/billing-shared";

interface BillingWorkspacePanelProps {
  bill: {
    id: number;
    patient_id?: number;
    patient_name?: string;
    patient_mrn?: string;
    encounter_id?: number;
    bill_number?: string;
    status?: string;
    billed_at?: string;
  } & Record<string, any>;
  onClose: () => void;
  initialTab?: string;
  /** Open straight on "receive payment", the amount pre-filled with what is outstanding. */
  receive?: boolean;
}

const emptyPayment = { amount: "", payment_method: "", reference: "" };      // the method is chosen, never assumed
const emptyClaim = { insurer_name: "", claim_amount: "", notes: "" };
const emptyClaimUpdate = { status: "approved", authorisation_code: "", approved_amount: "", notes: "" };

export function BillingWorkspacePanel({ bill: initialBill, onClose, initialTab, receive }: BillingWorkspacePanelProps) {
  const navigate = useNavigate();
  const { company } = useIdentity();
  const { toast } = useToast();
  const { roles } = useAuth();
  // the cashier receives payment and does not give discounts (pharmacy meeting, Dec 2026)
  const cashierOnly = roles.length > 0 && roles.every((r) => r === "cashier" || r === "receptionist");
  const isAdmin = roles.includes("admin");
  const qc = useQueryClient();
  const [tab, setTab] = useState(initialTab ?? (receive ? "payments" : "detail"));

  const [adding, setAdding] = useState(false);      // one more test, medicine or service for this patient, on the same visit
  const [letGo, setLetGo] = useState(true);
  const [signFor, setSignFor] = useState<{ id: number | string; number?: string } | null>(null);
  const [paymentFormOpen, setPaymentFormOpen] = useState(!!receive);
  const [paymentForm, setPaymentForm] = useState({ ...emptyPayment });
  const [claimFormOpen, setClaimFormOpen] = useState(false);
  const [claimForm, setClaimForm] = useState({ ...emptyClaim });
  const [editingClaimId, setEditingClaimId] = useState<number | null>(null);
  const [claimUpdateForm, setClaimUpdateForm] = useState({ ...emptyClaimUpdate });

  // A revised bill (lines changed) is a new bill: the panel follows it.
  const [billId, setBillId] = useState(String(initialBill.id));

  const { data, isLoading } = useQuery({
    queryKey: ["billing-panel-detail", billId],
    queryFn: () => api.hospital.billing.getBill(billId),
    refetchInterval: 15_000,
  });
  const bill: typeof initialBill = { ...initialBill, ...(data?.bill ?? {}) };
  const items: any[] = data?.items ?? [];
  // The "misc" bucket mostly holds the registration fee: name it after what is in it.
  const miscItems = items.filter((it: any) => !["consultation", "lab", "pharmacy", "ward", "procedure", "imaging"].includes(String(it.category || "misc").toLowerCase()));
  const miscLabel = miscItems.length && miscItems.every((it: any) => it.source === "registration" || /regist/i.test(it.description || ""))
    ? "Registration"
    : miscItems.some((it: any) => it.source === "registration" || /regist/i.test(it.description || "")) ? "Registration & other" : "Other services";
  const payments: any[] = data?.payments ?? [];
  const claims: any[] = data?.claims ?? [];

  // The patient's prepaid-card balance — shown when paying by card, and guards the amount.
  const { data: walletData } = useQuery({
    queryKey: ["patient-wallet", bill.patient_id],
    queryFn: () => books.get<{ balance: string }>(`/patients/${bill.patient_id}/wallet`),
    enabled: !!bill.patient_id,
  });
  const walletBalance = Number(walletData?.balance ?? 0);

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["billing-panel-detail", billId] });
    void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
    void qc.invalidateQueries({ queryKey: ["hospital-billing-stats"] });
  };

  const [discountAmount, setDiscountAmount] = useState("");
  const [discountReason, setDiscountReason] = useState("");

  const discountMut = useMutation({
    mutationFn: () =>
      api.hospital.billing.requestDiscount(
        bill.id, Number(discountAmount), discountReason.trim() || undefined,
      ),
    onSuccess: () => {
      setDiscountAmount("");
      setDiscountReason("");
      void qc.invalidateQueries({ queryKey: ["bill", bill.id] });
      void qc.invalidateQueries({ queryKey: ["hospital-bills"] });
      toast({
        title: "Discount sent for approval",
        description: "The bill cannot be settled until an admin decides.",
      });
    },
    onError: (e: any) =>
      toast({ title: "Could not apply discount", description: e?.message, variant: "destructive" }),
  });

  // How it is paid (client, 19 Dec 2026): all of it, only some of the items, or part of the money.
  const [how, setHow] = useState<"full" | "items" | "part">("full");
  const [later, setLater] = useState<number[]>([]);      // the items left for later
  useEffect(() => { setHow("full"); setLater([]); }, [billId]);

  // Part cash, part POS or transfer (Scancare, 21 Dec 2026): null = one way
  const [ways, setWays] = useState<PaidWay[] | null>(null);
  const waysSet = useRef(false);      // card + the rest was chosen as the form opened: keep it
  useEffect(() => { if (waysSet.current) { waysSet.current = false; return; } setWays(null); }, [billId, paymentFormOpen]);

  const [chequeBank, setChequeBank] = useState("");
  const paidOn = useRef<string | null>(null);     // a cheque confirmed for a second patient is paid again on the same bill
  const paymentMut = useMutation({
    mutationFn: async (confirmCheque?: boolean) => {
      const amount = entered, left = Math.max(outstanding - entered, 0);
      let on = confirmCheque === true && paidOn.current ? paidOn.current : billId;
      if (!(confirmCheque === true && paidOn.current) && how === "items" && later.length) {
        const ticked = items.filter((i: any) => !later.includes(i.id));
        // what is not paid for now waits on the visit, on no bill, and is not given until it is paid (client, 30 Dec
        // 2026): the bill is for the ticked items only. A line typed on the bill, or a stay's nights, go on a second bill.
        const waits = !stay && items.filter((i: any) => later.includes(i.id)).every((i: any) => i.source && !["room_nights", "nursing_days"].includes(i.source));
        const r = waits
          ? await api.hospital.billing.reviseBill(billId, { keep: Object.fromEntries(ticked.map((i: any) => [i.id, Number(i.quantity) || 1])), leave_off: false, reason: "paying for these now; the rest waits until the patient comes back" })
          : await api.hospital.billing.splitBill(billId, ticked.map((i: any) => i.id));
        on = String(r.bill.id);
        setBillId(on);
      }
      paidOn.current = on;
      const cheque = paymentForm.payment_method === "cheque";
      const res = ways ? await api.hospital.billing.recordPaymentsTogether(on, withRest(ways, amount).map((p) => ({ ...p, reference: p.reference || undefined })), confirmCheque === true)
        : await api.hospital.billing.recordPayment(on, {
        amount, payment_method: paymentForm.payment_method,
        reference: (cheque ? chequeRef(paymentForm.reference, chequeBank) : paymentForm.reference) || undefined,
        confirm_cheque: confirmCheque === true,
      });
      return { ...res, on, left };
    },
    onSuccess: async (res: any) => {
      const part = res.bill_status === "partial";
      toast({ title: `Receipt ${res.payment?.receipt_number ?? ""} issued`,
              description: part ? `Part payment: ${naira(res.left)} stays on the patient's account.`
                : res.left > 0 ? `These items are paid. The others, ${naira(res.left)}, wait on the visit: they are given when paid (Detail, Not paid for yet).` : `Bill is now ${res.bill_status}. Posted to the books.` });
      // part payment accepted: the patient may go ahead now, the balance stays on their account (walkthrough, 9 Dec 2026)
      if (part && letGo && !bill.released_at) {
        try { await api.hospital.billing.releaseBill(res.on, "Part payment accepted"); } catch { /* the cashier can release from the bill */ }
      }
      // then an HMO patient signs the receipt (tablet or screen) and the receipt opens after. Private patients and
      // Scancare do not sign (client, 11 Dec 2026): their receipt opens straight away.
      const pid = res.payment_id ?? res.payment?.id;
      if (pid && bill.payer_type === "hmo" && company(bill.entity).hmo_receipt_signature) setSignFor({ id: pid, number: res.payment?.receipt_number });
      else if (pid) window.open(`#/hospital/billing/${res.on}/invoice?receipt=${pid}`, "_blank");
      setPaymentForm({ ...emptyPayment }); setChequeBank(""); paidOn.current = null;
      setPaymentFormOpen(false);
      setHow("full"); setLater([]);
      invalidateAll();
      void qc.invalidateQueries({ queryKey: ["billing-panel-detail"] });
      void qc.invalidateQueries({ queryKey: ["patient-owed"] });
      void qc.invalidateQueries({ queryKey: ["patient-wallet", bill.patient_id] });
    },
    onError: (e: any) => chequeAgain(e) ? paymentMut.mutate(true) : toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const waiveMut = useMutation({
    mutationFn: () => api.hospital.billing.waiveBill(billId, {}),
    onSuccess: () => { toast({ title: "Bill waived" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const writeOffMut = useMutation({
    mutationFn: () => api.hospital.billing.writeOffBill(billId, {}),
    onSuccess: () => { toast({ title: "Bill written off" }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const claimMut = useMutation({
    mutationFn: () => api.hospital.billing.createClaim({
      ...claimForm,
      claim_amount: Number(claimForm.claim_amount),
      bill_id: initialBill.id,
    }),
    onSuccess: () => {
      toast({ title: "HMO claim submitted" });
      setClaimForm({ ...emptyClaim });
      setClaimFormOpen(false);
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const claimUpdateMut = useMutation({
    mutationFn: (vars: { claimId: number; status: string; authorisation_code?: string; approved_amount?: string; notes?: string }) =>
      api.hospital.billing.updateClaim(String(vars.claimId), {
        status: vars.status,
        authorisation_code: vars.authorisation_code || undefined,
        approved_amount: vars.approved_amount ? Number(vars.approved_amount) : undefined,
        notes: vars.notes || undefined,
      }),
    onSuccess: () => {
      toast({ title: "Claim updated" });
      setEditingClaimId(null);
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Corrections at the cashier: a receipt keyed wrongly is voided (with a reason) and the right one recorded; a bill
  // raised wrongly is voided once its receipts are voided, and the orders can then be billed again. Roy Books follows.
  const booksNote = (res: any) => res?.books?.message ? ` Roy Books: ${res.books.message}` : "";
  const voidPaymentMut = useMutation({
    mutationFn: (v: { id: number; reason: string }) => api.hospital.billing.voidPayment(v.id, v.reason),
    onSuccess: (res: any) => {
      toast({ title: "Receipt voided", description: `Bill is now ${res.bill_status}. Record the correct receipt below.${booksNote(res)}` });
      setPaymentFormOpen(true);
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Could not void the receipt", description: e.message, variant: "destructive" }),
  });
  const voidBillMut = useMutation({
    mutationFn: (reason: string) => api.hospital.billing.voidBill(billId, reason),
    onSuccess: (res: any) => {
      toast({ title: "Bill voided", description: `${bill.visit_open && bill.inpatient ? "The patient is still in the bed, and the stay is billed again at discharge." : "Its orders can be billed again (Send to cashier)."}${booksNote(res)}` });
      invalidateAll();
    },
    onError: (e: any) => toast({ title: "Could not void the bill", description: e.message, variant: "destructive" }),
  });
  // Void corrects a bill; this ends the stay with nothing charged (client, 21 Dec 2026)
  const cancelStayMut = useMutation({
    mutationFn: (reason: string) => api.hospital.billing.cancelStay(bill.encounter_id, reason),
    onSuccess: (res: any) => {
      toast({ title: "Bills voided, patient discharged", description: [
        `${naira(res.not_charged)} is not charged.`, res.beds_freed ? "The bed is free." : "",
        res.kept?.length ? `Left as it is: ${res.kept.map((k: any) => `${k.bill_number} (${k.why})`).join(", ")}.` : "",
        "Finance and management are told."].filter(Boolean).join(" ") });
      invalidateAll();
      void qc.invalidateQueries();
    },
    onError: (e: any) => toast({ title: "Could not void and discharge", description: e.message, variant: "destructive" }),
  });
  // the patient goes home owing: nothing is voided, the balance stays on their account (client, 28 Dec 2026)
  const owingMut = useMutation({
    mutationFn: (reason: string) => api.hospital.billing.dischargeOwing(bill.encounter_id, reason),
    onSuccess: (res) => {
      toast({ title: "Patient discharged, balance owed", description: [
        res.owed > 0 ? `${naira(res.owed)} stays on the patient's account (${res.bills.map((b) => b.bill_number).join(", ")}).` : "Nothing was owed.",
        res.beds_freed ? "The bed is free." : "", "The cashier, finance and management are told."].filter(Boolean).join(" ") });
      invalidateAll();
      void qc.invalidateQueries();
    },
    onError: (e: any) => toast({ title: "Could not discharge", description: e.message, variant: "destructive" }),
  });
  const releaseMut = useMutation({
    mutationFn: (reason: string) => api.hospital.billing.releaseBill(billId, reason),
    onSuccess: () => { toast({ title: "Services released", description: "Lab, scan and pharmacy can now serve this bill; the balance stays on the patient's account." }); invalidateAll(); },
    onError: (e: any) => toast({ title: "Could not release", description: e.message, variant: "destructive" }),
  });
  const askVoidPayment = async (p: any) => {
    const reason = await askText(`Void receipt ${p.receipt_number ?? "#" + p.id} for ${naira(p.amount)}?\nGive the reason (wrong amount, wrong method, wrong patient...). You can record the correct receipt straight after.`);
    if (reason && reason.trim().length >= 3) voidPaymentMut.mutate({ id: p.id, reason: reason.trim() });
  };
  const askVoidBill = async () => {
    const reason = await askText(`Void bill ${bill.bill_number ?? "#" + bill.id}?\nThe invoice is reversed in Roy Books and its orders can be billed again.${bill.visit_open && bill.inpatient ? "\nThis corrects the bill only: the patient stays in the bed and is billed again at discharge. To charge nothing and discharge the patient, use Void all and discharge." : ""} Give the reason.`);
    if (reason && reason.trim().length >= 3) voidBillMut.mutate(reason.trim());
  };
  const canCancelStay = !!bill.visit_open && !!bill.encounter_id && roles.some((r) => ["admin", "finance", "management"].includes(r));
  const stayWord = bill.inpatient ? "stay" : "visit";
  const askCancelStay = async () => {
    const reason = await askText(`Void all bills and discharge this patient?\nEvery unpaid bill on this ${stayWord} is voided and nothing on it is charged again. What was already paid stays, with its receipt. The patient is discharged${bill.inpatient ? " and the bed is freed" : ""}. The notes and the drugs given stay on the record. Give the reason.`);
    if (reason && reason.trim().length >= 3) cancelStayMut.mutate(reason.trim());
  };
  const askOwing = async () => {
    const reason = await askText(`Discharge this patient with the balance owed?\nThe ${stayWord} is billed in full and the patient is discharged${bill.inpatient ? " and the bed is freed" : ""}. Nothing is voided: everything unpaid stays on the patient's account, for the cashier to take when they come back. The cashier, finance and management are told. Give the reason.`, "Will pay on the next visit");
    if (reason && reason.trim().length >= 3) owingMut.mutate(reason.trim());
  };
  const askRelease = async () => {
    const reason = await askText("Release services on a part-paid bill?\nThe patient may go to lab / scan / pharmacy now; the balance stays on their account. Give the reason.", "Part payment accepted");
    if (reason && reason.trim().length >= 3) releaseMut.mutate(reason.trim());
  };
  const standingPayments = payments.filter((p: any) => (p.status ?? "posted") !== "void");
  const isHmo = Number(bill.hmo_covered ?? 0) > 0 || !!bill.hmo_id;
  // every bill of the visit on one invoice, with one total (client, 19 Dec 2026)
  const wholeVisit = bill.encounter_id ? "?visit=1" : "";

  // Edit bill (client, 19 Dec 2026): a mix-up is put right at the cashier. Money already taken is voided first, with the
  // reason, so the receipt and the books say what was really paid; the right amount is then received again.
  const [editing, setEditing] = useState<null | "opening" | "now">(null);
  const editBill = async () => {
    if (standingPayments.length) {
      if (standingPayments.some((p: any) => p.external_source || ["waiver", "hmo"].includes(p.payment_method))) {
        toast({ title: "This bill is corrected under Corrections", description: "It has a waiver, an HMO payment or a payment from the old system on it." });
        setTab("corrections");
        return;
      }
      const reason = await askText(`${naira(bill.amount_paid)} was received on this bill.\nTo change it, ${standingPayments.length > 1 ? "its receipts are" : "its receipt is"} voided now. Change the items, save, then receive the right amount again${standingPayments.some((p: any) => p.payment_method === "wallet") ? " (money taken from the patient card goes back on it)" : ""}. What was wrong?`);
      if (!reason || reason.trim().length < 3) return;
      setEditing("opening");
      try {
        for (const p of standingPayments) await api.hospital.billing.voidPayment(p.id, `Bill edited: ${reason.trim()}`);
      } catch (e: any) {
        setEditing(null); invalidateAll();
        toast({ title: "Could not open the bill for changes", description: e?.message, variant: "destructive" });
        return;
      }
      void qc.invalidateQueries({ queryKey: ["patient-wallet", bill.patient_id] });
      await qc.refetchQueries({ queryKey: ["billing-panel-detail", billId] });
      invalidateAll();
    }
    setTab("detail");
    setEditing("now");
  };

  const status = bill.status;
  const isOpen = OPEN_BILL_STATUSES.includes(status as any);
  const outstanding = Number(bill.outstanding ?? 0);
  // The cashier confirms rather than types: the amount is what is outstanding, typed only for a part payment.
  // An admitted patient's bill holds the whole stay (client, 17 Dec 2026): what was used since, and the stay's other
  // unpaid bills, are put on one bill before the money is taken.
  const stay = data?.stay;
  const gathered = useRef(false);
  const gather = useMutation({
    mutationFn: () => api.hospital.billing.billStay(stay.encounter_id),
    onSuccess: (r: any) => {
      const mine = (r?.stay_bills ?? []).filter((b: any) => company(b.entity).code === company(bill.entity).code);
      const next = mine.find((b: any) => String(b.id) === billId) ?? [...mine].reverse().find((b: any) => b.outstanding > 0) ?? mine[mine.length - 1];
      setPaymentForm((f) => ({ ...f, amount: "" }));
      invalidateAll();
      for (const k of ["open-stays", "encounter-charges", "patient-owed"]) void qc.invalidateQueries({ queryKey: [k] });
      if (next && String(next.id) !== billId) { setBillId(String(next.id)); toast({ title: `The whole stay is on bill ${next.bill_number}` }); }
    },
    onError: (e: any) => toast({ title: "Could not put the stay on one bill", description: e?.message, variant: "destructive" }),
  });
  const canGather = !!stay && (stay.waiting > 0 || (standingPayments.length === 0 && isOpen && stay.bills.some((b: any) => b.status !== "partial" && company(b.entity).code === company(bill.entity).code)));
  useEffect(() => {
    if (!paymentFormOpen || !canGather || gathered.current || gather.isPending) return;
    gathered.current = true;
    gather.mutate();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentFormOpen, canGather]);
  const replacedBy = status === "void" ? data?.replaced_by : null;
  const replaced = replacedBy && (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border-2 border-primary/40 bg-primary/5 px-3 py-2 text-sm" data-tour-id="bill-replaced">
      <div>
        <p className="font-semibold">Replaced by {replacedBy.bill_number}</p>
        <p className="text-xs text-muted-foreground">Nothing is owed on this one. {replacedBy.bill_number}: {naira(replacedBy.patient_due)}, {Number(replacedBy.outstanding) > 0 ? `${naira(replacedBy.outstanding)} to pay` : "paid in full"}.</p>
      </div>
      <Button size="sm" onClick={() => { setPaymentForm({ ...emptyPayment }); setBillId(String(replacedBy.id)); }}>Open {replacedBy.bill_number}</Button>
    </div>
  );

  // Money on the card while a payment is taken another way: it is usually the deposit, received a second time.
  const cardUsable = company(bill.entity).patient_card && walletBalance > 0;
  const [newMoney, setNewMoney] = useState(false);
  useEffect(() => { setNewMoney(false); }, [billId, paymentForm.payment_method, paymentFormOpen]);
  const askNew = cardUsable && (ways ? ways.every((w) => w.payment_method && w.payment_method !== "wallet") : ["cash", "pos", "transfer", "card"].includes(paymentForm.payment_method));
  // the card pays what it can; the rest is paid now by cash, POS or transfer, on the same receipt step (cashier, 30 Dec 2026)
  const payFromCard = (rest = true) => {
    const all = walletBalance >= outstanding;
    setPaymentFormOpen(true); setLater([]); setTab("payments");
    if (all || !rest) {
      setWays(null); setHow(all ? "full" : "part");
      setPaymentForm((f) => ({ ...f, payment_method: "wallet", amount: all ? "" : String(walletBalance) }));
    } else {
      setHow("full"); setPaymentForm((f) => ({ ...f, payment_method: "", amount: "" }));
      if (!paymentFormOpen) waysSet.current = true;
      setWays([{ payment_method: "wallet", amount: String(walletBalance), reference: "" }, NO_WAY]);
    }
  };
  const cardShown = company(bill.entity).patient_card && !!bill.patient_id && walletBalance > 0;
  const cardPays = cardShown && isOpen && outstanding > 0;
  const twice = cardUsable && !["void", "waived", "written_off"].includes(String(status))
    ? standingPayments.find((p: any) => !p.external_source && ["cash", "pos", "transfer", "card"].includes(p.payment_method) && Number(p.amount) > 0 && Number(p.amount) <= walletBalance + 0.001) : undefined;
  const fromCardMut = useMutation({
    mutationFn: (id: number) => api.hospital.billing.paymentFromCard(id),
    onSuccess: (r: any) => {
      toast({ title: `Taken from the patient card: receipt ${r.payment?.receipt_number ?? ""}`, description: "The other receipt is void. The money is counted once." });
      invalidateAll();
      void qc.invalidateQueries({ queryKey: ["patient-wallet", bill.patient_id] });
    },
    onError: (e: any) => toast({ title: "Not changed", description: e.message, variant: "destructive" }),
  });

  // a private patient's items come ticked: untick what is not paid for today (client, 30 Dec 2026)
  const openReceive = () => { setPaymentForm({ ...emptyPayment }); setHow(canPick ? "items" : "full"); setLater([]); setPaymentFormOpen(true); setTab("payments"); };
  // Items can be chosen while nothing is paid, discounted or covered on the bill; after that it is full or part.
  const canPick = items.length > 1 && standingPayments.length === 0 && !isHmo && !(Number(bill.discount) > 0) && bill.discount_status !== "pending" && !bill.released_at && status === "pending";
  const lineDue = (i: any) => Number(i.patient_amount ?? i.gross_amount ?? 0);
  const entered = how === "full" ? outstanding
    : how === "items" ? Math.round(items.filter((i: any) => !later.includes(i.id)).reduce((n: number, i: any) => n + lineDue(i), 0) * 100) / 100
    : Number(paymentForm.amount || 0);
  const waysWrong = ways ? waysProblem(ways, entered, walletBalance) : "";

  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className={cn(PANEL_WIDTH.default, "overflow-y-auto p-0 flex flex-col border-l-4 border-l-primary")} side="right">
        {isLoading && !data ? (
          <LoadingSkeleton />
        ) : (
          <>
            <SheetHeader className="px-5 pt-5 pb-4 border-b-2 border-primary/20 bg-primary/10 shrink-0">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <ReceiptText className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <SheetTitle className="text-base leading-tight">{bill.bill_number ?? `Bill #${bill.id}`}</SheetTitle>
                  <ShowMeHow guide="panel:billing" className="-ml-2 h-6 gap-1 px-2 text-xs text-primary" />
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <span className="text-xs text-muted-foreground">{bill.patient_name ?? `Patient ID ${bill.patient_id}`}</span>
                    {bill.patient_mrn && <Badge variant="outline" className="text-xs font-mono"><Mrn v={bill.patient_mrn} /></Badge>}
                    <BillBadge status={status} />
                    {!company(bill.entity).is_main && <Badge variant="outline" className="text-xs">{company(bill.entity).short_name}</Badge>}
                    {bill.stage && <Badge variant="outline" className="text-xs capitalize">{bill.stage}</Badge>}
                    {bill.released_at && <Badge variant="outline" className="text-xs text-blue-600">Released</Badge>}
                    {cardShown && (
                      <button type="button" data-tour-id="bill-card-badge" onClick={() => (cardPays ? payFromCard() : setTab("account"))}
                        title={cardPays ? "Pay from the card" : "Open the patient card"}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/60 bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-500/25 dark:text-emerald-300">
                        <Wallet className="h-3 w-3" /> {naira(walletBalance)} on the card
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">Billed {elapsed(bill.billed_at)} ago</p>
                  {status === "void" && bill.void_reason && <p className="text-xs text-muted-foreground mt-1">Voided: {bill.void_reason}</p>}
                  {bill.pays_privately && (
                    <p className="mt-1 text-xs text-muted-foreground"><PaysPrivatelyTag hmo={bill.hmo_on_file} /> Charged at private prices; nothing goes to the HMO for this visit.</p>
                  )}
                  {bill.pay_after_care && (
                    <p className="mt-1 text-xs text-muted-foreground"><PayAfterCareTag />
                      {typeof bill.pay_after_care === "object" && <> {bill.pay_after_care.by ? `${bill.pay_after_care.by}: ` : ""}{bill.pay_after_care.reason}. Every bill is paid before the patient leaves.</>}</p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pt-3">
                {!["void", "waived", "written_off"].includes(String(status)) && company(bill.entity).cashier_edits && (
                  <Button size="sm" className="h-7 gap-1 text-xs" disabled={!!editing} onClick={() => void editBill()} data-tour-id="billing-edit-bill"
                    title="Take an item off, change how many, or add one">
                    {editing === "opening" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Pencil className="h-3 w-3" />} Edit bill
                  </Button>
                )}
                {!["void", "paid", "waived", "written_off"].includes(String(status)) && standingPayments.length === 0 && registrationLine(items) && (
                  <TakeOffRegistration billId={bill.id} amount={lineAmount(registrationLine(items))}
                    onDone={(nb) => { if (nb) setBillId(String(nb.id)); invalidateAll(); }} />
                )}
                {isHmo && bill.encounter_id && ["pending", "disputed"].includes(String(status)) && standingPayments.length === 0 && (
                  <VisitPayerSwitch encounterId={bill.encounter_id} payerType="hmo"
                    onDone={(r) => { const nb = r.bills.find((b) => b.old_id === Number(bill.id))?.bill; if (nb) setBillId(String(nb.id)); invalidateAll(); }} />
                )}
                {bill.pays_privately && bill.encounter_id && bill.visit_open && ["pending", "disputed"].includes(String(status)) && standingPayments.length === 0 && (
                  <VisitPayerSwitch encounterId={bill.encounter_id} payerType="private" hasHmo
                    onDone={(r) => { const nb = r.bills.find((b) => b.old_id === Number(bill.id))?.bill; if (nb) setBillId(String(nb.id)); invalidateAll(); }} />
                )}
                {bill.encounter_id && bill.visit_open && !bill.inpatient && !["hmo", "staff"].includes(bill.visit_payer ?? "") && company(bill.entity).cashier_edits && (
                  <PayAfterCareButton encounterId={bill.encounter_id} on={!!bill.pay_after_care} onDone={invalidateAll} />
                )}
                <Button size="sm" variant="outline" className="h-7 gap-1 text-xs"
                  onClick={() => window.open(`#/hospital/billing/${bill.id}/invoice${wholeVisit}`, "_blank")}>
                  <Printer className="h-3 w-3" /> Invoice
                </Button>
                <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" title="Every test and drug, line by line, for a patient who asks"
                  onClick={() => window.open(`#/hospital/billing/${bill.id}/invoice?breakdown=1`, "_blank")}>
                  <FileText className="h-3 w-3" /> Bill breakdown
                </Button>
                <PrintReceipt billId={bill.id} payments={payments} size="xs" />
                {standingPayments.length > 0 && <StartRefundButton billId={bill.id} items={items} />}
                {isHmo && (
                  <Button size="sm" variant="outline" className="h-7 gap-1 text-xs"
                    onClick={() => window.open(`#/hospital/billing/${bill.id}/invoice?claims=1`, "_blank")}>
                    <FileText className="h-3 w-3" /> Claims form
                  </Button>
                )}
                {company(bill.entity).cashier_edits && status !== "void" && bill.patient_id && (
                  <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" data-tour-id="billing-add-service" onClick={() => setAdding(true)}
                    title="One more test, medicine or service for this patient, paid by the HMO or by the patient">
                    <Plus className="h-3 w-3" /> Add a service
                  </Button>
                )}
                {status === "partial" && !bill.released_at && (
                  <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={releaseMut.isPending} onClick={askRelease}>
                    <Unlock className="h-3 w-3" /> Release services
                  </Button>
                )}
                {status !== "void" && standingPayments.length === 0 && (
                  <Button size="sm" variant="outline" className="h-7 gap-1 text-xs text-red-600" disabled={voidBillMut.isPending} onClick={askVoidBill}>
                    <Ban className="h-3 w-3" /> Void bill
                  </Button>
                )}
                {canCancelStay && (
                  <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" data-tour-id="billing-discharge-owing" disabled={owingMut.isPending} onClick={askOwing}
                    title="Discharge the patient and free the bed; what they owe stays on their account">
                    <LogOut className="h-3 w-3" /> Discharge, balance owed
                  </Button>
                )}
                {canCancelStay && (
                  <Button size="sm" variant="outline" className="h-7 gap-1 text-xs text-red-600" data-tour-id="billing-cancel-stay" disabled={cancelStayMut.isPending} onClick={askCancelStay}
                    title="Charge nothing, discharge the patient and free the bed">
                    <Ban className="h-3 w-3" /> Void all and discharge
                  </Button>
                )}
              </div>
            </SheetHeader>

            <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col min-h-0">
              <TabsList className="mx-5 mt-3 bg-muted border border-border shrink-0 flex-wrap h-auto">
                <TabsTrigger value="detail">Detail</TabsTrigger>
                <TabsTrigger value="payments">Payments</TabsTrigger>
                <TabsTrigger value="claims">Claims</TabsTrigger>
                <TabsTrigger value="account">Patient account</TabsTrigger>
                <TabsTrigger value="corrections">Corrections</TabsTrigger>
              </TabsList>

              <div className="flex-1 overflow-y-auto px-5 py-4">
                {/* ── Detail ── */}
                <TabsContent value="detail" className="mt-0 space-y-4">
                  {bill.stay_voided && (
                    <div className="rounded-md border-2 border-red-500/40 bg-red-500/5 px-3 py-2 text-sm" data-tour-id="bill-stay-voided">
                      <p className="font-semibold">Bills voided and patient discharged</p>
                      <p className="text-xs text-muted-foreground">By {bill.stay_voided.by ?? "-"}, {new Date(bill.stay_voided.at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}. Reason: {bill.stay_voided.reason}</p>
                    </div>
                  )}
                  {bill.discharged_owing && (
                    <div className="rounded-md border-2 border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm" data-tour-id="bill-discharged-owing">
                      <p className="font-semibold">Discharged owing {naira(bill.discharged_owing.amount)}: take the payment when the patient comes back</p>
                      <p className="text-xs text-muted-foreground">Allowed by {bill.discharged_owing.by ?? "-"}, {new Date(bill.discharged_owing.at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}. Reason: {bill.discharged_owing.reason}</p>
                    </div>
                  )}
                  {replaced}
                  <StayOtherBills bill={bill} onDone={(id) => { setBillId(id); invalidateAll(); }} />
                  <InvoiceRecalls kind="BILL" id={bill.id} />
                  {isOpen && outstanding > 0 && items.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-primary/5 px-3 py-2 text-sm" data-tour-id="bill-check-first">
                      <span className="min-w-0 flex-1">Check the items below. Anything wrong or missing: <b>Edit bill</b>.</span>
                      {company(bill.entity).cashier_edits && <Button size="sm" variant="outline" className="h-8 gap-1" disabled={!!editing} onClick={() => void editBill()}><Pencil className="h-3.5 w-3.5" /> Edit bill</Button>}
                      <Button size="sm" className="h-8" onClick={openReceive}>Receive {naira(outstanding)}</Button>
                    </div>
                  )}
                  {company(bill.entity).patient_card && bill.patient_id && <HopeCardCheck compact patientId={bill.patient_id} onOpen={() => setTab("account")} />}
                  {cardPays && items.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border-2 border-emerald-500/50 bg-emerald-500/10 px-3 py-2 text-sm" data-tour-id="bill-card-pay">
                      <Wallet className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                      <span className="min-w-0 flex-1"><b>{naira(walletBalance)}</b> is on the patient's card.{" "}
                        {walletBalance >= outstanding ? `It pays this bill; ${naira(walletBalance - outstanding)} stays on the card.` : `It pays ${naira(walletBalance)}; the patient pays the other ${naira(outstanding - walletBalance)} now, or tops up the card.`}</span>
                      <Button size="sm" className="h-8 bg-emerald-700 text-white hover:bg-emerald-800" onClick={() => payFromCard()}>
                        {walletBalance >= outstanding ? `Pay ${naira(outstanding)} from the card` : `Card ${naira(walletBalance)} + the rest`}</Button>
                    </div>
                  )}
                  {stay && stay.more > 0 && (
                    <div className="space-y-2 rounded-md border-2 border-primary/40 bg-primary/5 px-3 py-2 text-sm" data-tour-id="bill-rest-of-stay">
                      <p className="font-semibold">This stay has {naira(stay.more)} more to pay</p>
                      <p className="text-xs text-muted-foreground">
                        {[stay.waiting > 0 && `${stay.waiting} item${stay.waiting === 1 ? "" : "s"} not billed yet (${naira(stay.not_billed)})`,
                          ...stay.bills.map((b: any) => `bill ${b.bill_number}${company(b.entity).is_main ? "" : ` (${company(b.entity).short_name})`}: ${naira(b.outstanding)}`)].filter(Boolean).join(" · ")}
                      </p>
                      {canGather && (
                        <Button size="sm" className="gap-1.5" disabled={gather.isPending} onClick={() => gather.mutate()}>
                          {gather.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Put the whole stay on one bill
                        </Button>
                      )}
                    </div>
                  )}
                  <section>
                    <SectionLabel icon={<User className="h-3.5 w-3.5" />} label="Patient" />
                    <DetailRow label="Name" value={bill.patient_name} />
                    <DetailRow label="MRN"  value={bill.patient_mrn && <Mrn v={bill.patient_mrn} />} mono />
                    <RoomLine room={bill.room} className="mt-2 rounded-md border border-teal-600/30 bg-teal-500/10 px-3 py-2 text-sm" />
                  </section>
                  <Separator />
                  <section>
                    <SectionLabel icon={<ReceiptText className="h-3.5 w-3.5" />} label="Charges" />
                    {/* each charge opens to its lines and to what the stay's other bills have of it, paid or not (client, 31 Dec 2026) */}
                    {([["Consultation", "consultation", bill.consultation_fee], ["Lab", "lab", bill.lab_charges], ["Pharmacy", "pharmacy", bill.pharmacy_charges],
                       ["Bed and room", "ward", bill.ward_charges], ["Procedure", "procedure", bill.procedure_charges], [miscLabel, "other", bill.miscellaneous]] as const).map(([label, key, amount]) => (
                      <ChargeRow key={key} label={label} chargeKey={key} amount={Number(amount) || 0} items={items} stayLines={(bill as any).stay_lines ?? []}
                        onEdit={isOpen && company(bill.entity).cashier_edits && !editing ? () => void editBill() : undefined}
                        onOpenBill={(id) => setBillId(String(id))} />
                    ))}
                    <DetailRow label="Subtotal"     value={naira(bill.subtotal ?? bill.total_amount)} accent="font-semibold" />
                    <DetailRow
                      label="Discount"
                      value={bill.discount ? naira(bill.discount) : undefined}
                      accent={
                        bill.discount_status === "pending" ? "text-amber-600"
                        : bill.discount_status === "approved" ? "text-green-600"
                        : undefined
                      }
                    />
                    {bill.discount_status === "pending" && (
                      <p className="py-1 text-xs text-amber-600">
                        Waiting for admin approval. Payment is blocked until this is decided.
                      </p>
                    )}
                    {bill.discount_status === "rejected" && (
                      <p className="py-1 text-xs text-muted-foreground">
                        A discount was rejected and cleared from this bill.
                      </p>
                    )}
                    <DetailRow label="HMO Covered"  value={bill.hmo_covered ? naira(bill.hmo_covered) : undefined} accent="text-green-500" />
                    <DetailRow label="Patient Balance" value={naira(bill.patient_balance ?? bill.patient_due)} accent="font-semibold" />
                    <DetailRow label="Amount Paid"  value={naira(bill.amount_paid)} accent="text-green-500" />
                    <DetailRow label="Outstanding"  value={status === "void" ? "None, this bill is void" : naira(bill.outstanding)} accent={(bill.outstanding ?? 0) > 0 ? "text-red-500 font-semibold" : "text-green-500"} />
                  </section>
                  {bill.encounter_id && (isHmo || ["hmo", "staff"].includes(bill.payer_type ?? "")) && (
                    <>
                      <Separator />
                      <HmoServicesCheck encounterId={bill.encounter_id} />
                    </>
                  )}

                  {/* A discount is asked for (not by the cashier - pharmacy meeting, Dec 2026); an admin decides. The amount is
                      not deducted until approved, so what the patient owes never
                      silently changes on one person's say-so. */}
                  {!["paid", "void", "waived", "written_off"].includes(String(bill.status)) && bill.discount_status !== "pending" && !cashierOnly && (
                    <>
                      <Separator />
                      <section>
                        <SectionLabel icon={<Percent className="h-3.5 w-3.5" />} label="Apply discount" />
                        <div className="space-y-2">
                          <div className="space-y-1">
                            <Label className="text-xs">Discount</Label>
                            <div className="flex flex-wrap gap-1">
                              {[5, 10, 15, 20, 25, 50].map((pct) => (
                                <Button key={pct} type="button" size="sm" variant="outline" className="h-7 px-2 text-xs"
                                  onClick={() => setDiscountAmount((Math.round(Number(bill.subtotal ?? 0) * pct) / 100).toFixed(2))}>
                                  {pct}%
                                </Button>
                              ))}
                            </div>
                            <Input
                              type="number" min="0" step="100"
                              placeholder="or type an amount (₦)"
                              value={discountAmount}
                              onChange={(e) => setDiscountAmount(e.target.value)}
                              className="h-8 text-xs"
                            />
                            {Number(discountAmount) > 0 && Number(discountAmount) <= Number(bill.subtotal ?? 0) && (
                              <p className="text-xs text-muted-foreground">
                                {Math.round((Number(discountAmount) / Number(bill.subtotal || 1)) * 1000) / 10}% off ·
                                patient will owe {naira(Math.max(Number(bill.subtotal ?? 0) - Number(bill.hmo_covered ?? 0) - Number(discountAmount) - Number(bill.amount_paid ?? 0), 0))}
                              </p>
                            )}
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Reason</Label>
                            <Input
                              placeholder="Why is this being discounted?"
                              value={discountReason}
                              onChange={(e) => setDiscountReason(e.target.value)}
                              className="h-8 text-xs"
                            />
                          </div>
                          <Button
                            size="sm" className="w-full gap-1.5"
                            disabled={
                              discountMut.isPending ||
                              !(Number(discountAmount) > 0) ||
                              Number(discountAmount) > Number(bill.subtotal ?? 0)
                            }
                            onClick={() => discountMut.mutate()}
                          >
                            {discountMut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            Send for approval
                          </Button>
                          {Number(discountAmount) > Number(bill.subtotal ?? 0) && (
                            <p className="text-xs text-red-600">
                              A discount cannot exceed the subtotal.
                            </p>
                          )}
                        </div>
                      </section>
                    </>
                  )}

                  <Separator />
                  <BillLinesEditor
                    billId={billId}
                    items={items}
                    editable={!["paid", "void"].includes(String(bill.status)) && Number(bill.amount_paid ?? 0) <= 0}
                    startNow={editing === "now"} onStarted={() => setEditing(null)} onAddOther={() => setAdding(true)} stay={!!stay}
                    onRevised={(id) => { setBillId(id); invalidateAll(); }}
                  />
                  <BillHeldBack
                    bill={bill} items={items} stay={!!stay}
                    editable={!["paid", "void"].includes(String(bill.status)) && Number(bill.amount_paid ?? 0) <= 0}
                    onOpen={(id, pay) => { setBillId(id); invalidateAll(); if (pay) setTab("payments"); }}
                  />
                  <Separator />
                  <section>
                    <SectionLabel icon={<User className="h-3.5 w-3.5" />} label="Billing Info" />
                    <DetailRow label="Billed by" value={bill.billed_by_name ?? bill.billed_by} />
                    <DetailRow label="Billed at" value={bill.billed_at ? fmtDate(bill.billed_at) : undefined} />
                    <DetailRow label="Notes"     value={bill.notes} />
                  </section>
                </TabsContent>

                {/* ── Payments ── */}
                <TabsContent value="payments" className="mt-0 space-y-3">
                  {payments.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No payments recorded yet.</p>
                  ) : (
                    <div className="rounded-md border overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs">Date</TableHead>
                            <TableHead className="text-xs">Amount</TableHead>
                            <TableHead className="text-xs">Method</TableHead>
                            <TableHead className="text-xs">Receipt No.</TableHead>
                            <TableHead className="text-xs">Reference</TableHead>
                            <TableHead className="text-xs">By</TableHead>
                            <TableHead className="w-[140px]" />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {payments.map((p: any) => {
                            const voided = (p.status ?? "posted") === "void";
                            return (
                            <TableRow key={p.id} className={voided ? "opacity-60" : undefined}>
                              <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{fmtDate(p.received_at)}</TableCell>
                              <TableCell className={cn("text-xs font-semibold", voided ? "line-through text-muted-foreground" : "text-green-500")}>
                                {naira(p.amount)}
                                {voided && <span className="block font-normal no-underline">Void: {p.void_reason}</span>}
                              </TableCell>
                              <TableCell className="text-xs">{PAYMENT_METHOD_LABELS[p.payment_method] ?? p.payment_method}</TableCell>
                              {/* The hospital's number, not the payer's — see
                                  the receipt_number column comment. */}
                              <TableCell className="font-mono text-xs">{p.receipt_number ?? "—"}
                                {!voided && p.paid_with && payments.some((x: any) => x.id !== p.id && x.paid_with === p.paid_with && (x.status ?? "posted") !== "void")
                                  && <span className="block font-sans text-muted-foreground">one receipt with the other part</span>}</TableCell>
                              <TableCell className="text-xs text-muted-foreground">{p.reference ?? "—"}</TableCell>
                              <TableCell className="text-xs text-muted-foreground">{p.received_by_name ?? p.received_by ?? "—"}</TableCell>
                              <TableCell className="w-[140px] whitespace-nowrap">
                                {!voided && (
                                  <Button
                                    size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs"
                                    onClick={() => window.open(`#/hospital/billing/${bill.id}/invoice?receipt=${p.id}`, "_blank")}
                                  >
                                    <Printer className="h-3 w-3" /> Receipt
                                  </Button>
                                )}
                                {!voided && !p.external_source && !["waiver", "hmo"].includes(p.payment_method) && (
                                  <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs text-red-600"
                                    disabled={voidPaymentMut.isPending} onClick={() => askVoidPayment(p)}>
                                    <Undo2 className="h-3 w-3" /> Void
                                  </Button>
                                )}
                              </TableCell>
                            </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}

                  {replaced}
                  {twice && (
                    <div className="space-y-2 rounded-md border-2 border-amber-500/60 bg-amber-500/10 px-3 py-2 text-sm" data-tour-id="billing-deposit-twice">
                      <p className="font-semibold">Was this {naira(twice.amount)} the deposit?</p>
                      <p className="text-xs">Receipt {twice.receipt_number} was received as {PAYMENT_METHOD_LABELS[twice.payment_method] ?? twice.payment_method}, and {naira(walletBalance)} is still on the patient's card. If the patient did not bring new money, take it from the card, or it counts twice.</p>
                      <Button size="sm" className="gap-1.5" disabled={fromCardMut.isPending} onClick={() => fromCardMut.mutate(twice.id)}>
                        {fromCardMut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} It was the deposit: take it from the card
                      </Button>
                    </div>
                  )}
                  <OwedBanner patientId={bill.patient_id} excludeBillId={bill.id} label="This patient also owes on other bills"
                    onOpenBill={(id) => { setPaymentForm({ ...emptyPayment }); setBillId(String(id)); }} />
                  <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                    <span>Paid <span className="font-semibold text-green-600">{naira(bill.amount_paid)}</span> of {naira(bill.patient_due ?? bill.patient_balance)}</span>
                    <span className={outstanding > 0 ? "font-semibold text-red-600" : "font-semibold text-green-600"}>
                      {status === "void" ? "Void: nothing to pay" : outstanding > 0 ? Number(bill.amount_paid) > 0 ? `Part paid: ${naira(outstanding)} balance` : `${naira(outstanding)} to pay` : "Paid in full"}
                    </span>
                  </div>
                  {company(bill.entity).patient_card && bill.patient_id && walletData && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm" data-tour-id="billing-patient-card">
                      <span className="flex items-center gap-1.5"><Wallet className="h-4 w-4 text-primary" />{stay ? "Deposit (patient card)" : "Patient card"} <b className="tabular-nums">{naira(walletBalance)}</b>
                        {walletBalance > 0 && outstanding > 0 && <span className="text-xs text-muted-foreground">{walletBalance >= outstanding ? `${naira(walletBalance - outstanding)} left after this bill` : `${naira(outstanding - walletBalance)} still to pay after it`}</span>}
                      </span>
                      <span className="flex flex-wrap gap-1.5">
                        {walletBalance > 0 && isOpen && outstanding > 0 && (walletBalance >= outstanding
                          ? <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => payFromCard()}>{stay ? "Use the deposit" : "Pay from the card"}</Button>
                          : <>
                              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => payFromCard()}>Card + the rest now</Button>
                              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => payFromCard(false)}>Card only, the rest later</Button>
                            </>)}
                        <Button size="sm" variant="ghost" className="h-7 text-xs" data-tour-id="billing-card-topup" onClick={() => setTab("account")}>{walletBalance > 0 ? "Top up the card" : "Load the card"}</Button>
                      </span>
                    </div>
                  )}
                  {isOpen && (data?.with_pharmacy ?? []).length > 0 && (
                    <div className="rounded-md border border-sky-300 bg-sky-50 p-2 text-xs text-sky-900 dark:border-sky-700 dark:bg-sky-950/30 dark:text-sky-200">
                      <p className="font-semibold">With the pharmacy, not on a bill yet: {(data.with_pharmacy as string[]).join(", ")}</p>
                      <p>The pharmacy checks the drugs first (stock, strength, quantity) and sends them here on their own bill. Send the patient to the pharmacy; you are told when the drugs are ready for payment.</p>
                    </div>
                  )}
                  {isOpen && (data?.pharmacy_unchecked ?? []).length > 0 && (
                    <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
                      <p className="font-semibold">The pharmacy has not checked these medicines yet: {(data.pharmacy_unchecked as string[]).join(", ")}</p>
                      <p>The pharmacist may still change one (out of stock, another strength or brand). If the price goes up after payment, the patient comes back to pay the difference. Tell the patient - or, if they prefer, let the pharmacy check first and take the payment after.</p>
                    </div>
                  )}
                  {isOpen && (!paymentFormOpen ? (
                    <Button size="sm" className="w-full gap-1.5" onClick={openReceive}>
                      <Plus className="h-3.5 w-3.5" /> Receive payment
                    </Button>
                  ) : (
                    <section className="space-y-2 border-t pt-3">
                      <div className="space-y-1">
                        <Label>What is the patient paying?</Label>
                        <div className="flex overflow-hidden rounded-lg border border-border" role="group" aria-label="What is the patient paying" data-tour-id="billing-how-paid">
                          {([["full", "Full payment"], ...(canPick ? [["items", "Tick the items"]] : []), ["part", "Part payment"]] as ["full" | "items" | "part", string][]).map(([k, label]) => (
                            <button key={k} type="button" aria-pressed={how === k} onClick={() => { setHow(k); setPaymentForm((f) => ({ ...f, amount: "" })); }}
                              className={cn("flex-1 px-2 py-2 text-sm font-medium transition-colors", how === k ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>{label}</button>
                          ))}
                        </div>
                      </div>
                      {how === "items" && (
                        <div className="rounded-md border text-sm" data-tour-id="billing-pick-items">
                          <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">Untick what the patient is not paying for today. It is not deleted: it waits on the visit, is not given until paid, and is ticked on this bill when the patient comes back.</p>
                          {items.map((i: any) => {
                            const on = !later.includes(i.id);
                            return (
                              <label key={i.id} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-muted">
                                <input type="checkbox" checked={on} onChange={() => setLater((l) => on ? [...l, i.id] : l.filter((x) => x !== i.id))} />
                                <span className={cn("min-w-0 flex-1 truncate", !on && "text-muted-foreground")}>{i.description}{Number(i.quantity) > 1 ? ` × ${Number(i.quantity)}` : ""}</span>
                                <span className={cn("tabular-nums", !on && "text-muted-foreground")}>{naira(lineDue(i))}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                      {how !== "part" ? (
                        <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2" data-tour-id="billing-to-collect">
                          <p className="text-xs text-muted-foreground">Collect now</p>
                          <p className="text-xl font-bold tabular-nums">{naira(entered)}</p>
                          <p className="text-xs text-muted-foreground">{how === "full" ? "Pays the bill in full" : later.length ? `${naira(outstanding - entered)} for ${later.length} item${later.length > 1 ? "s" : ""} stays to pay` : "Every item is ticked: pays the bill in full"}</p>
                        </div>
                      ) : (
                      <div className="space-y-1">
                        <Label>Amount received (₦)</Label>
                        <Input type="number" min="0" autoFocus value={paymentForm.amount}
                          onChange={e => setPaymentForm(f => ({ ...f, amount: e.target.value }))} placeholder="e.g. 5000" />
                        <p className={cn("text-xs", entered > outstanding ? "text-red-600" : "text-muted-foreground")}>
                          {entered <= 0 ? `Outstanding ${naira(outstanding)}`
                            : entered > outstanding ? `More than the ${naira(outstanding)} outstanding`
                            : entered < outstanding ? `Part payment: ${naira(outstanding - entered)} will remain on the patient's account`
                            : "Pays the bill in full"}
                        </p>
                        {entered > 0 && entered < outstanding && !bill.released_at && (
                          <label className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs">
                            <input type="checkbox" className="mt-0.5" checked={letGo} onChange={(e) => setLetGo(e.target.checked)} />
                            <span>Let the patient go ahead now (lab, scan, pharmacy, discharge). The {naira(outstanding - entered)} balance stays on
                              their account and shows when they come back.</span>
                          </label>
                        )}
                      </div>
                      )}
                      {ways ? <PaidWays ways={ways} onChange={setWays} total={entered} card={cardUsable} wrong={waysWrong} /> : <div className="space-y-1">
                        <Label>Payment Method</Label>
                        <Select value={paymentForm.payment_method} onValueChange={v => setPaymentForm(f => ({ ...f, payment_method: v }))}>
                          <SelectTrigger aria-label="Payment method"><SelectValue placeholder="Choose: cash, POS, transfer, cheque…" /></SelectTrigger>
                          <SelectContent>
                            {PAYMENT_METHODS.map(m => <SelectItem key={m} value={m}>{PAYMENT_METHOD_LABELS[m] ?? m}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        {paymentForm.payment_method === "wallet" && (
                          <p className={cn("text-xs", entered > walletBalance ? "text-red-600" : "text-muted-foreground")}>
                            Card balance {naira(walletBalance)}
                            {entered > walletBalance ? " — not enough on the card" : ". It will be drawn down by this payment."}
                          </p>
                        )}
                        <Button type="button" size="sm" variant="outline" className="h-8 w-full gap-1.5 text-xs" data-tour-id="billing-two-ways" onClick={() => setWays([NO_WAY, NO_WAY])}>
                          <Plus className="h-3.5 w-3.5" /> Paid in more than one way (part cash, part POS or transfer)
                        </Button>
                      </div>}
                      {askNew && (
                        <div className="space-y-2 rounded-md border-2 border-amber-500/60 bg-amber-500/10 px-3 py-2 text-sm">
                          <p><b>{naira(walletBalance)}</b> is already on the patient's card. Use it first.</p>
                          <Button size="sm" onClick={() => payFromCard()}>{walletBalance >= outstanding ? (stay ? "Use the deposit" : "Pay from the card") : "Card + the rest now"}</Button>
                          <label className="flex items-start gap-2 text-xs">
                            <input type="checkbox" className="mt-0.5" checked={newMoney} onChange={(e) => setNewMoney(e.target.checked)} />
                            <span>No, the patient is giving {naira(entered)} now, on top of what is on the card.</span>
                          </label>
                        </div>
                      )}
                      {!ways && paymentForm.payment_method === "cheque" ? (
                        <div className="grid grid-cols-2 gap-2" data-tour-id="billing-cheque">
                          <div className="space-y-1">
                            <Label>Cheque number</Label>
                            <Input value={paymentForm.reference} onChange={e => setPaymentForm(f => ({ ...f, reference: e.target.value }))} placeholder="Needed, e.g. 001234" />
                          </div>
                          <div className="space-y-1">
                            <Label>Bank on the cheque</Label>
                            <Input value={chequeBank} onChange={e => setChequeBank(e.target.value)} placeholder="e.g. GTBank" />
                          </div>
                          <p className="col-span-2 text-xs text-muted-foreground">Counted under Cheque at the end of the day. If the cheque bounces, void this receipt.</p>
                        </div>
                      ) : !ways && <div className="space-y-1">
                        <Label>{paymentForm.payment_method === "pos" ? "POS slip / terminal reference" : "Reference"}</Label>
                        <Input value={paymentForm.reference} onChange={e => setPaymentForm(f => ({ ...f, reference: e.target.value }))}
                          placeholder="Optional - the receipt number is issued automatically" />
                      </div>}
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="flex-1" onClick={() => { setPaymentFormOpen(false); setPaymentForm({ ...emptyPayment }); }}>Cancel</Button>
                        <Button size="sm" className="flex-1 gap-1.5"
                          disabled={gather.isPending || (askNew && !newMoney) || !(entered > 0) || entered > outstanding + 0.001 || paymentMut.isPending || (ways ? !!waysWrong : (paymentForm.payment_method === "wallet" && entered > walletBalance + 0.001) || (paymentForm.payment_method === "cheque" && !paymentForm.reference.trim()))}
                          onClick={() => ways || paymentForm.payment_method ? paymentMut.mutate() : toast({ title: "Choose how it was paid", description: "Cash, POS, transfer, cheque or the patient card. The end of day counts it under that." })}>
                          {paymentMut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Confirm {entered > 0 ? naira(entered) : ""} received
                        </Button>
                      </div>
                    </section>
                  ))}
                </TabsContent>

                <TabsContent value="account" className="mt-0 space-y-4">
                  {tab === "account" && bill.patient_id && (
                    <>
                      <PatientWalletCard
                        patientId={bill.patient_id}
                        onChanged={() => void qc.invalidateQueries({ queryKey: ["patient-wallet", bill.patient_id] })}
                      />
                      <PatientAccount patientId={bill.patient_id} currentBillId={bill.id} />
                    </>
                  )}
                </TabsContent>

                <TabsContent value="corrections" className="mt-0 space-y-3">
                  <InvoiceRecalls kind="BILL" id={bill.id} />
                  <CorrectionPen billId={bill.id} isAdmin={isAdmin} />
                </TabsContent>

                {/* ── Claims ── */}
                <TabsContent value="claims" className="mt-0 space-y-3">
                  {claims.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No HMO claims submitted yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {claims.map((c: any) => {
                        const terminal = ["paid", "rejected"].includes(c.status);
                        return (
                          <Fragment key={c.id}>
                            <div className="rounded-md border p-2.5 space-y-1.5">
                              <div className="flex items-start justify-between gap-2">
                                <p className="text-sm font-medium">{c.insurer_name ?? c.hmo_provider}</p>
                                <ClaimBadge status={c.status} />
                              </div>
                              <p className="text-xs text-muted-foreground">Claim: {naira(c.claim_amount)}{c.approved_amount != null && <> · Approved: {naira(c.approved_amount)}</>}</p>
                              {c.notes && <p className="text-xs text-muted-foreground">{c.notes}</p>}
                              <div className="flex items-center justify-between">
                                <p className="text-xs text-muted-foreground">{fmtDate(c.submitted_at)}</p>
                                {!terminal && (
                                  <Button size="sm" variant="ghost" className="h-6 px-2 text-xs"
                                    onClick={() => { setEditingClaimId(c.id); setClaimUpdateForm({ ...emptyClaimUpdate }); }}>
                                    Update Status
                                  </Button>
                                )}
                              </div>
                            </div>
                            {editingClaimId === c.id && (
                              <div className="rounded-md border border-primary/30 bg-muted/30 p-2 space-y-2">
                                <Select value={claimUpdateForm.status} onValueChange={v => setClaimUpdateForm(f => ({ ...f, status: v }))}>
                                  <SelectTrigger><SelectValue /></SelectTrigger>
                                  <SelectContent>
                                    {CLAIM_STATUSES.map(s => (
                                      <SelectItem key={s} value={s} className="capitalize">{s.replace(/_/g, " ")}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                <div className="grid grid-cols-2 gap-2">
                                  <Input placeholder="Authorisation code" value={claimUpdateForm.authorisation_code}
                                    onChange={e => setClaimUpdateForm(f => ({ ...f, authorisation_code: e.target.value }))} />
                                  <Input type="number" placeholder="Approved amount" value={claimUpdateForm.approved_amount}
                                    onChange={e => setClaimUpdateForm(f => ({ ...f, approved_amount: e.target.value }))} />
                                </div>
                                <Textarea rows={2} placeholder="Notes (optional)" value={claimUpdateForm.notes}
                                  onChange={e => setClaimUpdateForm(f => ({ ...f, notes: e.target.value }))} />
                                <div className="flex gap-2">
                                  <Button size="sm" variant="outline" className="flex-1" onClick={() => setEditingClaimId(null)}>Cancel</Button>
                                  <Button size="sm" className="flex-1" disabled={claimUpdateMut.isPending}
                                    onClick={() => claimUpdateMut.mutate({ claimId: c.id, ...claimUpdateForm })}>
                                    {claimUpdateMut.isPending && <Loader2 className="h-3 w-3 animate-spin mr-1" />}Save
                                  </Button>
                                </div>
                              </div>
                            )}
                          </Fragment>
                        );
                      })}
                    </div>
                  )}

                  {isOpen && (!claimFormOpen ? (
                    <Button size="sm" variant="outline" className="w-full gap-1.5" onClick={() => setClaimFormOpen(true)}>
                      <Plus className="h-3.5 w-3.5" /> Submit HMO Claim
                    </Button>
                  ) : (
                    <section className="space-y-2 border-t pt-3">
                      <div className="space-y-1">
                        <Label>Insurer Name *</Label>
                        <Input value={claimForm.insurer_name} onChange={e => setClaimForm(f => ({ ...f, insurer_name: e.target.value }))}
                          placeholder="e.g. NHIS, Hygeia, Reliance HMO" />
                      </div>
                      <div className="space-y-1">
                        <Label>Claim Amount (₦) *</Label>
                        <Input type="number" min="0" value={claimForm.claim_amount} onChange={e => setClaimForm(f => ({ ...f, claim_amount: e.target.value }))}
                          placeholder="Amount to claim" />
                      </div>
                      <div className="space-y-1">
                        <Label>Notes</Label>
                        <Input value={claimForm.notes} onChange={e => setClaimForm(f => ({ ...f, notes: e.target.value }))}
                          placeholder="Any additional notes" />
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="flex-1" onClick={() => { setClaimFormOpen(false); setClaimForm({ ...emptyClaim }); }}>Cancel</Button>
                        <Button size="sm" className="flex-1 gap-1.5"
                          disabled={!claimForm.insurer_name.trim() || !claimForm.claim_amount || claimMut.isPending}
                          onClick={() => claimMut.mutate()}>
                          {claimMut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Submit Claim
                        </Button>
                      </div>
                    </section>
                  ))}
                </TabsContent>
              </div>
            </Tabs>

            <Separator className="shrink-0" />
            <div className="px-5 py-3 flex flex-wrap gap-2 shrink-0">
              {isOpen && (
                <Button size="sm" variant="outline" className="gap-1.5" data-tour-id="billing-record-payment" onClick={() => { setTab("payments"); setPaymentFormOpen(true); }}>
                  <CreditCard className="h-3.5 w-3.5" /> Record Payment
                </Button>
              )}
              {isOpen && isAdmin && (
                <Button size="sm" variant="outline" className="gap-1.5 text-purple-500 border-purple-500/30 hover:bg-purple-500/10"
                  disabled={waiveMut.isPending}
                  onClick={async () => { if (await askConfirm("Waive the remaining outstanding balance on this bill? This is logged and cannot be undone.")) waiveMut.mutate(); }}>
                  <ShieldOff className="h-3.5 w-3.5" /> Waive
                </Button>
              )}
              {isOpen && isAdmin && (
                <Button size="sm" variant="outline" className="gap-1.5 text-red-500 border-red-500/30 hover:bg-red-500/10"
                  disabled={writeOffMut.isPending}
                  onClick={async () => { if (await askConfirm("Write off this bill as uncollectable? This is logged and cannot be undone.")) writeOffMut.mutate(); }}>
                  <Ban className="h-3.5 w-3.5" /> Write Off
                </Button>
              )}
              {isOpen && (
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => { setTab("claims"); setClaimFormOpen(true); }}>
                  <Building className="h-3.5 w-3.5" /> Submit HMO Claim
                </Button>
              )}
              <Button size="sm" variant="outline" className="gap-1.5"
                onClick={() => window.open(`${window.location.origin}${window.location.pathname}#/hospital/billing/${bill.id}/invoice${wholeVisit}`, "_blank")}>
                <Printer className="h-3.5 w-3.5" /> Print Invoice
              </Button>
              <Button size="sm" variant="outline" className="gap-1.5" title="Every test and drug, line by line, for a patient who asks"
                onClick={() => window.open(`${window.location.origin}${window.location.pathname}#/hospital/billing/${bill.id}/invoice?breakdown=1`, "_blank")}>
                <FileText className="h-3.5 w-3.5" /> Print Bill Breakdown
              </Button>
              <PrintReceipt billId={bill.id} payments={payments} />
              <Button size="sm" variant="ghost" className="gap-1.5 ml-auto"
                disabled={!bill.patient_mrn}
                onClick={() => { if (bill.patient_mrn) { navigate(`/hospital/patients/${bill.patient_mrn}`); onClose(); } }}>
                <ExternalLink className="h-3.5 w-3.5" /> Open Patient Record
              </Button>
            </div>
          </>
        )}
      <ReceiptSignatureDialog paymentId={signFor?.id ?? null} receiptNumber={signFor?.number}
        onClose={() => { const id = signFor?.id; setSignFor(null); if (id) window.open(`#/hospital/billing/${billId}/invoice?receipt=${id}`, "_blank"); invalidateAll(); }} />
      </SheetContent>
      {adding && (
        <ServiceWalkIn open initialClient={{ id: bill.patient_id, patient_name: bill.patient_name, patient_mrn: bill.patient_mrn }}
          onClose={(bills) => {       // what was added is on a bill of its own: the panel goes to it, ready to take payment
            setAdding(false);
            invalidateAll();
            if (bills?.length && bills[0].id) { setBillId(String(bills[0].id)); setTab("detail"); }
          }} />
      )}
    </Sheet>
  );
}

function LoadingSkeleton() {
  return (
    <div className="p-5 space-y-4">
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10 rounded-full" />
        <div className="space-y-2 flex-1"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-28" /></div>
      </div>
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}


/** The patient's account across visits: bills (debit) and receipts (credit) with a running balance, per company. */
export function PatientAccount({ patientId, currentBillId }: { patientId: number; currentBillId?: number }) {
  const { company } = useIdentity();
  const { data, isLoading } = useQuery({
    queryKey: ["patient-account", patientId],
    queryFn: () => api.hospital.billing.patientAccount(patientId),
  });
  if (isLoading) return <Skeleton className="h-24 w-full" />;
  const lines: any[] = data?.lines ?? [];
  const balances: Record<string, number> = data?.balances ?? {};
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        {Object.entries(balances).map(([co, bal]) => (
          <div key={co} className="rounded-md border px-3 py-2">
            <p className="text-xs text-muted-foreground flex items-center gap-1"><Wallet className="h-3 w-3" />{company(co).short_name} balance</p>
            <p className={cn("text-sm font-semibold", bal > 0 ? "text-red-600" : "text-green-600")}>{naira(bal)}</p>
          </div>
        ))}
      </div>
      {lines.length === 0 ? <p className="text-xs text-muted-foreground">Nothing on this patient's account yet.</p> : (
        <div className="rounded-md border overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Date</TableHead>
                <TableHead className="text-xs">Ref</TableHead>
                <TableHead className="text-xs">Company</TableHead>
                <TableHead className="text-xs text-right">Debit</TableHead>
                <TableHead className="text-xs text-right">Credit</TableHead>
                <TableHead className="text-xs text-right">Balance</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l: any) => (
                <TableRow key={l.kind + l.id} className={cn(l.void && "opacity-50 line-through", l.bill_id === currentBillId && "bg-primary/5")}>
                  <TableCell className="text-xs whitespace-nowrap">{fmtDate(l.at)}</TableCell>
                  <TableCell className="text-xs font-mono">{l.ref}{l.kind === "receipt" && l.method ? ` · ${String(l.method).toUpperCase()}` : ""}
                    {l.kind === "receipt" && l.bill_id && !l.void && (
                      <button type="button" className="ml-1.5 inline-flex items-center gap-0.5 font-sans text-primary underline" title="Print this receipt again"
                        onClick={() => window.open(receiptUrl(l.bill_id, l.id), "_blank")}><Printer className="h-3 w-3" /> Print</button>
                    )}</TableCell>
                  <TableCell className="text-xs">{company(l.company).short_name}</TableCell>
                  <TableCell className="text-xs text-right">{l.debit ? naira(l.debit) : ""}</TableCell>
                  <TableCell className="text-xs text-right">{l.credit ? naira(l.credit) : ""}</TableCell>
                  <TableCell className="text-xs text-right font-medium">{naira(l.balance)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

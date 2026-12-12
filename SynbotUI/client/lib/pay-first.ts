/**
 * Pay first: lab, radiology and pharmacy refuse to serve a private outpatient whose bill is unpaid (HTTP 402).
 * Show the reason; a supervisor (admin / finance / management) may release the order with a reason instead.
 */
import { api, ApiError } from "@/lib/api-client";
import { askConfirm, askNotice, askText } from "@/lib/ask";

const SUPERVISORS = ["admin", "finance", "management"];

/**
 * Pay before the doctor (training, 2 Dec 2026): calling a private outpatient in, or starting their consultation,
 * is refused (HTTP 402) until the front-desk bill - registration and consultation - is paid. Shows a pop-up that
 * cannot be missed. Returns true when the error was that hold, false for any other error.
 */
export async function showVisitHold(e: unknown): Promise<boolean> {
  if (!(e instanceof ApiError) || e.status !== 402) return false;
  await askNotice(`Payment needed before the doctor\n${e.message || "The patient pays the consultation at the cashier first."}\n\nSend the patient to the cashier. Emergencies, HMO and staff (RHS) patients are not held.`);
  return true;
}

/** The same pop-up for a service with no order to release (a vaccine, an antenatal visit): what is owed, then the
 *  cashier. Returns true when the error was a payment hold. */
export async function showPaymentNeeded(e: unknown): Promise<boolean> {
  if (!(e instanceof ApiError) || e.status !== 402) return false;
  await askNotice(`Payment needed first\n${e.message || "The patient pays at the cashier first."}`);
  return true;
}

export type PaySource = "lab_order" | "radiology_order" | "prescription" | "theatre_case";
type Toast = (t: { title: string; description?: string; variant?: "destructive" }) => void;

/** Returns true when the error was a pay-first block (handled here), false for any other error. */
export async function handlePayFirst(
  e: unknown, source: PaySource, sourceId: number | string, roles: string[], toast: Toast, retry?: () => void,
): Promise<boolean> {
  if (!(e instanceof ApiError) || e.status !== 402) return false;
  await payFirstPopup(e.message || "The patient pays at the cashier first.", source, sourceId, roles, toast, retry);
  return true;
}

/** The payment pop-up itself - also shown before a step is opened, when the order already says it is not paid. */
export async function payFirstPopup(
  why: string, source: PaySource, sourceId: number | string, roles: string[], toast: Toast, retry?: () => void,
): Promise<boolean> {
  if (/^Not billed yet/i.test(why)
      && (await askConfirm("Payment needed first\nThis has not been billed yet, so the patient has nothing to pay at the cashier.\nBill it now and send the patient to the cashier?"))) {
    try {
      const r = await api.hospital.billing.billOrder(source, sourceId);
      const owed = Number(r?.bill?.patient_balance ?? 0);
      await askNotice(`Bill ${r?.bill?.bill_number ?? ""} raised\n${owed > 0
        ? `₦${owed.toLocaleString("en-NG")} to pay. Send the patient to the cashier; this opens once it is paid.` : "Nothing to pay at the cashier: it goes to their cover."}`);
      retry?.();
    } catch (err: any) {
      toast({ title: "Could not bill it", description: err?.message, variant: "destructive" });
    }
    return true;
  }
  if (!roles.some((r) => SUPERVISORS.includes(r))) {
    // a pop-up, not a toast: in training a toast in the corner went unnoticed and the service was given anyway
    await askNotice(`Payment needed first\n${why}\n\nSend the patient to the cashier. A supervisor (admin, finance or management) can release it if needed.`);
    return true;
  }
  if (!(await askConfirm(`Payment needed first\n${why}\nRelease this order without payment? It is recorded with your name and reason.`))) return true;
  const reason = await askText("Why is this order being served before payment? (emergency, credit agreed...)");
  if (!reason || reason.trim().length < 3) return true;
  try {
    await api.hospital.billing.releaseOrder(source, sourceId, reason.trim());
    toast({ title: "Released", description: "The order may be served now." });
    retry?.();
  } catch (err: any) {
    toast({ title: "Could not release", description: err?.message, variant: "destructive" });
  }
  return true;
}

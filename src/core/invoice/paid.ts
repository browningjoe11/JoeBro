/**
 * When is a job paid (I5)? Mirrors public.job_paid_in_full: at least one open invoice, every open
 * invoice has a zero balance, and a job billed by parts (I4) has an open invoice for every part.
 * Recording the payment that makes this true closes the ticket (Invoicing -> Paid) and sends the
 * customer a Google review request.
 */
import { toCents } from "../estimate/math";
import { balanceOf, type Invoice } from "./types";

export interface JobPaidState {
  paid: boolean;
  /** Money still owed on open invoices. */
  owing: number;
  /** Parts of the schedule not billed yet (0 for a whole-job invoice). */
  partsUnbilled: number;
  /** Plain words on why it isn't paid yet; null when paid. */
  why: string | null;
}

export function jobPaidState(invoices: readonly Invoice[]): JobPaidState {
  const open = invoices.filter((i) => i.status === "open");
  const owing = open.reduce((c, i) => c + Math.max(0, toCents(balanceOf(i))), 0) / 100;
  const parts = open.filter((i) => i.part);
  const count = parts.reduce((m, i) => Math.max(m, i.part!.count), 0);
  const partsUnbilled = parts.length ? Math.max(0, count - new Set(parts.map((i) => i.part!.index)).size) : 0;
  const why = !open.length
    ? "Nothing has been billed yet."
    : owing > 0
      ? "There's still money owing."
      : partsUnbilled > 0
        ? `${partsUnbilled} ${partsUnbilled === 1 ? "part" : "parts"} of the payment schedule ${partsUnbilled === 1 ? "isn't" : "aren't"} billed yet.`
        : null;
  return { paid: why === null, owing, partsUnbilled, why };
}

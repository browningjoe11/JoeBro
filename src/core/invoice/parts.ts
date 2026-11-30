/**
 * Partial invoices from a payment schedule (I4).
 *
 * The schedule is agreed on the estimate (`EstimateInput.schedule`). Each part is billed as its
 * own invoice once the ticket reaches the part's milestone. Parts already billed keep their
 * amounts; the last part ("the rest") is the job total, including approved onsite work, minus
 * every other part, so the invoices add up exactly to the job total.
 */
import { calculateEstimate, toCents, type EstimateInput } from "../estimate/math";
import { checkSchedule, milestoneReached, partTerms, planSchedule, type PlannedPart } from "../estimate/schedule";
import type { Stage } from "../tickets/stages";
import type { UpsellsBackend } from "../upsells/types";
import { addDaysIso, balanceOf, buildInvoiceLines, invoiceMath, isoDate, type Invoice, type InvoicePart, type InvoicesBackend } from "./types";

export type PartState = "billed" | "due" | "waiting" | "later";

export interface PartStatus extends PlannedPart {
  invoice: Invoice | null;
  /** billed: has an open invoice. due: its milestone is reached. waiting: the rest, reached but
   *  an earlier part isn't billed yet. later: milestone not reached. */
  state: PartState;
}

export interface ScheduleStatus {
  parts: PartStatus[];
  estimateTotal: number;
  /** Estimate plus approved onsite work. */
  jobTotal: number;
  /** Sum of the open part invoices. */
  billed: number;
  /** Sum of payments on them. */
  paid: number;
  /** Job total minus what's been paid. */
  leftToPay: number;
  /** Why the schedule can't be used, if it can't. */
  problem: string | null;
}

/** The open invoice that bills a part. */
const invoiceFor = (invoices: readonly Invoice[], key: string) => invoices.find((i) => i.status === "open" && i.part?.key === key) ?? null;

/**
 * Where each part of a ticket's schedule stands. `estimate` is the billed estimate's lines
 * (with its schedule); `onsite` is the approved onsite work as invoice lines. Null when the
 * estimate has no schedule.
 */
export function scheduleStatus(input: { estimate: EstimateInput; onsite?: EstimateInput; invoices: readonly Invoice[]; stage: Stage }): ScheduleStatus | null {
  const parts = input.estimate.schedule ?? [];
  if (parts.length < 2) return null;
  const estimateTotal = calculateEstimate(input.estimate).total;
  const onsiteTotal = input.onsite ? calculateEstimate(input.onsite).total : 0;
  const jobTotal = (toCents(estimateTotal) + toCents(onsiteTotal)) / 100;
  const fixed = new Map<string, number>();
  for (const p of parts) {
    const inv = invoiceFor(input.invoices, p.id);
    if (inv) fixed.set(p.id, inv.total);
  }
  const planned = planSchedule(parts, estimateTotal, jobTotal, fixed);
  const statuses: PartStatus[] = planned.map((pp) => {
    const invoice = invoiceFor(input.invoices, pp.part.id);
    let state: PartState = invoice ? "billed" : milestoneReached(pp.part.milestone, input.stage) ? "due" : "later";
    if (state === "due" && pp.isRest && planned.some((o) => !o.isRest && !fixed.has(o.part.id))) state = "waiting";
    return { ...pp, invoice, state };
  });
  const billedInvoices = statuses.flatMap((s) => (s.invoice ? [s.invoice] : []));
  const billed = billedInvoices.reduce((c, i) => c + toCents(i.total), 0) / 100;
  const paid = billedInvoices.reduce((c, i) => c + toCents(i.paid), 0) / 100;
  return {
    parts: statuses,
    estimateTotal,
    jobTotal,
    billed,
    paid,
    leftToPay: (toCents(jobTotal) - toCents(paid)) / 100,
    problem: checkSchedule(parts, estimateTotal),
  };
}

/** The part to bill next: the first one due. */
export const nextDuePart = (status: ScheduleStatus | null) => status?.parts.find((p) => p.state === "due") ?? null;

/** Open balance across a ticket's part invoices. */
export const partsBalance = (invoices: readonly Invoice[]) => invoices.filter((i) => i.status === "open" && i.part).reduce((c, i) => c + toCents(balanceOf(i)), 0) / 100;

export function invoicePartOf(p: PlannedPart, count: number, jobTotal: number): InvoicePart {
  return { key: p.part.id, index: p.index + 1, count, label: p.part.label.trim(), milestone: p.part.milestone, terms: partTerms(p.part, p.isRest), jobTotal };
}

/**
 * Bills one part of a ticket's payment schedule as its own invoice: the estimate as agreed plus
 * any onsite work approved so far, with the part's amount as the total.
 */
export async function createPartInvoice(
  ticketId: string,
  partKey: string,
  deps: { invoices: InvoicesBackend; upsells: UpsellsBackend; stage: Stage; dueDays: number; actorId: string | null; today?: string },
): Promise<Invoice> {
  const basis = await deps.invoices.basis(ticketId);
  if (!basis) throw new Error("This ticket has no estimate to bill from. Add one in Sales first.");
  const [{ upsells }, existing] = await Promise.all([deps.upsells.list(ticketId), deps.invoices.list({ ticketId })]);
  const approved = upsells.filter((u) => u.status === "approved");
  const lines = buildInvoiceLines(basis.lines, approved);
  const math = invoiceMath(lines);
  if (math.issueCount > 0) throw new Error("Some numbers in the estimate are blank or not valid. Fix the estimate before invoicing.");
  const status = scheduleStatus({ estimate: lines.estimate, onsite: lines.onsite, invoices: existing, stage: deps.stage });
  if (!status) throw new Error("This estimate has no payment schedule.");
  if (status.problem) throw new Error(`The payment schedule on the estimate needs fixing: ${status.problem}`);
  if (existing.some((i) => i.status === "open" && !i.part)) throw new Error("This job already has an invoice for the whole amount. Void it before billing by parts.");
  const target = status.parts.find((p) => p.part.id === partKey);
  if (!target) throw new Error("That part isn't on the schedule any more.");
  if (target.state === "billed") throw new Error(`“${target.part.label}” already has invoice ${target.invoice?.number}.`);
  if (target.state === "later") throw new Error(`“${target.part.label}” isn't due yet.`);
  if (target.state === "waiting") throw new Error("Bill the earlier parts first; the last part is whatever is left after them.");
  if (target.amount <= 0) throw new Error(`“${target.part.label}” comes to ${target.amount < 0 ? "less than" : ""} $0.00, so there's nothing to bill.`);
  const issuedOn = deps.today ?? isoDate();
  const title = basis.title.trim() || "Invoice";
  return deps.invoices.create(
    {
      ticketId,
      estimateId: basis.estimateId,
      estimateVersion: basis.version,
      title: `${title} (${target.part.label.trim()})`.slice(0, 200),
      lines,
      upsellIds: approved.map((u) => u.id),
      notes: basis.notes,
      issuedOn,
      dueOn: addDaysIso(issuedOn, deps.dueDays),
      total: target.amount,
      part: invoicePartOf(target, status.parts.length, math.total),
    },
    deps.actorId,
  );
}


/** Loads where a ticket's payment schedule stands, or null when its estimate has none. */
export async function loadScheduleStatus(
  ticketId: string,
  stage: Stage,
  deps: { invoices: InvoicesBackend; upsells: UpsellsBackend },
  known?: readonly Invoice[],
): Promise<ScheduleStatus | null> {
  const basis = await deps.invoices.basis(ticketId);
  if (!basis || (basis.lines.schedule ?? []).length < 2) return null;
  const [{ upsells }, invoices] = await Promise.all([deps.upsells.list(ticketId), known ? Promise.resolve(known.filter((i) => i.ticketId === ticketId)) : deps.invoices.list({ ticketId })]);
  const lines = buildInvoiceLines(basis.lines, upsells.filter((u) => u.status === "approved"));
  return scheduleStatus({ estimate: lines.estimate, onsite: lines.onsite, invoices, stage });
}

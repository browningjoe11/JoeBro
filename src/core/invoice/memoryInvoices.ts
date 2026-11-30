import { toCents } from "../estimate/math";
import type { Stage } from "../tickets/stages";
import { milestoneReached } from "../estimate/schedule";
import { jobPaidState } from "./paid";
import { checkDueDate, checkPayment, checkVoidReason, balanceOf, paidTotal, type Invoice, type InvoiceBasis, type InvoicesBackend, type Payment } from "./types";

export interface MemoryInvoicesOptions {
  /** Which estimate to bill, as invoice_basis does. */
  basis?: (ticketId: string) => Promise<InvoiceBasis | null>;
  /** The ticket's stage: only Invoicing tickets can be invoiced, as the database checks. */
  stageOf?: (ticketId: string) => Promise<Stage | null>;
  /** Moves the ticket, as invoice_payments_settle_job does: the last payment closes the job, removing one reopens it. */
  moveTicket?: (ticketId: string, to: Stage) => Promise<void>;
  /** Stands in for the timeline trigger. */
  onLogged?: (ticketId: string, data: Record<string, unknown>, actorId: string | null) => void;
}

/** Invoices kept in memory for preview mode and tests. Follows the same rules as the database. */
export function memoryInvoices(opts: MemoryInvoicesOptions = {}) {
  const invoices: Omit<Invoice, "paid">[] = [];
  const payments: Payment[] = [];
  let nextNumber = 1001;
  let n = 0;
  const nextId = (p: string) => `${p}-${++n}`;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const withPaid = (i: Omit<Invoice, "paid">): Invoice => structuredClone({ ...i, paid: paidTotal(payments.filter((p) => p.invoiceId === i.id)) });
  const find = (id: string) => {
    const i = invoices.find((x) => x.id === id);
    if (!i) throw new Error("That invoice is gone.");
    return i;
  };
  const log = (ticketId: string, data: Record<string, unknown>, actorId: string | null) => opts.onLogged?.(ticketId, data, actorId);
  /** Same as the database trigger: Invoicing -> Paid once the job is paid in full, back when it no longer is. */
  async function settle(ticketId: string, added: boolean) {
    if (!opts.stageOf || !opts.moveTicket) return;
    const stage = await opts.stageOf(ticketId);
    const paid = jobPaidState(invoices.filter((i) => i.ticketId === ticketId).map(withPaid)).paid;
    if (added && stage === "invoicing" && paid) await opts.moveTicket(ticketId, "paid");
    if (!added && stage === "paid" && !paid) await opts.moveTicket(ticketId, "invoicing");
  }

  const backend: InvoicesBackend = {
    async list(o = {}) {
      await tick();
      return invoices
        .filter((i) => !o.ticketId || i.ticketId === o.ticketId)
        .slice()
        .sort((a, b) => b.number - a.number)
        .map(withPaid);
    },
    async get(number) {
      await tick();
      const i = invoices.find((x) => x.number === number);
      return i ? withPaid(i) : null;
    },
    async basis(ticketId) {
      await tick();
      return opts.basis ? opts.basis(ticketId) : null;
    },
    async create(input, actorId) {
      await tick();
      const part = input.part ?? null;
      if (opts.stageOf) {
        const stage = await opts.stageOf(input.ticketId);
        if (!part && stage !== "invoicing") throw new Error("Only a ticket in Invoicing can be invoiced.");
        if (part && (!stage || !milestoneReached(part.milestone, stage))) throw new Error(`This part can't be billed yet: the job hasn't reached its milestone.`);
      }
      const openOnTicket = invoices.filter((i) => i.ticketId === input.ticketId && i.status === "open");
      if (part && openOnTicket.some((i) => i.part?.key === part.key)) throw new Error("That part already has an open invoice.");
      if (part && openOnTicket.some((i) => !i.part)) throw new Error("This job already has an invoice for the whole amount.");
      if (!part && openOnTicket.some((i) => i.part)) throw new Error("This job is billed by parts of its payment schedule.");
      if (!input.title.trim()) throw new Error("The invoice needs a title.");
      const due = checkDueDate(input.dueOn, input.issuedOn);
      if (due) throw new Error(due);
      if (!(input.total >= 0)) throw new Error("The total can't be below zero.");
      const inv: Omit<Invoice, "paid"> = {
        ...structuredClone(input),
        part,
        id: nextId("inv"),
        number: nextNumber++,
        status: "open",
        voidReason: "",
        createdBy: actorId,
        createdAt: new Date().toISOString(),
      };
      invoices.push(inv);
      log(inv.ticketId, { action: "created", invoice: inv.id, number: inv.number, total: inv.total, due_on: inv.dueOn, ...(part ? { part: part.label } : {}) }, actorId);
      return withPaid(inv);
    },
    async update(id, patch) {
      await tick();
      const inv = find(id);
      if (inv.status === "void") throw new Error("This invoice is void and can't change.");
      if (patch.dueOn !== undefined) {
        const bad = checkDueDate(patch.dueOn, inv.issuedOn);
        if (bad) throw new Error(bad);
        if (patch.dueOn !== inv.dueOn) log(inv.ticketId, { action: "due_changed", invoice: inv.id, number: inv.number, from: inv.dueOn, to: patch.dueOn }, null);
        inv.dueOn = patch.dueOn;
      }
      if (patch.notes !== undefined) {
        if (patch.notes.length > 5000) throw new Error("Keep the notes under 5,000 characters.");
        inv.notes = patch.notes;
      }
    },
    async void(id, reason) {
      await tick();
      const inv = find(id);
      if (inv.status === "void") throw new Error("This invoice is void and can't change.");
      const bad = checkVoidReason(reason);
      if (bad) throw new Error(bad);
      if (payments.some((p) => p.invoiceId === id)) throw new Error("Remove the payments on this invoice before voiding it.");
      inv.status = "void";
      inv.voidReason = reason.trim();
      log(inv.ticketId, { action: "voided", invoice: inv.id, number: inv.number, total: inv.total, reason: inv.voidReason }, null);
    },
    async payments(invoiceId) {
      await tick();
      return payments
        .filter((p) => p.invoiceId === invoiceId)
        .slice()
        .sort((a, b) => a.paidOn.localeCompare(b.paidOn) || a.createdAt.localeCompare(b.createdAt))
        .map((p) => ({ ...p }));
    },
    async addPayment(invoiceId, p, actorId) {
      await tick();
      const inv = find(invoiceId);
      if (inv.status !== "open") throw new Error("This invoice is void, so it can't take payments.");
      const bad = checkPayment(p, balanceOf(withPaid(inv)));
      if (bad) throw new Error(bad);
      const pay: Payment = { ...p, reference: p.reference.trim(), note: p.note.trim(), id: nextId("pay"), invoiceId, recordedBy: actorId, createdAt: new Date().toISOString() };
      payments.push(pay);
      const balance = balanceOf(withPaid(inv));
      log(inv.ticketId, { action: "payment", invoice: inv.id, number: inv.number, amount: pay.amount, method: pay.method, paid_on: pay.paidOn, balance }, actorId);
      await settle(inv.ticketId, true);
      return { ...pay };
    },
    async removePayment(payment) {
      await tick();
      const at = payments.findIndex((p) => p.id === payment.id);
      if (at < 0) return;
      const [gone] = payments.splice(at, 1);
      const inv = find(gone.invoiceId);
      log(inv.ticketId, { action: "payment_removed", invoice: inv.id, number: inv.number, amount: gone.amount, method: gone.method, paid_on: gone.paidOn, balance: (toCents(inv.total) - toCents(paidTotal(payments.filter((p) => p.invoiceId === inv.id)))) / 100 }, null);
      await settle(inv.ticketId, false);
    },
  };
  return { backend };
}

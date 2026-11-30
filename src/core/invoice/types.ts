/**
 * Invoices (chunk I1): a bill made from an approved ticket. The lines are copied in when it is
 * made (the estimate the customer signed plus the onsite work they approved) and never change
 * afterwards; payments are recorded by hand. Every number comes from `calculateEstimate`.
 */
import { calculateEstimate, NO_TAX, ROUND_TO_CENT, toCents, type EstimateInput, type EstimateResult } from "../estimate/math";
import { normalizeLines } from "../estimate/store";
import type { TicketUpsell } from "../upsells/types";
import type { Role } from "../modules";
import type { Milestone } from "../estimate/schedule";

export interface InvoiceLines {
  /** The estimate as signed (or the newest version), with its multipliers, tax and rounding. */
  estimate: EstimateInput;
  /** Approved onsite work (M2): its lines, taxed like the estimate, no multipliers, to the cent. */
  onsite: EstimateInput;
}

export type InvoiceStatus = "open" | "void";
export type PaymentMethod = "check" | "cash" | "card" | "bank_transfer" | "other";

export const PAYMENT_METHODS: readonly { value: PaymentMethod; label: string }[] = [
  { value: "check", label: "Check" },
  { value: "cash", label: "Cash" },
  { value: "card", label: "Card" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "other", label: "Other" },
];
export const methodLabel = (m: PaymentMethod) => PAYMENT_METHODS.find((p) => p.value === m)?.label ?? m;

export interface Payment {
  id: string;
  invoiceId: string;
  amount: number;
  /** YYYY-MM-DD */
  paidOn: string;
  method: PaymentMethod;
  /** Check number, last four of a card... */
  reference: string;
  note: string;
  recordedBy: string | null;
  createdAt: string;
}

/** Which part of a payment schedule (I4) an invoice bills. Null on a whole-job invoice. */
export interface InvoicePart {
  /** The schedule part's id. */
  key: string;
  /** 1-based. */
  index: number;
  count: number;
  label: string;
  milestone: Milestone;
  /** "30%", "$2,000.00" or "the rest". */
  terms: string;
  /** The job total when this part was billed. */
  jobTotal: number;
}

export interface Invoice {
  id: string;
  /** 1001, 1002... */
  number: number;
  ticketId: string;
  estimateId: string | null;
  /** Null when billed from the estimate draft. */
  estimateVersion: number | null;
  title: string;
  lines: InvoiceLines;
  upsellIds: string[];
  /** Customer-facing notes (scope of work). */
  notes: string;
  /** YYYY-MM-DD */
  issuedOn: string;
  /** YYYY-MM-DD */
  dueOn: string;
  total: number;
  /** Set when the invoice bills one part of a payment schedule. */
  part: InvoicePart | null;
  status: InvoiceStatus;
  voidReason: string;
  createdBy: string | null;
  createdAt: string;
  /** Sum of the payments recorded so far. */
  paid: number;
}

/** Which estimate a ticket is billed from (invoice_basis). */
export interface InvoiceBasis {
  estimateId: string;
  /** Null for the draft. */
  version: number | null;
  title: string;
  notes: string;
  lines: EstimateInput;
}

export interface NewInvoice {
  ticketId: string;
  estimateId: string | null;
  estimateVersion: number | null;
  title: string;
  lines: InvoiceLines;
  upsellIds: string[];
  notes: string;
  issuedOn: string;
  dueOn: string;
  total: number;
  part?: InvoicePart | null;
}

export interface NewPayment {
  amount: number;
  paidOn: string;
  method: PaymentMethod;
  reference: string;
  note: string;
}

/** Where invoices live. The live app uses Supabase; preview mode and tests keep them in memory. */
export interface InvoicesBackend {
  /** Newest first. */
  list(opts?: { ticketId?: string }): Promise<Invoice[]>;
  get(number: number): Promise<Invoice | null>;
  /** The estimate to bill a ticket from: signed, else newest version, else draft. Null with no estimate. */
  basis(ticketId: string): Promise<InvoiceBasis | null>;
  /** Resolves to the new invoice. Only a ticket in Invoicing can be invoiced. */
  create(input: NewInvoice, actorId: string | null): Promise<Invoice>;
  update(id: string, patch: { dueOn?: string; notes?: string }): Promise<void>;
  void(id: string, reason: string): Promise<void>;
  /** Oldest first. */
  payments(invoiceId: string): Promise<Payment[]>;
  addPayment(invoiceId: string, payment: NewPayment, actorId: string | null): Promise<Payment>;
  removePayment(payment: Payment): Promise<void>;
}

// ---------- rules ----------

/** Roles that make invoices and record payments. Mirrors the invoices table rules. */
export const INVOICE_EDITOR_ROLES: readonly Role[] = ["admin", "reviewer"];
/** Roles that can see invoices. Technicians don't see prices. */
export const INVOICE_READER_ROLES: readonly Role[] = ["admin", "reviewer", "sales", "operations"];
export const canEditInvoices = (role: Role) => INVOICE_EDITOR_ROLES.includes(role);
export const canReadInvoices = (role: Role) => INVOICE_READER_ROLES.includes(role);

/** The invoice's lines: the estimate as it was, plus the approved onsite work taxed the same way. */
export function buildInvoiceLines(estimate: EstimateInput, upsells: readonly TicketUpsell[]): InvoiceLines {
  const est = normalizeLines(estimate);
  const approved = upsells.filter((u) => u.status === "approved");
  const pick = <S extends "labor" | "materials" | "adders">(section: S) =>
    approved.filter((u) => u.section === section).map((u) => ({ ...u.line, id: `upsell-${u.id}` })) as unknown as EstimateInput[S];
  return {
    estimate: est,
    onsite: {
      labor: pick("labor"),
      materials: pick("materials"),
      adders: pick("adders"),
      multipliers: [],
      tax: est.tax ?? NO_TAX,
      rounding: ROUND_TO_CENT,
    },
  };
}

export interface InvoiceMath {
  estimate: EstimateResult;
  onsite: EstimateResult;
  total: number;
  /** Numbers left out of the total (see EstimateResult.issues). */
  issueCount: number;
}

export function invoiceMath(lines: InvoiceLines): InvoiceMath {
  const estimate = calculateEstimate(lines.estimate);
  const onsite = calculateEstimate(lines.onsite);
  return {
    estimate,
    onsite,
    total: (toCents(estimate.total) + toCents(onsite.total)) / 100,
    issueCount: estimate.issues.length + onsite.issues.length,
  };
}

export const hasOnsite = (lines: InvoiceLines) => lines.onsite.labor.length + lines.onsite.materials.length + lines.onsite.adders.length > 0;

/** Reads saved JSON back into invoice lines. */
export function normalizeInvoiceLines(raw: unknown): InvoiceLines {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const { schedule: _ignored, ...onsite } = normalizeLines(r.onsite);
  return { estimate: normalizeLines(r.estimate), onsite: { ...onsite, multipliers: [], rounding: ROUND_TO_CENT } };
}

/** Sums in whole cents. */
export function paidTotal(payments: readonly { amount: number }[]): number {
  return payments.reduce((c, p) => c + toCents(p.amount), 0) / 100;
}

export function balanceOf(invoice: Pick<Invoice, "total" | "paid" | "status">): number {
  return invoice.status === "void" ? 0 : (toCents(invoice.total) - toCents(invoice.paid)) / 100;
}

/** Local calendar date as YYYY-MM-DD. */
export function isoDate(d: Date = new Date()): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** YYYY-MM-DD plus some days. */
export function addDaysIso(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const out = new Date(y, m - 1, d + (Number.isFinite(days) ? Math.round(days) : 0));
  return isoDate(out);
}

/** Whole days from one YYYY-MM-DD to another. */
export function daysBetween(from: string, to: string): number {
  const [a, b] = [from, to].map((s) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86_400_000);
}

export type InvoiceState = "void" | "paid" | "partly_paid" | "overdue" | "open";

export function invoiceState(invoice: Pick<Invoice, "total" | "paid" | "status" | "dueOn">, today: string = isoDate()): InvoiceState {
  if (invoice.status === "void") return "void";
  const balance = balanceOf(invoice);
  if (balance <= 0) return "paid";
  if (invoice.dueOn < today) return "overdue";
  return invoice.paid > 0 ? "partly_paid" : "open";
}

export interface OverdueInvoice {
  invoice: Invoice;
  balance: number;
  /** Whole days since the due date, 1 or more. */
  daysLate: number;
}

/** Open invoices with money owed whose due date has passed, latest first (I3: flagged on the dashboard). */
export function overdueInvoices(list: readonly Invoice[], today: string = isoDate()): OverdueInvoice[] {
  return list
    .filter((i) => invoiceState(i, today) === "overdue")
    .map((invoice) => ({ invoice, balance: balanceOf(invoice), daysLate: daysBetween(invoice.dueOn, today) }))
    .sort((a, b) => b.daysLate - a.daysLate || a.invoice.number - b.invoice.number);
}

export const STATE_LABELS: Record<InvoiceState, string> = {
  void: "Void",
  paid: "Paid",
  partly_paid: "Partly paid",
  overdue: "Overdue",
  open: "Unpaid",
};

/** The whole-job invoice that counts for a ticket: the newest one not voided. Part invoices (I4) don't count. */
export const openInvoice = (list: readonly Invoice[]) => list.find((i) => i.status === "open" && !i.part) ?? null;

/** Reads a saved invoice part back. */
export function normalizePart(raw: unknown): InvoicePart | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0));
  if (typeof r.key !== "string" || !r.key) return null;
  return {
    key: r.key,
    index: n(r.index),
    count: n(r.count),
    label: typeof r.label === "string" ? r.label : "",
    milestone: r.milestone === "signed" || r.milestone === "start" ? r.milestone : "completion",
    terms: typeof r.terms === "string" ? r.terms : "",
    jobTotal: n(r.job_total ?? r.jobTotal),
  };
}

/** The part as saved in invoices.part. */
export const partForSaving = (p: InvoicePart) => ({ key: p.key, index: p.index, count: p.count, label: p.label, milestone: p.milestone, terms: p.terms, job_total: p.jobTotal });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function checkDueDate(dueOn: string, issuedOn: string): string | null {
  if (!DATE_RE.test(dueOn)) return "Pick a due date.";
  if (dueOn < issuedOn) return "The due date can't be before the invoice date.";
  return null;
}

/** Same checks as invoice_payments, so the form says why before the database does. */
export function checkPayment(p: NewPayment, balance: number): string | null {
  if (!Number.isFinite(p.amount) || p.amount <= 0) return "Enter the amount paid.";
  if (Math.abs(p.amount * 100 - Math.round(p.amount * 100)) > 1e-6) return "Use dollars and cents, like 250.00.";
  if (toCents(p.amount) > toCents(balance)) return `That's more than the balance of ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(balance)}.`;
  if (!DATE_RE.test(p.paidOn)) return "Pick the date it was paid.";
  if (p.reference.length > 120) return "Keep the reference under 120 characters.";
  if (p.note.length > 500) return "Keep the note under 500 characters.";
  return null;
}

export function checkVoidReason(reason: string): string | null {
  const r = reason.trim();
  if (!r) return "Say why it's void, like “Wrong amount, remade as 1004”.";
  if (r.length > 500) return "Keep the reason under 500 characters.";
  return null;
}

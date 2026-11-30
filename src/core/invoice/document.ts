/**
 * The customer invoice (I1), drawn by the web page and the PDF from this one model.
 *
 * It starts from the S4 estimate document of the billed estimate (so lines, multipliers, tax
 * and rounding read exactly as the customer agreed), adds the approved onsite work, then the
 * payments and the balance. Every number comes from `calculateEstimate` via `invoiceMath`,
 * and the rows above the total add up to it exactly (`documentSumCents`).
 */
import { buildEstimateDocument, type DetailLevel, type DocRow, type DocTotalRow, type EstimateDocument, type ScheduleRow } from "../estimate/document";
import { toCents } from "../estimate/math";
import { milestoneShort, partTerms, planSchedule } from "../estimate/schedule";
import type { CompanySettings } from "../settings/types";
import { balanceOf, hasOnsite, invoiceMath, methodLabel, type Invoice, type Payment } from "./types";

export interface InvoiceDocument extends EstimateDocument {
  /** "1001" */
  invoiceNumber: string;
  /** "Estimate 1001-2", or "" when billed from a draft. */
  basis: string;
  /** Noon on the invoice date, as an ISO string (so it prints as the same day everywhere). */
  issuedOn: string;
  dueOn: string;
  paid: number;
  balance: number;
  payments: { date: string; label: string; amount: number }[];
  isVoid: boolean;
  voidReason: string;
  /** What this invoice bills: the total, or one part of the schedule. */
  amount: number;
  /** "Work done", or "Scope of work" on a part billed before the job is finished. */
  scopeLabel: string;
  /** Set on a part invoice: the whole schedule, this part marked current. */
  paymentSchedule: ScheduleRow[];
  /** "Deposit (part 1 of 3)", or "" on a whole-job invoice. */
  partName: string;
}

export interface InvoiceDocumentInput {
  invoice: Invoice;
  payments: readonly Payment[];
  ticket: { number: number; customer: string; site: string; phone?: string; email?: string } | null;
  company: CompanySettings;
  detail: DetailLevel;
  /** The ticket's other invoices, so a part invoice can show what's been billed and paid. */
  siblings?: readonly Invoice[];
}

/** "2027-05-03" as an ISO time at noon, so formatDocDate never slips to the day before. */
export const noonOf = (date: string) => `${date}T12:00:00`;

const ONSITE_TITLE = "Approved onsite work";

function detailOf(quantity: number, unit: string): string {
  const u = unit.trim();
  if (u === "job" && quantity === 1) return "";
  if (!Number.isFinite(quantity)) return "";
  const q = String(Math.round(quantity * 1000) / 1000);
  return `${q}${u ? ` ${u}` : ""}`;
}

export function buildInvoiceDocument(input: InvoiceDocumentInput): InvoiceDocument {
  const { invoice, payments, ticket, company, detail } = input;
  const { lines } = invoice;
  const math = invoiceMath(lines);
  const base = buildEstimateDocument(
    {
      title: invoice.title,
      lines: lines.estimate,
      notes: invoice.notes,
      version: invoice.estimateVersion,
      date: noonOf(invoice.issuedOn),
      ticket,
      company,
      detail,
    },
    math.estimate,
  );

  const onsite = math.onsite;
  const withOnsite = hasOnsite(lines);
  const amountOf = new Map<string, number>([...onsite.labor, ...onsite.materials, ...onsite.adders].map((r) => [r.id, r.amount]));
  const onsiteRows: DocRow[] = [
    ...lines.onsite.labor.map((l) => ({ label: l.name.trim() || "Labor", detail: detailOf(l.quantity, l.unit), amount: amountOf.get(l.id) ?? 0, kind: "item" as const })),
    ...lines.onsite.materials.map((m) => ({ label: m.name.trim() || "Material", detail: detailOf(m.quantity, m.unit), amount: amountOf.get(m.id) ?? 0, kind: "item" as const })),
    ...lines.onsite.adders.map((a) => ({ label: a.name.trim() || "Item", detail: detailOf(a.quantity, a.unit), amount: amountOf.get(a.id) ?? 0, kind: "item" as const })),
  ];

  const sections = [...base.sections];
  let totals: DocTotalRow[] = [...base.totals];
  if (withOnsite) {
    if (detail === "itemized") {
      sections.push({ title: ONSITE_TITLE, rows: onsiteRows, total: onsite.subtotal });
      // The estimate's subtotal would sit under the onsite section without counting it.
      totals = totals.filter((t) => t.kind !== "subtotal");
    } else {
      const lastPart = totals.map((t) => t.kind).lastIndexOf("part");
      totals.splice(lastPart + 1, 0, { label: ONSITE_TITLE, amount: onsite.subtotal, kind: "part" });
    }
    if (onsite.tax !== 0) {
      const tax = totals.findIndex((t) => t.kind === "tax");
      if (tax >= 0) totals[tax] = { ...totals[tax], amount: (toCents(totals[tax].amount) + toCents(onsite.tax)) / 100 };
      else {
        const rounding = totals.findIndex((t) => t.label === "Rounding");
        const row: DocTotalRow = { label: `Sales tax (${onsite.taxRatePct}%)`, amount: onsite.tax, kind: "tax" };
        if (rounding >= 0) totals.splice(rounding, 0, row);
        else totals.push(row);
      }
    }
  }

  const paid = invoice.status === "void" ? 0 : invoice.paid;
  const part = invoice.part;
  const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
  let paymentSchedule: ScheduleRow[] = [];
  const parts = lines.estimate.schedule ?? [];
  if (part && parts.length >= 2) {
    const others = (input.siblings ?? []).filter((i) => i.status === "open" && i.part && i.id !== invoice.id);
    const fixed = new Map<string, number>(others.map((i) => [i.part!.key, i.total]));
    fixed.set(part.key, invoice.total);
    paymentSchedule = planSchedule(parts, math.estimate.total, math.total, fixed).map((p) => {
      const other = others.find((i) => i.part!.key === p.part.id);
      const current = p.part.id === part.key;
      const note = current
        ? "this invoice"
        : other
          ? `invoice ${other.number}${balanceOf(other) <= 0 ? ", paid" : other.paid > 0 ? `, ${money(balanceOf(other))} left` : ""}`
          : milestoneShort(p.part.milestone);
      return { label: `${p.part.label.trim() || `Part ${p.index + 1}`} (${partTerms(p.part, p.isRest)})`, note, amount: p.amount, current };
    });
  }
  const amount = part ? invoice.total : math.total;
  return {
    ...base,
    title: invoice.title.trim() || "Invoice",
    number: String(invoice.number),
    invoiceNumber: String(invoice.number),
    basis: ticket && invoice.estimateVersion !== null ? `Estimate ${ticket.number}-${invoice.estimateVersion}` : "",
    isDraft: false,
    issuedOn: noonOf(invoice.issuedOn),
    dueOn: noonOf(invoice.dueOn),
    validUntil: noonOf(invoice.dueOn),
    sections,
    totals,
    total: math.total,
    terms: company.invoiceTerms
      .split(/\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean),
    issueCount: math.issueCount,
    paid,
    balance: balanceOf({ ...invoice, total: amount, paid }),
    amount,
    totalLabel: part ? "Job total" : "Total",
    scopeLabel: part && part.milestone !== "completion" ? "Scope of work" : "Work done",
    paymentSchedule,
    partName: part ? `${part.label} (part ${part.index} of ${part.count})` : "",
    payments:
      invoice.status === "void"
        ? []
        : payments.map((p) => ({ date: noonOf(p.paidOn), label: `Payment, ${methodLabel(p.method).toLowerCase()}${p.reference.trim() ? ` ${p.reference.trim()}` : ""}`, amount: p.amount })),
    isVoid: invoice.status === "void",
    voidReason: invoice.voidReason,
  };
}

/** "Deck rebuild - Invoice 1001.pdf" */
export function invoiceFileName(doc: InvoiceDocument): string {
  const base = `${doc.title} - Invoice ${doc.invoiceNumber}`.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  return `${base}.pdf`;
}

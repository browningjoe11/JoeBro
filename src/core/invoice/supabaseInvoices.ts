import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeLines } from "../estimate/store";
import { normalizeInvoiceLines, normalizePart, paidTotal, partForSaving, type Invoice, type InvoiceBasis, type InvoicesBackend, type Payment, type PaymentMethod } from "./types";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0));
const COLUMNS =
  "id, number, ticket_id, estimate_id, estimate_version, title, lines, upsell_ids, notes, issued_on, due_on, total, part, status, void_reason, created_by, created_at, invoice_payments(amount)";

function fail(error: { message: string } | null): void {
  if (!error) return;
  if (/row-level security|permission denied/i.test(error.message)) throw new Error("Your role can't change invoices.");
  throw new Error(error.message);
}

const toInvoice = (r: Row): Invoice => ({
  id: s(r.id),
  number: num(r.number),
  ticketId: s(r.ticket_id),
  estimateId: (r.estimate_id as string | null) ?? null,
  estimateVersion: r.estimate_version === null || r.estimate_version === undefined ? null : num(r.estimate_version),
  title: s(r.title),
  lines: normalizeInvoiceLines(r.lines),
  upsellIds: Array.isArray(r.upsell_ids) ? (r.upsell_ids as string[]) : [],
  notes: s(r.notes),
  issuedOn: s(r.issued_on),
  dueOn: s(r.due_on),
  total: num(r.total),
  part: normalizePart(r.part),
  status: r.status === "void" ? "void" : "open",
  voidReason: s(r.void_reason),
  createdBy: (r.created_by as string | null) ?? null,
  createdAt: s(r.created_at),
  paid: paidTotal(Array.isArray(r.invoice_payments) ? (r.invoice_payments as Row[]).map((p) => ({ amount: num(p.amount) })) : []),
});

const PAY_COLUMNS = "id, invoice_id, amount, paid_on, method, reference, note, recorded_by, created_at";
const toPayment = (r: Row): Payment => ({
  id: s(r.id),
  invoiceId: s(r.invoice_id),
  amount: num(r.amount),
  paidOn: s(r.paid_on),
  method: s(r.method) as PaymentMethod,
  reference: s(r.reference),
  note: s(r.note),
  recordedBy: (r.recorded_by as string | null) ?? null,
  createdAt: s(r.created_at),
});

/** Invoices in Supabase (tables invoices and invoice_payments, function invoice_basis). */
export function supabaseInvoices(sb: SupabaseClient): InvoicesBackend {
  return {
    async list(opts = {}) {
      let q = sb.from("invoices").select(COLUMNS).order("number", { ascending: false });
      if (opts.ticketId) q = q.eq("ticket_id", opts.ticketId);
      const { data, error } = await q;
      fail(error);
      return ((data ?? []) as Row[]).map(toInvoice);
    },
    async get(number) {
      const { data, error } = await sb.from("invoices").select(COLUMNS).eq("number", number).maybeSingle();
      fail(error);
      return data ? toInvoice(data as Row) : null;
    },
    async basis(ticketId) {
      const { data, error } = await sb.rpc("invoice_basis", { p_ticket: ticketId });
      fail(error);
      if (!data) return null;
      const r = data as Row;
      return {
        estimateId: s(r.estimate_id),
        version: r.version === null || r.version === undefined ? null : num(r.version),
        title: s(r.title),
        notes: s(r.notes),
        lines: normalizeLines(r.lines),
      } satisfies InvoiceBasis;
    },
    async create(input, actorId) {
      const { data, error } = await sb
        .from("invoices")
        .insert({
          ticket_id: input.ticketId,
          estimate_id: input.estimateId,
          estimate_version: input.estimateVersion,
          title: input.title.trim(),
          lines: JSON.parse(JSON.stringify(input.lines)),
          upsell_ids: input.upsellIds,
          notes: input.notes,
          issued_on: input.issuedOn,
          due_on: input.dueOn,
          total: input.total,
          part: input.part ? partForSaving(input.part) : null,
          created_by: actorId,
        })
        .select(COLUMNS)
        .single();
      fail(error);
      return toInvoice(data as Row);
    },
    async update(id, patch) {
      const row: Row = {};
      if (patch.dueOn !== undefined) row.due_on = patch.dueOn;
      if (patch.notes !== undefined) row.notes = patch.notes;
      const { error } = await sb.from("invoices").update(row).eq("id", id);
      fail(error);
    },
    async void(id, reason) {
      const { error } = await sb.from("invoices").update({ status: "void", void_reason: reason.trim() }).eq("id", id);
      fail(error);
    },
    async payments(invoiceId) {
      const { data, error } = await sb.from("invoice_payments").select(PAY_COLUMNS).eq("invoice_id", invoiceId).order("paid_on").order("created_at");
      fail(error);
      return ((data ?? []) as Row[]).map(toPayment);
    },
    async addPayment(invoiceId, p, actorId) {
      const { data, error } = await sb
        .from("invoice_payments")
        .insert({ invoice_id: invoiceId, amount: p.amount, paid_on: p.paidOn, method: p.method, reference: p.reference.trim(), note: p.note.trim(), recorded_by: actorId })
        .select(PAY_COLUMNS)
        .single();
      fail(error);
      return toPayment(data as Row);
    },
    async removePayment(payment) {
      const { error } = await sb.from("invoice_payments").delete().eq("id", payment.id);
      fail(error);
    },
  };
}

import type { SupabaseClient } from "@supabase/supabase-js";
import { AlreadyAskedError, checkTemplate, EmailNotReadyError, type EmailBackend, type EmailTemplate, type SentEmail, type SentInvoiceEmail, type SentReviewRequest, type SentVisitEmail, type TemplateKind } from "./types";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const FUNCTION = "send-estimate-email";
const VISIT_FUNCTION = "send-visit-email";
const INVOICE_FUNCTION = "send-invoice-email";
const REVIEW_FUNCTION = "send-review-request";
const REVIEW_COLUMNS = "id, ticket_id, to_email, subject, auto, method, sent_by, sent_at";
const INVOICE_COLUMNS = "id, invoice_id, ticket_id, invoice_number, amount_due, due_on, to_email, subject, method, sent_by, sent_at, kind, days_past_due";
const VISIT_COLUMNS = "id, ticket_id, event_id, visit_start, to_email, subject, method, sent_by, sent_at";
const TEMPLATE_COLUMNS = "id, kind, name, trade, subject, body, is_default, active";
const SENT_COLUMNS = "id, ticket_id, estimate_id, version, to_email, subject, total, method, sent_by, sent_at";

export const toTemplate = (r: Row): EmailTemplate => ({
  id: s(r.id),
  kind: (s(r.kind) || "estimate") as TemplateKind,
  name: s(r.name),
  trade: (r.trade as string | null) ?? null,
  subject: s(r.subject),
  body: s(r.body),
  isDefault: !!r.is_default,
  active: !!r.active,
});

const toSent = (r: Row): SentEmail => ({
  id: s(r.id),
  ticketId: s(r.ticket_id),
  estimateId: s(r.estimate_id),
  version: Number(r.version),
  to: s(r.to_email),
  subject: s(r.subject),
  total: Number(r.total),
  method: r.method === "manual" ? "manual" : "sent",
  sentBy: (r.sent_by as string | null) ?? null,
  sentAt: s(r.sent_at),
});

const toVisit = (r: Row): SentVisitEmail => ({
  id: s(r.id),
  ticketId: s(r.ticket_id),
  eventId: (r.event_id as string | null) ?? null,
  visitStart: s(r.visit_start),
  to: s(r.to_email),
  subject: s(r.subject),
  method: r.method === "manual" ? "manual" : "sent",
  sentBy: (r.sent_by as string | null) ?? null,
  sentAt: s(r.sent_at),
});

const toInvoiceMail = (r: Row): SentInvoiceEmail => ({
  id: s(r.id),
  kind: r.kind === "reminder" ? "reminder" : "invoice",
  daysPastDue: r.days_past_due == null ? null : Number(r.days_past_due),
  invoiceId: s(r.invoice_id),
  ticketId: s(r.ticket_id),
  invoiceNumber: Number(r.invoice_number),
  amountDue: Number(r.amount_due),
  dueOn: s(r.due_on),
  to: s(r.to_email),
  subject: s(r.subject),
  method: r.method === "manual" ? "manual" : "sent",
  sentBy: (r.sent_by as string | null) ?? null,
  sentAt: s(r.sent_at),
});

const toReview = (r: Row): SentReviewRequest => ({
  id: s(r.id),
  ticketId: s(r.ticket_id),
  to: s(r.to_email),
  subject: s(r.subject),
  auto: !!r.auto,
  method: r.method === "manual" ? "manual" : "sent",
  sentBy: (r.sent_by as string | null) ?? null,
  sentAt: s(r.sent_at),
});

/** The edge function that sends (and answers the status of) each kind of email. */
const functionFor = (kind?: TemplateKind) =>
  kind === "site_visit" ? VISIT_FUNCTION : kind === "invoice" || kind === "invoice_reminder" ? INVOICE_FUNCTION : kind === "review_request" ? REVIEW_FUNCTION : FUNCTION;

function fail(error: { message: string } | null): void {
  if (!error) return;
  const m = error.message;
  if (/email_templates_one_per_trade/.test(m)) throw new Error("There's already a template for that trade.");
  if (/email_templates_default_live/.test(m)) throw new Error("The main template is for any job and can't be switched off.");
  if (/visit_emails_event_matches/.test(m)) throw new Error("That visit isn't on this ticket any more.");
  if (/review_requests_to_shape/.test(m)) throw new Error("That doesn't look like an email address.");
  if (/review_requests/.test(m) && /row-level security/i.test(m)) throw new Error("A review request can only go out once the job is paid.");
  if (/(estimate|visit|invoice)_emails_to_shape/.test(m)) throw new Error("That doesn't look like an email address.");
  if (/invoice_emails_reminder_balance/.test(m)) throw new Error("This invoice is paid in full, so there's nothing to remind them about.");
  if (/row-level security|permission denied/i.test(m)) throw new Error("Your role can't do that.");
  throw new Error(m);
}

/** The function's { error } text, or a plain message when it couldn't be reached (not deployed yet). */
export async function functionError(error: unknown): Promise<Error> {
  const context = (error as { context?: Response }).context;
  let message = error instanceof Error ? error.message : String(error);
  let code: string | undefined;
  try {
    const body = context ? await context.json() : null;
    if (body?.error) message = body.error;
    code = body?.code;
  } catch {
    /* keep the generic message */
  }
  if (code === "not_configured") return new EmailNotReadyError(message);
  if (code === "already_sent") return new AlreadyAskedError(message);
  if (/Failed to send a request|FunctionsFetchError|not found|404/i.test(message)) return new EmailNotReadyError("The email service isn't deployed yet.");
  return new Error(message);
}

export function supabaseEmail(sb: SupabaseClient): EmailBackend {
  return {
    async templates() {
      const { data, error } = await sb.from("email_templates").select(TEMPLATE_COLUMNS).order("is_default", { ascending: false }).order("name");
      fail(error);
      return (data ?? []).map((r) => toTemplate(r as Row));
    },
    async saveTemplate(input) {
      const problem = checkTemplate(input);
      if (problem) throw new Error(problem);
      const row = {
        kind: input.kind,
        name: input.name.trim(),
        trade: input.trade?.trim() || null,
        subject: input.subject.trim(),
        body: input.body,
        is_default: input.isDefault,
        active: input.active,
      };
      if (input.isDefault && input.id) {
        // Only one main template: clear the old one first (the unique index would refuse two).
        const { error } = await sb.from("email_templates").update({ is_default: false }).eq("kind", input.kind).eq("is_default", true).neq("id", input.id);
        fail(error);
      }
      const q = input.id ? sb.from("email_templates").update(row).eq("id", input.id) : sb.from("email_templates").insert(row);
      const { data, error } = await q.select(TEMPLATE_COLUMNS).single();
      fail(error);
      return toTemplate(data as Row);
    },
    async status(kind) {
      try {
        const { data, error } = await sb.functions.invoke(functionFor(kind), { method: "GET" });
        if (error) throw error;
        return { ready: !!data?.ready, reason: data?.reason, via: data?.via, from: data?.from };
      } catch (e) {
        const err = await functionError(e);
        return { ready: false, reason: err.message };
      }
    },
    async sendEstimate(req) {
      const { data, error } = await sb.functions.invoke(FUNCTION, {
        body: {
          ticketId: req.ticketId,
          estimateId: req.estimateId,
          version: req.version,
          total: req.total,
          to: req.to,
          subject: req.subject,
          body: req.body,
          html: req.html,
          text: req.text,
          replyTo: req.replyTo,
          fromName: req.fromName,
          bcc: req.copyMe ? req.senderEmail : null,
          pdf: req.pdf,
        },
      });
      if (error) throw await functionError(error);
      if (data?.error) throw new Error(data.error);
      if (data?.warning) throw new Error(data.warning);
      return toSent(data.row as Row);
    },
    async logManual(req, actorId) {
      const { data, error } = await sb
        .from("estimate_emails")
        .insert({
          ticket_id: req.ticketId,
          estimate_id: req.estimateId,
          version: req.version,
          to_email: req.to.trim(),
          subject: req.subject,
          body: req.body,
          total: req.total,
          method: "manual",
          sent_by: actorId,
        })
        .select(SENT_COLUMNS)
        .single();
      fail(error);
      return toSent(data as Row);
    },
    async sent({ estimateId, ticketId }) {
      let q = sb.from("estimate_emails").select(SENT_COLUMNS).order("sent_at", { ascending: false });
      if (estimateId) q = q.eq("estimate_id", estimateId);
      if (ticketId) q = q.eq("ticket_id", ticketId);
      const { data, error } = await q;
      fail(error);
      return (data ?? []).map((r) => toSent(r as Row));
    },
    async sendVisit(req) {
      const { data, error } = await sb.functions.invoke(VISIT_FUNCTION, {
        body: {
          ticketId: req.ticketId,
          eventId: req.eventId,
          visitStart: req.visitStart,
          to: req.to,
          subject: req.subject,
          body: req.body,
          html: req.html,
          text: req.text,
          replyTo: req.replyTo,
          fromName: req.fromName,
          bcc: req.copyMe ? req.senderEmail : null,
          ics: req.ics,
        },
      });
      if (error) throw await functionError(error);
      if (data?.error) throw new Error(data.error);
      if (data?.warning) throw new Error(data.warning);
      return toVisit(data.row as Row);
    },
    async logVisitManual(req, actorId) {
      const { data, error } = await sb
        .from("visit_emails")
        .insert({
          ticket_id: req.ticketId,
          event_id: req.eventId,
          visit_start: req.visitStart,
          to_email: req.to.trim(),
          subject: req.subject,
          body: req.body,
          method: "manual",
          sent_by: actorId,
        })
        .select(VISIT_COLUMNS)
        .single();
      fail(error);
      return toVisit(data as Row);
    },
    async visitEmails(ticketId) {
      const { data, error } = await sb.from("visit_emails").select(VISIT_COLUMNS).eq("ticket_id", ticketId).order("sent_at", { ascending: false });
      fail(error);
      return (data ?? []).map((r) => toVisit(r as Row));
    },
    async sendInvoice(req) {
      const { data, error } = await sb.functions.invoke(INVOICE_FUNCTION, {
        body: {
          kind: req.kind ?? "invoice",
          invoiceId: req.invoiceId,
          to: req.to,
          subject: req.subject,
          body: req.body,
          html: req.html,
          text: req.text,
          replyTo: req.replyTo,
          fromName: req.fromName,
          bcc: req.copyMe ? req.senderEmail : null,
          pdf: req.pdf,
        },
      });
      if (error) throw await functionError(error);
      if (data?.error) throw new Error(data.error);
      if (data?.warning) throw new Error(data.warning);
      return toInvoiceMail(data.row as Row);
    },
    async logInvoiceManual(req, actorId) {
      const { data, error } = await sb
        .from("invoice_emails")
        .insert({
          kind: req.kind ?? "invoice",
          invoice_id: req.invoiceId,
          ticket_id: req.ticketId,
          invoice_number: req.invoiceNumber,
          amount_due: req.amountDue,
          due_on: req.dueOn,
          to_email: req.to.trim(),
          subject: req.subject,
          body: req.body,
          method: "manual",
          sent_by: actorId,
        })
        .select(INVOICE_COLUMNS)
        .single();
      fail(error);
      return toInvoiceMail(data as Row);
    },
    async invoiceEmails(invoiceId) {
      const { data, error } = await sb.from("invoice_emails").select(INVOICE_COLUMNS).eq("invoice_id", invoiceId).order("sent_at", { ascending: false });
      fail(error);
      return (data ?? []).map((r) => toInvoiceMail(r as Row));
    },
    async sendReview(req) {
      const { data, error } = await sb.functions.invoke(REVIEW_FUNCTION, {
        body: {
          ticketId: req.ticketId,
          auto: req.auto,
          to: req.to,
          subject: req.subject,
          body: req.body,
          html: req.html,
          text: req.text,
          replyTo: req.replyTo,
          fromName: req.fromName,
          bcc: req.copyMe ? req.senderEmail : null,
        },
      });
      if (error) throw await functionError(error);
      if (data?.error) throw new Error(data.error);
      if (data?.warning) throw new Error(data.warning);
      return toReview(data.row as Row);
    },
    async logReviewManual(req, actorId) {
      const { data, error } = await sb
        .from("review_requests")
        .insert({ ticket_id: req.ticketId, to_email: req.to.trim(), subject: req.subject, body: req.body, auto: false, method: "manual", sent_by: actorId })
        .select(REVIEW_COLUMNS)
        .single();
      fail(error);
      return toReview(data as Row);
    },
    async reviewRequests(ticketId) {
      const { data, error } = await sb.from("review_requests").select(REVIEW_COLUMNS).eq("ticket_id", ticketId).order("sent_at", { ascending: false });
      fail(error);
      return (data ?? []).map((r) => toReview(r as Row));
    },
  };
}

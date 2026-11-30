import {
  AlreadyAskedError,
  checkTemplate,
  DEFAULT_REVIEW_BODY,
  DEFAULT_REVIEW_SUBJECT,
  DEFAULT_ESTIMATE_BODY,
  DEFAULT_INVOICE_BODY,
  DEFAULT_INVOICE_SUBJECT,
  DEFAULT_REMINDER_BODY,
  DEFAULT_REMINDER_SUBJECT,
  DEFAULT_ESTIMATE_SUBJECT,
  DEFAULT_VISIT_BODY,
  DEFAULT_VISIT_SUBJECT,
  EmailNotReadyError,
  isEmail,
  type EmailBackend,
  type EmailTemplate,
  type SentEmail,
  type SentInvoiceEmail,
  type SentReviewRequest,
  type SentVisitEmail,
} from "./types";
import { daysPastDue as daysBetween } from "./compose";

export interface MemoryEmailOptions {
  /** Pretend the email service is set up (tests); preview mode leaves it off. */
  ready?: boolean;
  templates?: EmailTemplate[];
  /** Called after each logged email, so preview tickets can show it on their timeline. */
  onLogged?: (e: SentEmail) => void | Promise<void>;
  /** Called after each logged site visit confirmation (S9). */
  onVisitLogged?: (e: SentVisitEmail) => void | Promise<void>;
  /** Called after each logged invoice email (I2). */
  onInvoiceLogged?: (e: SentInvoiceEmail) => void | Promise<void>;
  /** Called after each logged review request (I5). */
  onReviewLogged?: (e: SentReviewRequest) => void | Promise<void>;
  /** The ticket's stage: review requests only for paid jobs, as the database checks. */
  stageOf?: (ticketId: string) => Promise<string | null>;
}

export const DEFAULT_TEMPLATE: EmailTemplate = {
  id: "tpl-default",
  kind: "estimate",
  name: "Estimate (any job)",
  trade: null,
  subject: DEFAULT_ESTIMATE_SUBJECT,
  body: DEFAULT_ESTIMATE_BODY,
  isDefault: true,
  active: true,
};

export const DEFAULT_VISIT_TEMPLATE: EmailTemplate = {
  id: "tpl-visit",
  kind: "site_visit",
  name: "Site visit confirmation",
  trade: null,
  subject: DEFAULT_VISIT_SUBJECT,
  body: DEFAULT_VISIT_BODY,
  isDefault: true,
  active: true,
};

export const DEFAULT_INVOICE_TEMPLATE: EmailTemplate = {
  id: "tpl-invoice",
  kind: "invoice",
  name: "Invoice",
  trade: null,
  subject: DEFAULT_INVOICE_SUBJECT,
  body: DEFAULT_INVOICE_BODY,
  isDefault: true,
  active: true,
};

export const DEFAULT_REMINDER_TEMPLATE: EmailTemplate = {
  id: "tpl-invoice-reminder",
  kind: "invoice_reminder",
  name: "Payment reminder",
  trade: null,
  subject: DEFAULT_REMINDER_SUBJECT,
  body: DEFAULT_REMINDER_BODY,
  isDefault: true,
  active: true,
};

export const DEFAULT_REVIEW_TEMPLATE: EmailTemplate = {
  id: "tpl-review-request",
  kind: "review_request",
  name: "Review request",
  trade: null,
  subject: DEFAULT_REVIEW_SUBJECT,
  body: DEFAULT_REVIEW_BODY,
  isDefault: true,
  active: true,
};

/** Templates and sent emails kept in memory for preview mode and tests. Same rules as the database. */
export function memoryEmail(opts: MemoryEmailOptions = {}) {
  let templates: EmailTemplate[] = structuredClone(opts.templates ?? [DEFAULT_TEMPLATE, DEFAULT_VISIT_TEMPLATE, DEFAULT_INVOICE_TEMPLATE, DEFAULT_REMINDER_TEMPLATE, DEFAULT_REVIEW_TEMPLATE]);
  const sent: SentEmail[] = [];
  const visits: SentVisitEmail[] = [];
  const invoiceMails: SentInvoiceEmail[] = [];
  const reviews: SentReviewRequest[] = [];
  const outbox: unknown[] = [];
  let n = 0;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  async function log(e: Omit<SentEmail, "id" | "sentAt">): Promise<SentEmail> {
    if (!isEmail(e.to)) throw new Error("Enter the customer's email address.");
    const row: SentEmail = { ...e, id: `mail-${++n}`, sentAt: new Date().toISOString() };
    sent.unshift(row);
    await opts.onLogged?.(row);
    return structuredClone(row);
  }

  async function logVisit(e: Omit<SentVisitEmail, "id" | "sentAt">): Promise<SentVisitEmail> {
    if (!isEmail(e.to)) throw new Error("Enter the customer's email address.");
    const row: SentVisitEmail = { ...e, id: `visit-mail-${++n}`, sentAt: new Date().toISOString() };
    visits.unshift(row);
    await opts.onVisitLogged?.(row);
    return structuredClone(row);
  }

  async function logInvoice(e: Omit<SentInvoiceEmail, "id" | "sentAt" | "kind" | "daysPastDue"> & { kind?: SentInvoiceEmail["kind"] }): Promise<SentInvoiceEmail> {
    if (!isEmail(e.to)) throw new Error("Enter the customer's email address.");
    const kind = e.kind ?? "invoice";
    if (kind === "reminder" && !(e.amountDue > 0)) throw new Error("This invoice is paid in full, so there's nothing to remind them about.");
    // Like the database: days past due from the due date, never from the sender.
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const daysPastDue = kind === "reminder" ? Math.max(0, daysBetween(e.dueOn, today)) : null;
    const row: SentInvoiceEmail = { ...e, kind, daysPastDue, id: `invoice-mail-${++n}`, sentAt: now.toISOString() };
    invoiceMails.unshift(row);
    await opts.onInvoiceLogged?.(row);
    return structuredClone(row);
  }
  async function logReview(e: Omit<SentReviewRequest, "id" | "sentAt">): Promise<SentReviewRequest> {
    if (!isEmail(e.to)) throw new Error("Enter the customer's email address.");
    if (opts.stageOf && (await opts.stageOf(e.ticketId)) !== "paid") throw new Error("A review request can only go out once the job is paid.");
    const row: SentReviewRequest = { ...e, id: `review-${++n}`, sentAt: new Date().toISOString() };
    reviews.unshift(row);
    await opts.onReviewLogged?.(row);
    return structuredClone(row);
  }
  const invoiceRow = (req: Pick<SentInvoiceEmail, "invoiceId" | "ticketId" | "invoiceNumber" | "amountDue" | "dueOn" | "to" | "subject"> & { kind?: SentInvoiceEmail["kind"] }) => ({
    kind: req.kind ?? "invoice",
    invoiceId: req.invoiceId,
    ticketId: req.ticketId,
    invoiceNumber: req.invoiceNumber,
    amountDue: req.amountDue,
    dueOn: req.dueOn,
    to: req.to.trim(),
    subject: req.subject,
  });

  const backend: EmailBackend = {
    async templates() {
      await tick();
      return structuredClone(templates);
    },
    async saveTemplate(input) {
      await tick();
      const problem = checkTemplate(input);
      if (problem) throw new Error(problem);
      const trade = input.trade?.trim() || null;
      if (trade && input.active && templates.some((t) => t.id !== input.id && t.active && t.kind === input.kind && t.trade?.toLowerCase() === trade.toLowerCase())) {
        throw new Error(`There's already a template for ${trade}.`);
      }
      const saved: EmailTemplate = { ...input, id: input.id ?? `tpl-${++n}`, trade, name: input.name.trim(), subject: input.subject.trim() };
      if (saved.isDefault) templates = templates.map((t) => (t.kind === saved.kind ? { ...t, isDefault: false } : t));
      templates = input.id ? templates.map((t) => (t.id === input.id ? saved : t)) : [...templates, saved];
      return structuredClone(saved);
    },
    async status() {
      await tick();
      return opts.ready ? { ready: true } : { ready: false, reason: "Preview mode doesn't send email." };
    },
    async sendEstimate(req, actorId) {
      await tick();
      if (!opts.ready) throw new EmailNotReadyError();
      outbox.push(structuredClone(req));
      return log({ ticketId: req.ticketId, estimateId: req.estimateId, version: req.version, to: req.to.trim(), subject: req.subject, total: req.total, method: "sent", sentBy: actorId });
    },
    async logManual(req, actorId) {
      await tick();
      return log({ ticketId: req.ticketId, estimateId: req.estimateId, version: req.version, to: req.to.trim(), subject: req.subject, total: req.total, method: "manual", sentBy: actorId });
    },
    async sent({ estimateId, ticketId }) {
      await tick();
      return structuredClone(sent.filter((s) => (!estimateId || s.estimateId === estimateId) && (!ticketId || s.ticketId === ticketId)));
    },
    async sendVisit(req, actorId) {
      await tick();
      if (!opts.ready) throw new EmailNotReadyError();
      outbox.push(structuredClone(req));
      return logVisit({ ticketId: req.ticketId, eventId: req.eventId, visitStart: req.visitStart, to: req.to.trim(), subject: req.subject, method: "sent", sentBy: actorId });
    },
    async logVisitManual(req, actorId) {
      await tick();
      return logVisit({ ticketId: req.ticketId, eventId: req.eventId, visitStart: req.visitStart, to: req.to.trim(), subject: req.subject, method: "manual", sentBy: actorId });
    },
    async visitEmails(ticketId) {
      await tick();
      return structuredClone(visits.filter((v) => v.ticketId === ticketId));
    },
    async sendInvoice(req, actorId) {
      await tick();
      if (!opts.ready) throw new EmailNotReadyError();
      outbox.push(structuredClone(req));
      return logInvoice({ ...invoiceRow(req), method: "sent", sentBy: actorId });
    },
    async logInvoiceManual(req, actorId) {
      await tick();
      return logInvoice({ ...invoiceRow(req), method: "manual", sentBy: actorId });
    },
    async invoiceEmails(invoiceId) {
      await tick();
      return structuredClone(invoiceMails.filter((m) => m.invoiceId === invoiceId));
    },
    async sendReview(req, actorId) {
      await tick();
      if (!opts.ready) throw new EmailNotReadyError();
      if (req.auto && reviews.some((r) => r.ticketId === req.ticketId)) throw new AlreadyAskedError();
      const row = await logReview({ ticketId: req.ticketId, to: req.to.trim(), subject: req.subject, auto: req.auto, method: "sent", sentBy: actorId });
      outbox.push(structuredClone(req));
      return row;
    },
    async logReviewManual(req, actorId) {
      await tick();
      return logReview({ ticketId: req.ticketId, to: req.to.trim(), subject: req.subject, auto: false, method: "manual", sentBy: actorId });
    },
    async reviewRequests(ticketId) {
      await tick();
      return structuredClone(reviews.filter((r) => r.ticketId === ticketId));
    },
  };
  return { backend, sent, visits, invoiceMails, reviews, outbox };
}

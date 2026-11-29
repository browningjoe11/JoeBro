import {
  checkTemplate,
  DEFAULT_ESTIMATE_BODY,
  DEFAULT_ESTIMATE_SUBJECT,
  DEFAULT_VISIT_BODY,
  DEFAULT_VISIT_SUBJECT,
  EmailNotReadyError,
  isEmail,
  type EmailBackend,
  type EmailTemplate,
  type SentEmail,
  type SentVisitEmail,
} from "./types";

export interface MemoryEmailOptions {
  /** Pretend the email service is set up (tests); preview mode leaves it off. */
  ready?: boolean;
  templates?: EmailTemplate[];
  /** Called after each logged email, so preview tickets can show it on their timeline. */
  onLogged?: (e: SentEmail) => void | Promise<void>;
  /** Called after each logged site visit confirmation (S9). */
  onVisitLogged?: (e: SentVisitEmail) => void | Promise<void>;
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

/** Templates and sent emails kept in memory for preview mode and tests. Same rules as the database. */
export function memoryEmail(opts: MemoryEmailOptions = {}) {
  let templates: EmailTemplate[] = structuredClone(opts.templates ?? [DEFAULT_TEMPLATE, DEFAULT_VISIT_TEMPLATE]);
  const sent: SentEmail[] = [];
  const visits: SentVisitEmail[] = [];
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
  };
  return { backend, sent, visits, outbox };
}

/**
 * Filling in estimate emails (S6): picks the template for the job, fills its
 * {{merge_fields}} from the ticket and the saved estimate version, and turns the
 * edited text into email-safe HTML with the sender's signature.
 */
import type { EstimateDocument } from "../estimate/document";
import type { CompanySettings } from "../settings/types";
import { MERGE_FIELDS, type EmailTemplate, type InvoiceMergeValues, type ReminderMergeValues, type ReviewMergeValues, type MergeField, type MergeKey, type MergeValues, type TemplateKind, type VisitMergeValues } from "./types";

/** The active template of this kind for this trade, else the kind's main (default) one. */
export function pickTemplate(templates: EmailTemplate[], trade: string | null | undefined, kind: TemplateKind = "estimate"): EmailTemplate | null {
  const live = templates.filter((t) => t.active && (t.kind ?? "estimate") === kind);
  const t = (trade ?? "").trim().toLowerCase();
  return (t && live.find((x) => (x.trade ?? "").trim().toLowerCase() === t)) || live.find((x) => x.isDefault) || live[0] || null;
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const longDate = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" });

/** "Dana Whitfield" → "Dana"; "Dana & Lee Whitfield" → "Dana & Lee". */
export function firstNameOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 2) return parts[0] ?? "";
  const amp = parts.findIndex((p) => p === "&" || p.toLowerCase() === "and");
  return amp === 1 && parts.length > 3 ? parts.slice(0, 3).join(" ") : parts[0];
}

export interface MergeSource {
  doc: EstimateDocument;
  ticket: { customer: string; site: string; scope: string };
  sender: { name: string };
  company: Pick<CompanySettings, "name" | "phone">;
  /** The customer's private signing link (S7), when one was made. */
  signingLink?: string;
}

/** Every merge field's value for one customer and estimate. Blank when the app doesn't know it. */
export function mergeValues({ doc, ticket, sender, company, signingLink }: MergeSource): MergeValues {
  const scope = doc.scope.length ? doc.scope.join("\n") : ticket.scope.trim() || doc.title;
  return {
    customer_first_name: firstNameOf(ticket.customer),
    customer_name: ticket.customer.trim(),
    property: ticket.site.trim(),
    estimate_title: doc.title,
    scope,
    total: money.format(doc.total),
    valid_until: longDate.format(new Date(doc.validUntil)),
    estimate_number: doc.number,
    sender_first_name: firstNameOf(sender.name),
    sender_name: sender.name.trim(),
    company_name: company.name.trim(),
    company_phone: company.phone.trim(),
    signing_link: signingLink?.trim() ?? "",
  };
}

/** Sample values for the template preview in Settings. */
export const SAMPLE_VALUES = Object.fromEntries(MERGE_FIELDS.map((f) => [f.key, f.sample])) as MergeValues;

/** Sample values for any list of merge fields. */
export const samplesFor = (fields: readonly MergeField[]): Record<string, string> => Object.fromEntries(fields.map((f) => [f.key, f.sample]));

const longDay = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" });
const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

/** "Tuesday, December 2" (the year is added when it isn't this year's). */
export function visitDateText(start: Date, now: Date = new Date()): string {
  const day = longDay.format(start);
  return start.getFullYear() === now.getFullYear() ? day : `${day}, ${start.getFullYear()}`;
}

/** "9:00 AM to 10:00 AM". */
export const visitTimeText = (start: Date, end: Date) => `${clock.format(start)} to ${clock.format(end)}`;

export interface VisitMergeSource {
  ticket: { customer: string; site: string; title: string };
  visit: { start: string; end: string; visitorName: string };
  sender: { name: string };
  company: Pick<CompanySettings, "name" | "phone">;
  now?: Date;
}

/** Every merge field's value for a site visit confirmation. */
export function visitMergeValues({ ticket, visit, sender, company, now }: VisitMergeSource): VisitMergeValues {
  const start = new Date(visit.start);
  const end = new Date(visit.end);
  return {
    customer_first_name: firstNameOf(ticket.customer),
    customer_name: ticket.customer.trim(),
    property: ticket.site.trim(),
    job_title: ticket.title.trim(),
    visit_date: visitDateText(start, now),
    visit_time: visitTimeText(start, end),
    visitor_name: (visit.visitorName || sender.name).trim(),
    sender_first_name: firstNameOf(sender.name),
    sender_name: sender.name.trim(),
    company_name: company.name.trim(),
    company_phone: company.phone.trim(),
  };
}

export interface InvoiceMergeSource {
  invoice: {
    number: number;
    title: string;
    /** The "work done" paragraphs printed on the invoice (one per line). */
    notes: string;
    total: number;
    /** Total less payments so far. */
    balance: number;
    /** YYYY-MM-DD */
    dueOn: string;
  };
  ticket: { customer: string; site: string; scope: string };
  sender: { name: string };
  company: Pick<CompanySettings, "name" | "phone">;
}

/** "2026-12-13" → "December 13, 2026" (read as a calendar day, never shifted by time zone). */
export function longDayOf(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return y && m && d ? longDate.format(new Date(y, m - 1, d)) : "";
}

/** Every merge field's value for an invoice email (I2): personal to the customer and the work done. */
export function invoiceMergeValues({ invoice, ticket, sender, company }: InvoiceMergeSource): InvoiceMergeValues {
  const lines = invoice.notes
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    customer_first_name: firstNameOf(ticket.customer),
    customer_name: ticket.customer.trim(),
    property: ticket.site.trim(),
    job_title: invoice.title.trim(),
    work_done: lines.length ? lines.join("\n") : ticket.scope.trim() || invoice.title.trim(),
    invoice_number: String(invoice.number),
    invoice_total: money.format(invoice.total),
    amount_due: money.format(invoice.balance),
    due_date: longDayOf(invoice.dueOn),
    sender_first_name: firstNameOf(sender.name),
    sender_name: sender.name.trim(),
    company_name: company.name.trim(),
    company_phone: company.phone.trim(),
  };
}

/** Whole days from the due date to today (both YYYY-MM-DD); negative before it's due. */
export function daysPastDue(dueOn: string, today: string): number {
  const day = (d: string) => {
    const [y, m, dd] = d.split("-").map(Number);
    return Date.UTC(y, m - 1, dd) / 86_400_000;
  };
  const n = Math.round(day(today) - day(dueOn));
  return Number.isFinite(n) ? n : 0;
}

/** "was due on December 13, 2026, 12 days ago", "is due today", "is due on December 13, 2026". */
export function dueStatus(dueOn: string, today: string): string {
  const late = daysPastDue(dueOn, today);
  if (late > 0) return `was due on ${longDayOf(dueOn)}, ${late === 1 ? "1 day" : `${late} days`} ago`;
  if (late === 0) return "is due today";
  return `is due on ${longDayOf(dueOn)}`;
}

export interface ReviewMergeSource {
  ticket: { customer: string; site: string; title: string };
  sender: { name: string };
  company: Pick<CompanySettings, "name" | "phone" | "googleReviewUrl">;
}

/** Every merge field's value for a Google review request (I5). */
export function reviewMergeValues({ ticket, sender, company }: ReviewMergeSource): ReviewMergeValues {
  return {
    customer_first_name: firstNameOf(ticket.customer),
    customer_name: ticket.customer.trim(),
    property: ticket.site.trim(),
    job_title: ticket.title.trim(),
    review_link: company.googleReviewUrl.trim(),
    sender_first_name: firstNameOf(sender.name),
    sender_name: sender.name.trim(),
    company_name: company.name.trim(),
    company_phone: company.phone.trim(),
  };
}

/** Every merge field's value for a payment reminder (I3): the invoice's, plus how late it is today. */
export function reminderMergeValues(source: InvoiceMergeSource & { today: string }): ReminderMergeValues {
  return {
    ...invoiceMergeValues(source),
    due_status: dueStatus(source.invoice.dueOn, source.today),
    days_past_due: String(Math.max(0, daysPastDue(source.invoice.dueOn, source.today))),
  };
}

const FIELD = /\{\{\s*([a-z_]+)\s*\}\}/g;

export interface Filled<K extends string = MergeKey> {
  text: string;
  /** Fields the template uses that came out blank (worth a look before sending). */
  blank: K[];
  /** {{names}} that aren't merge fields, left as typed. */
  unknown: string[];
}

/**
 * Replaces {{field}} with its value. Unknown names are left as typed so they're easy to spot.
 * `fields` is the kind's merge field list (estimate fields by default).
 */
export function fillTemplate<K extends string = MergeKey>(text: string, values: Record<K, string>, fields: readonly MergeField[] = MERGE_FIELDS): Filled<K> {
  const known = new Set<string>(fields.map((f) => f.key));
  const blank = new Set<K>();
  const unknown = new Set<string>();
  const out = text.replace(FIELD, (whole, key: string) => {
    if (!known.has(key)) {
      unknown.add(key);
      return whole;
    }
    const v = values[key as K] ?? "";
    if (!v.trim()) blank.add(key as K);
    return v;
  });
  return { text: out, blank: [...blank], unknown: [...unknown] };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Mail apps ignore stylesheets and CSS variables, so the email uses inline literal colors
// (the light-theme --ink value, as in the signature renderer).
const INK = "#1b2826";
const FONT = "Arial, Helvetica, sans-serif";

/** Paragraphs split on blank lines; single line breaks kept. */
export function paragraphsOf(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** The email as HTML: the edited text, then the signature. */
export function renderEmailHtml(body: string, signatureHtml: string | null): string {
  const paras = paragraphsOf(body)
    .map((p) => `<p style="margin:0 0 14px 0;font-family:${FONT};font-size:15px;line-height:22px;color:${INK};">${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
  const sig = signatureHtml ? `<div style="margin-top:18px;">${signatureHtml}</div>` : "";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:16px;"><div style="max-width:600px;">${paras}${sig}</div></body></html>`;
}

/** The plain text version: the edited text, then the signature after the usual "-- " line. */
export function renderEmailText(body: string, signatureText: string | null): string {
  const main = paragraphsOf(body).join("\n\n");
  return signatureText ? `${main}\n\n-- \n${signatureText}\n` : `${main}\n`;
}

/** mailto: link for the person's own email app (no attachment possible; they attach the downloaded PDF). */
export function mailtoHref(to: string, subject: string, text: string): string {
  return `mailto:${encodeURIComponent(to.trim())}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
}

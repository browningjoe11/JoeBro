/** Email templates and estimate emails (S6). */

/** What an email template is for. Each kind has its own main template and merge fields. */
export type TemplateKind = "estimate" | "site_visit" | "day_notice";

export const TEMPLATE_KIND_LABELS: Record<TemplateKind, string> = {
  estimate: "Estimate",
  site_visit: "Site visit confirmation",
  day_notice: "Day notice",
};

/** One editable email template (table email_templates). */
export interface EmailTemplate {
  id: string;
  kind: TemplateKind;
  name: string;
  /** Used for tickets of this trade; null means any job. */
  trade: string | null;
  subject: string;
  /** Plain text, one paragraph per blank line, with {{merge_fields}}. */
  body: string;
  /** The template used when no trade template matches. Exactly one per kind. */
  isDefault: boolean;
  active: boolean;
}

export type TemplateInput = Omit<EmailTemplate, "id"> & { id?: string };

/** What the person fills in on the merge-field list, in the order they're shown. */
export const MERGE_FIELDS = [
  { key: "customer_first_name", label: "Customer's first name", sample: "Dana" },
  { key: "customer_name", label: "Customer's full name", sample: "Dana Whitfield" },
  { key: "property", label: "Job site address", sample: "118 Fox Hall Dr, Dover" },
  { key: "estimate_title", label: "Estimate name", sample: "Deck rebuild" },
  { key: "scope", label: "Scope of work (from the estimate's customer notes)", sample: "Tear out the old deck boards and rebuild the 12×16 deck with composite boards on new joists." },
  { key: "total", label: "Estimate total", sample: "$12,480.00" },
  { key: "valid_until", label: "Date the price holds until", sample: "December 28, 2026" },
  { key: "estimate_number", label: "Estimate number", sample: "1004-2" },
  { key: "sender_first_name", label: "Your first name", sample: "Joe" },
  { key: "sender_name", label: "Your full name", sample: "Joe Browning" },
  { key: "company_name", label: "Company name", sample: "Joebros Contracting Services" },
  { key: "company_phone", label: "Company phone", sample: "(302) 555-0100" },
  { key: "signing_link", label: "Link for the customer to review and sign online", sample: "https://joebro-8dc.pages.dev/sign/3f9c…" },
] as const;

/** Merge fields for site visit confirmations (S9). */
export const VISIT_MERGE_FIELDS = [
  { key: "customer_first_name", label: "Customer's first name", sample: "Dana" },
  { key: "customer_name", label: "Customer's full name", sample: "Dana Whitfield" },
  { key: "property", label: "Job site address", sample: "118 Fox Hall Dr, Dover" },
  { key: "job_title", label: "Job name (the ticket title)", sample: "Deck rebuild" },
  { key: "visit_date", label: "Visit date", sample: "Tuesday, December 2" },
  { key: "visit_time", label: "Visit time", sample: "9:00 AM to 10:00 AM" },
  { key: "visitor_name", label: "Who is coming", sample: "Joe Browning" },
  { key: "sender_first_name", label: "Your first name", sample: "Joe" },
  { key: "sender_name", label: "Your full name", sample: "Joe Browning" },
  { key: "company_name", label: "Company name", sample: "Joebros Contracting Services" },
  { key: "company_phone", label: "Company phone", sample: "(302) 555-0100" },
] as const;

export interface MergeField {
  key: string;
  label: string;
  sample: string;
}

/** The merge fields a template of this kind can use. */
/** The fields a day notice (O5) template can use, in the order they're listed. */
export const DAY_NOTICE_FIELDS = [
  { key: "customer_first_name", label: "Customer's first name", sample: "Dana" },
  { key: "customer_name", label: "Customer's full name", sample: "Dana Whitfield" },
  { key: "property", label: "Job site address", sample: "118 Fox Hall Dr, Dover" },
  { key: "job_title", label: "Job name (from the ticket)", sample: "Deck rebuild" },
  { key: "day", label: "The day, e.g. Tuesday, December 1", sample: "Tuesday, December 1" },
  { key: "arrival_window", label: "Arrival window, e.g. between 8 and 10 AM", sample: "between 8 and 10 AM" },
  { key: "crew_name", label: "Crew name", sample: "Crew A" },
  { key: "sender_first_name", label: "Your first name", sample: "Joe" },
  { key: "sender_name", label: "Your full name", sample: "Joe Browning" },
  { key: "company_name", label: "Company name", sample: "Joebros Contracting Services" },
  { key: "company_phone", label: "Company phone", sample: "(302) 555-0100" },
] as const;

export function mergeFieldsFor(kind: TemplateKind): readonly MergeField[] {
  return kind === "site_visit" ? VISIT_MERGE_FIELDS : kind === "day_notice" ? DAY_NOTICE_FIELDS : MERGE_FIELDS;
}

export type MergeKey = (typeof MERGE_FIELDS)[number]["key"];
export type MergeValues = Record<MergeKey, string>;
export type VisitMergeKey = (typeof VISIT_MERGE_FIELDS)[number]["key"];
export type VisitMergeValues = Record<VisitMergeKey, string>;

/** A filled-in email, ready to review and send. */
export interface EstimateEmail {
  to: string;
  /** Copy to the sender (blind copy, so the customer doesn't see it). */
  copyMe: boolean;
  subject: string;
  /** Plain text the person edited; the signature is added when it's sent. */
  body: string;
}

/** Everything a send needs. The PDF is attached as base64. */
export interface SendEstimateRequest extends EstimateEmail {
  ticketId: string;
  estimateId: string;
  version: number;
  total: number;
  html: string;
  text: string;
  /** Where replies go: the sender's signature email or login email. */
  replyTo: string | null;
  fromName: string;
  /** The sender's own address for the copy, when copyMe is on. */
  senderEmail: string | null;
  pdf: { filename: string; base64: string } | null;
}

/** One line of the email log (table estimate_emails). */
export interface SentEmail {
  id: string;
  ticketId: string;
  estimateId: string;
  version: number;
  to: string;
  subject: string;
  total: number;
  /** sent: through the app. manual: sent from the person's own email app and marked here. */
  method: "sent" | "manual";
  sentBy: string | null;
  sentAt: string;
}

export interface EmailStatus {
  /** True once the sender has connected their Gmail, or the shared Resend address is set up. */
  ready: boolean;
  /** Plain words on what's missing, when not ready. */
  reason?: string;
  /** How it goes out when ready: the sender's own connected Gmail, or the shared company address (Resend). */
  via?: "gmail" | "resend";
  /** The address customers see it from. */
  from?: string;
}

/** Thrown by sendEstimate when the email service isn't set up, so the screen can offer the manual route. */
export class EmailNotReadyError extends Error {
  constructor(message = "Sending from the app isn't switched on yet.") {
    super(message);
    this.name = "EmailNotReadyError";
  }
}

/** A site visit confirmation, ready to send (S9). */
export interface SendVisitRequest {
  ticketId: string;
  /** The site visit booking (calendar_events.id). */
  eventId: string;
  /** When the visit starts, as booked when the email went out. */
  visitStart: string;
  visitEnd: string;
  to: string;
  copyMe: boolean;
  subject: string;
  body: string;
  html: string;
  text: string;
  replyTo: string | null;
  fromName: string;
  senderEmail: string | null;
  /** Calendar invite (.ics) the customer can add to their own calendar. */
  ics: { filename: string; base64: string } | null;
}

/** One line of the site visit email log (table visit_emails). */
export interface SentVisitEmail {
  id: string;
  ticketId: string;
  eventId: string | null;
  visitStart: string;
  to: string;
  subject: string;
  method: "sent" | "manual";
  sentBy: string | null;
  sentAt: string;
}

/** Where templates and the email log live, and how emails go out. */
export interface EmailBackend {
  templates(): Promise<EmailTemplate[]>;
  saveTemplate(t: TemplateInput): Promise<EmailTemplate>;
  /** Whether the send service for this kind of email (estimate by default) is deployed and set up. */
  status(kind?: TemplateKind): Promise<EmailStatus>;
  /** Sends through the email service and logs it. Throws EmailNotReadyError when the service isn't set up. */
  sendEstimate(req: SendEstimateRequest, actorId: string | null): Promise<SentEmail>;
  /** Logs an email the person sent from their own email app. */
  logManual(req: Pick<SendEstimateRequest, "ticketId" | "estimateId" | "version" | "total" | "to" | "subject" | "body">, actorId: string | null): Promise<SentEmail>;
  /** Newest first. */
  sent(opts: { estimateId?: string; ticketId?: string }): Promise<SentEmail[]>;
  /** Sends a site visit confirmation and logs it. Throws EmailNotReadyError when the service isn't set up. */
  sendVisit(req: SendVisitRequest, actorId: string | null): Promise<SentVisitEmail>;
  /** Logs a site visit confirmation the person sent from their own email app. */
  logVisitManual(req: Pick<SendVisitRequest, "ticketId" | "eventId" | "visitStart" | "to" | "subject" | "body">, actorId: string | null): Promise<SentVisitEmail>;
  /** Site visit confirmations on a ticket, newest first. */
  visitEmails(ticketId: string): Promise<SentVisitEmail[]>;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const isEmail = (s: string) => EMAIL.test(s.trim());

/** Problems that stop a template being saved. Mirrors the table checks. */
export function checkTemplate(t: TemplateInput): string | null {
  if (!t.name.trim()) return "Give the template a name.";
  if (!t.subject.trim()) return "Write a subject line.";
  if (!t.body.trim()) return "Write the email.";
  if (t.subject.length > 200) return "Keep the subject under 200 characters.";
  if (t.isDefault && !t.active) return "The main template can't be switched off.";
  if (t.isDefault && t.trade) return "The main template is for any job; make a separate one for a trade.";
  return null;
}

/** Same wording as the default row in migration 20261128220000. */
export const DEFAULT_ESTIMATE_SUBJECT = "Your {{estimate_title}} estimate from {{company_name}}";
export const DEFAULT_ESTIMATE_BODY = [
  "Hi {{customer_first_name}},",
  "Thank you for having us out to {{property}}. Your estimate for the {{estimate_title}} is attached as a PDF.",
  "Here is the work we'd do:\n{{scope}}",
  "The total comes to {{total}}, and this price holds until {{valid_until}}.",
  "If you have questions or want to change anything, just reply to this email or call us at {{company_phone}}. When you're ready to go ahead, you can review and sign the estimate online here: {{signing_link}}",
  "Once it's signed we'll get you on the schedule.",
  "Thank you,\n{{sender_first_name}}",
].join("\n\n");

/** Same wording as the site visit row in migration 20261129071500. */
export const DEFAULT_VISIT_SUBJECT = "Your site visit with {{company_name}} on {{visit_date}}";
export const DEFAULT_VISIT_BODY = [
  "Hi {{customer_first_name}},",
  "Thanks for reaching out about the {{job_title}}. This confirms our visit to {{property}} on {{visit_date}}, {{visit_time}}.",
  "{{visitor_name}} will come by to look over the work, take measurements and answer your questions. It usually takes under an hour. After the visit we'll put together your estimate.",
  "If that time no longer works, just reply to this email or call us at {{company_phone}} and we'll find another one.",
  "Thank you,\n{{sender_first_name}}",
].join("\n\n");

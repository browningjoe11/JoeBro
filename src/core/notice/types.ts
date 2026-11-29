/** Day notices (O5): each booked customer's arrival window for a day, emailed with one button. */
import type { EmailStatus, EmailTemplate } from "../email/types";

/** The fields a day notice template can use, in the order they're listed. */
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

export type NoticeKey = (typeof DAY_NOTICE_FIELDS)[number]["key"];
export type NoticeValues = Record<NoticeKey, string>;

export const NOTICE_SAMPLE_VALUES = Object.fromEntries(DAY_NOTICE_FIELDS.map((f) => [f.key, f.sample])) as NoticeValues;

/** Same wording as the day_notice row in migration 20261129074500. */
export const DEFAULT_DAY_NOTICE_TEMPLATE: EmailTemplate = {
  id: "tpl-day-notice",
  kind: "day_notice",
  name: "Day notice (any job)",
  trade: null,
  subject: "Your {{company_name}} crew arrives {{day}}, {{arrival_window}}",
  body: [
    "Hi {{customer_first_name}},",
    "This is a note to let you know our crew is scheduled for your {{job_title}} at {{property}} on {{day}}.",
    "We expect to arrive {{arrival_window}}. If anything changes on our end, we'll let you know.",
    "If this day no longer works for you, just reply to this email or call us at {{company_phone}}.",
    "Thank you,\n{{sender_first_name}}\n{{company_name}}",
  ].join("\n\n"),
  isDefault: true,
  active: true,
};

/** One customer's notice, ready to send or log. */
export interface NoticeMessage {
  /** The booking the window belongs to (the first one, when a job has several that day). */
  eventId: string;
  ticketId: string;
  /** "YYYY-MM-DD" */
  noticeDate: string;
  /** ISO */
  arrivalStart: string;
  arrivalEnd: string;
  to: string;
  subject: string;
  /** Plain text as filled in; the signature is added in html/text. */
  body: string;
}

export interface SendNoticesRequest {
  notices: (NoticeMessage & { html: string; text: string })[];
  /** Where replies go: the sender's signature email or login email. */
  replyTo: string | null;
  fromName: string;
}

/** One line of the log (table day_notices). */
export interface SentNotice {
  id: string;
  eventId: string | null;
  ticketId: string;
  noticeDate: string;
  arrivalStart: string;
  arrivalEnd: string;
  to: string;
  subject: string;
  method: "sent" | "manual";
  sentBy: string | null;
  sentAt: string;
}

export interface SendResult {
  /** The notices that went out and were logged. */
  sent: SentNotice[];
  /** Set when some didn't go, or went but couldn't be logged. */
  warning?: string;
}

/** Where day notices are sent and logged. */
export interface NoticeBackend {
  /** Whether the email service is set up (same service and settings as estimate emails). */
  status(): Promise<EmailStatus>;
  /** Sends every notice through the email service and logs each. Throws EmailNotReadyError when it isn't set up. */
  send(req: SendNoticesRequest, actorId: string | null): Promise<SendResult>;
  /** Logs notices the person sent from their own email app. */
  logManual(notices: NoticeMessage[], actorId: string | null): Promise<SentNotice[]>;
  /** Notices logged for this day ("YYYY-MM-DD"), newest first. */
  forDay(dateKey: string): Promise<SentNotice[]>;
}

/**
 * Pure rules for day notices (O5): which customers hear from us for a day, the
 * window each is promised, and the filled-in message.
 */
import { sameDay, type CalendarEvent } from "../calendar";
import { fillTemplate, firstNameOf } from "../email/compose";
import type { EmailTemplate } from "../email/types";
import { arrivalWindow, formatWindow } from "../route/plan";
import type { CompanySettings } from "../settings/types";
import type { Ticket } from "../tickets";
import { DAY_NOTICE_FIELDS, type NoticeKey, type NoticeValues, type SentNotice } from "./types";

/** One job on the day: a ticket's bookings that day, with the window its customer is given. */
export interface NoticeStop {
  ticketId: string;
  ticketNumber: number | null;
  /** The first booking that day; its crew and window are the ones in the notice. */
  event: CalendarEvent;
  /** Every booking of this ticket that day (all are confirmed once the notice goes). */
  eventIds: string[];
  crewId: string | null;
  start: Date;
  end: Date;
  /** True when the day wasn't optimized, so the window is worked out from the booking's start time. */
  estimated: boolean;
  /** True while any of the bookings is still soft. */
  tentative: boolean;
}

/** Bookings that get a notice: jobs and site visits on a ticket that start on the day. */
export function noticeEvents(events: readonly CalendarEvent[], day: Date): CalendarEvent[] {
  return events.filter((e) => e.ticketId && e.kind !== "other" && sameDay(new Date(e.start), day));
}

/**
 * One stop per ticket booked on the day, in order of arrival. The window is the
 * one route planning (O4) saved on the booking; a booking without one gets the
 * same kind of window from its start time and its place in the crew's day.
 */
export function noticeStops(events: readonly CalendarEvent[], day: Date): NoticeStop[] {
  const list = noticeEvents(events, day).sort((a, b) => a.start.localeCompare(b.start));
  // Place in the crew's day (by start time), for windows that have to be worked out.
  const seen = new Map<string, number>();
  const place = new Map<string, number>();
  for (const e of list) {
    const k = e.crewId ?? `none:${e.id}`;
    const n = seen.get(k) ?? 0;
    place.set(e.id, n);
    seen.set(k, n + 1);
  }
  const byTicket = new Map<string, CalendarEvent[]>();
  for (const e of list) byTicket.set(e.ticketId!, [...(byTicket.get(e.ticketId!) ?? []), e]);
  const stops = [...byTicket.entries()].map(([ticketId, own]): NoticeStop => {
    const event = own.find((e) => e.arrivalStart && e.arrivalEnd) ?? own[0];
    const saved = event.arrivalStart && event.arrivalEnd ? { start: new Date(event.arrivalStart), end: new Date(event.arrivalEnd) } : null;
    const win = saved ?? arrivalWindow(new Date(event.start), place.get(event.id) ?? 0);
    return {
      ticketId,
      ticketNumber: event.ticketNumber,
      event,
      eventIds: own.map((e) => e.id),
      crewId: event.crewId,
      start: win.start,
      end: win.end,
      estimated: !saved,
      tentative: own.some((e) => e.status === "tentative"),
    };
  });
  return stops.sort((a, b) => a.start.getTime() - b.start.getTime() || (a.ticketNumber ?? 0) - (b.ticketNumber ?? 0));
}

/** "8 – 10 AM" → "between 8 and 10 AM"; "11 AM – 1 PM" → "between 11 AM and 1 PM". */
export function windowWords(start: Date, end: Date): string {
  return `between ${formatWindow(start, end).replace(" – ", " and ")}`;
}

const DAY = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" });
/** "Tuesday, December 1" */
export const dayWords = (d: Date) => DAY.format(d);

export type NoticeTicket = Pick<Ticket, "id" | "number" | "title" | "customer" | "email" | "site" | "stage" | "trade">;

export interface NoticeSource {
  stop: Pick<NoticeStop, "start" | "end">;
  ticket: Pick<NoticeTicket, "customer" | "site" | "title">;
  day: Date;
  crewName: string;
  sender: { name: string };
  company: Pick<CompanySettings, "name" | "phone">;
}

export function noticeValues({ stop, ticket, day, crewName, sender, company }: NoticeSource): NoticeValues {
  return {
    customer_first_name: firstNameOf(ticket.customer),
    customer_name: ticket.customer.trim(),
    property: ticket.site.trim(),
    job_title: ticket.title.trim(),
    day: dayWords(day),
    arrival_window: windowWords(stop.start, stop.end),
    crew_name: crewName.trim(),
    sender_first_name: firstNameOf(sender.name),
    sender_name: sender.name.trim(),
    company_name: company.name.trim(),
    company_phone: company.phone.trim(),
  };
}

export interface FilledNotice {
  subject: string;
  body: string;
  /** Fields that came out blank, worth a look before sending. */
  blank: NoticeKey[];
  unknown: string[];
}

/** The template filled in for one customer. */
export function fillNotice(template: Pick<EmailTemplate, "subject" | "body">, values: NoticeValues): FilledNotice {
  const s = fillTemplate(template.subject, values, DAY_NOTICE_FIELDS);
  const b = fillTemplate(template.body, values, DAY_NOTICE_FIELDS);
  return {
    subject: s.text.replace(/[\r\n]+/g, " ").trim(),
    body: b.text,
    blank: [...new Set([...s.blank, ...b.blank])],
    unknown: [...new Set([...s.unknown, ...b.unknown])],
  };
}

export interface NoticeState {
  /** The latest notice logged for this job on this day. */
  last: SentNotice | null;
  /** True when the window has changed since that notice went. */
  changed: boolean;
}

/** Whether this job's customer already has a notice for the day, and whether it still holds. */
export function noticeState(stop: Pick<NoticeStop, "ticketId" | "start" | "end">, log: readonly SentNotice[]): NoticeState {
  const last = log.filter((n) => n.ticketId === stop.ticketId).sort((a, b) => b.sentAt.localeCompare(a.sentAt))[0] ?? null;
  const changed = !!last && (new Date(last.arrivalStart).getTime() !== stop.start.getTime() || new Date(last.arrivalEnd).getTime() !== stop.end.getTime());
  return { last, changed };
}

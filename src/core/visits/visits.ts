/**
 * Pre-estimate site visits (S9): pure rules for booking a visit from a ticket
 * onto the shared calendar and confirming it with the customer.
 */
import type { CalendarEvent, NewCalendarEvent } from "../calendar/types";
import type { Role } from "../modules";
import type { Stage } from "../tickets/stages";

/** Roles that book site visits. Mirrors the calendar_events insert policy. */
export const VISIT_BOOKER_ROLES: readonly Role[] = ["admin", "sales", "operations"];

/** Ticket stages a site visit is booked from (before the estimate goes out). */
export const VISIT_STAGES: readonly Stage[] = ["lead", "site_visit", "estimating"];

/** Lengths offered when booking, in minutes. */
export const VISIT_LENGTHS = [30, 45, 60, 90, 120] as const;
export const DEFAULT_VISIT_MINUTES = 60;

export const lengthLabel = (m: number) => (m < 60 ? `${m} minutes` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${Math.floor(m / 60)} h ${m % 60} min`);

/** The ticket's site visit bookings, soonest first. */
export function ticketVisits(events: readonly CalendarEvent[], ticketId: string): CalendarEvent[] {
  return events.filter((e) => e.kind === "site_visit" && e.ticketId === ticketId).sort((a, b) => a.start.localeCompare(b.start));
}

/** Visits that haven't ended yet. */
export const upcoming = (visits: readonly CalendarEvent[], now: Date = new Date()) => visits.filter((v) => new Date(v.end) > now);

export interface VisitDraft {
  /** YYYY-MM-DD, local time. */
  date: string;
  /** HH:MM, local time. */
  time: string;
  minutes: number;
  assignedTo: string;
  notes: string;
}

/** Local date and time fields → start and end Dates. Null when the fields don't make a time. */
export function visitTimes(d: Pick<VisitDraft, "date" | "time" | "minutes">): { start: Date; end: Date } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.date);
  const t = /^(\d{1,2}):(\d{2})$/.exec(d.time);
  if (!m || !t || !(d.minutes > 0)) return null;
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(t[1]), Number(t[2]));
  if (Number.isNaN(start.getTime())) return null;
  return { start, end: new Date(start.getTime() + d.minutes * 60_000) };
}

/** What's wrong with the booking form, or null. */
export function checkVisit(d: VisitDraft, now: Date = new Date()): string | null {
  const times = visitTimes(d);
  if (!times) return "Pick a date and a start time.";
  if (times.end <= now) return "That time has already passed. Pick a time that's still ahead.";
  return null;
}

/** The calendar booking for a visit: a confirmed site_visit linked to the ticket. */
export function visitEvent(d: VisitDraft, ticket: { id: string; customer: string }): NewCalendarEvent {
  const times = visitTimes(d);
  if (!times) throw new Error("Pick a date and a start time.");
  return {
    kind: "site_visit",
    status: "confirmed",
    title: `Site visit: ${ticket.customer.trim() || "customer"}`,
    start: times.start.toISOString(),
    end: times.end.toISOString(),
    ticketId: ticket.id,
    assignedTo: d.assignedTo || null,
    crewId: null,
    color: null,
    notes: d.notes.trim(),
  };
}

/** True when booking a visit should move the ticket on to Site visit (only from Lead). */
export const movesToSiteVisit = (stage: Stage) => stage === "lead";

/** Next weekday at 9:00 as the form's starting value. */
export function defaultVisitDraft(now: Date = new Date(), assignedTo = ""): VisitDraft {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: "09:00", minutes: DEFAULT_VISIT_MINUTES, assignedTo, notes: "" };
}

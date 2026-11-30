import type { TicketEvent } from "../tickets/types";

/**
 * L3 activity log rules: the filter groups shown to people, which group each
 * timeline entry falls in, and the filters (who, what, when). Pure functions, so
 * the ticket page, the customer page and the Activity log page all filter alike.
 */

export type ActivityType = "stage" | "edits" | "customer" | "notes" | "contact" | "email" | "estimate" | "schedule" | "onsite" | "review" | "billing";

export const ACTIVITY_TYPES: { id: ActivityType; label: string }[] = [
  { id: "contact", label: "Calls, texts and visits" },
  { id: "notes", label: "Notes" },
  { id: "email", label: "Emails sent" },
  { id: "stage", label: "Stage moves" },
  { id: "edits", label: "Job detail edits" },
  { id: "customer", label: "Customer detail edits" },
  { id: "estimate", label: "Estimates and signing" },
  { id: "schedule", label: "Scheduling" },
  { id: "onsite", label: "Onsite work and photos" },
  { id: "review", label: "Review" },
  { id: "billing", label: "Invoices and payments" },
];

export function activityType(e: Pick<TicketEvent, "kind" | "data">): ActivityType {
  switch (e.kind) {
    case "created":
    case "stage_changed":
      return "stage";
    case "updated":
      return "edits";
    case "contact_changed":
      return "customer";
    case "note":
      return "notes";
    case "contact":
      return "contact";
    case "email":
      return "email";
    case "estimate":
    case "signed":
      return "estimate";
    case "booking":
      return "schedule";
    case "photo":
    case "upsell":
    case "completed":
      return "onsite";
    case "reviewed":
      return "review";
    case "invoice":
      return e.data.action === "emailed" || e.data.action === "reminded" ? "email" : "billing";
    default:
      return "edits";
  }
}

/** Customer contacts logged by hand. */
export type ContactMethod = "call" | "text" | "email" | "in_person" | "voicemail";
export type ContactDirection = "outgoing" | "incoming";

export const CONTACT_METHODS: { id: ContactMethod; label: string; verb: { outgoing: string; incoming: string } }[] = [
  { id: "call", label: "Phone call", verb: { outgoing: "called the customer", incoming: "took a call from the customer" } },
  { id: "voicemail", label: "Voicemail", verb: { outgoing: "left the customer a voicemail", incoming: "got a voicemail from the customer" } },
  { id: "text", label: "Text message", verb: { outgoing: "texted the customer", incoming: "got a text from the customer" } },
  { id: "email", label: "Email (outside the app)", verb: { outgoing: "emailed the customer", incoming: "got an email from the customer" } },
  { id: "in_person", label: "In person", verb: { outgoing: "met the customer in person", incoming: "met the customer in person" } },
];

export interface ContactLog {
  method: ContactMethod;
  direction: ContactDirection;
  summary: string;
  /** When it happened, if not just now (ISO time). */
  at?: string;
}

export const CONTACT_SUMMARY_MAX = 2000;

/** Problems with a contact entry, by field. Mirrors ticket_events_contact_shape. */
export function checkContactLog(c: Partial<ContactLog>, now: Date = new Date()): Partial<Record<keyof ContactLog, string>> {
  const out: Partial<Record<keyof ContactLog, string>> = {};
  if (!CONTACT_METHODS.some((m) => m.id === c.method)) out.method = "Pick how you were in touch.";
  if (c.direction !== "outgoing" && c.direction !== "incoming") out.direction = "Say who reached out.";
  const summary = (c.summary ?? "").trim();
  if (!summary) out.summary = "Write a line about what was said.";
  else if (summary.length > CONTACT_SUMMARY_MAX) out.summary = `Keep it under ${CONTACT_SUMMARY_MAX} characters.`;
  if (c.at) {
    const t = new Date(c.at);
    if (Number.isNaN(t.getTime())) out.at = "That time doesn't look right.";
    else if (t.getTime() > now.getTime() + 5 * 60_000) out.at = "That time is in the future.";
  }
  return out;
}

/** "called the customer" etc. */
export function contactVerb(data: Record<string, unknown>): string {
  const m = CONTACT_METHODS.find((x) => x.id === data.method);
  const dir = data.direction === "incoming" ? "incoming" : "outgoing";
  return m ? m.verb[dir] : "was in touch with the customer";
}

/** When an entry happened: a contact logged later carries its own time. */
export function activityTime(e: Pick<TicketEvent, "kind" | "data" | "createdAt">): string {
  if (e.kind === "contact" && typeof e.data.at === "string" && e.data.at) return e.data.at;
  return e.createdAt;
}

/** Who to filter on: anyone, one person's id, or entries nobody signed in made (the system or the customer). */
export const SYSTEM_ACTOR = "system";

export interface ActivityFilter {
  /** "" = anyone, SYSTEM_ACTOR, or a profile id. */
  actor: string;
  /** "" = every type. */
  type: ActivityType | "";
  /** Local dates, "YYYY-MM-DD", inclusive. "" = open. */
  from: string;
  to: string;
}

export const NO_FILTER: ActivityFilter = { actor: "", type: "", from: "", to: "" };

export const isFiltered = (f: ActivityFilter) => !!(f.actor || f.type || f.from || f.to);

/** "YYYY-MM-DD" of a time, in the reader's own time zone. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function matchesActivity(e: TicketEvent, f: ActivityFilter): boolean {
  if (f.actor === SYSTEM_ACTOR ? e.actorId !== null : f.actor && e.actorId !== f.actor) return false;
  if (f.type && activityType(e) !== f.type) return false;
  if (f.from || f.to) {
    const day = localDay(activityTime(e));
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
  }
  return true;
}

/** Entries that pass the filter, newest first by when they happened. */
export function filterActivity<E extends TicketEvent>(events: E[], f: ActivityFilter): E[] {
  return events.filter((e) => matchesActivity(e, f)).sort((a, b) => activityTime(b).localeCompare(activityTime(a)));
}

/** People who appear in a list of entries, for the "who" picker. */
export function actorsIn(events: TicketEvent[]): { ids: string[]; hasSystem: boolean } {
  const ids = new Set<string>();
  let hasSystem = false;
  for (const e of events) {
    if (e.actorId) ids.add(e.actorId);
    else hasSystem = true;
  }
  return { ids: [...ids], hasSystem };
}

/** Counts per type, for the picker ("Notes (3)"). */
export function countByType(events: TicketEvent[]): Partial<Record<ActivityType, number>> {
  const out: Partial<Record<ActivityType, number>> = {};
  for (const e of events) {
    const t = activityType(e);
    out[t] = (out[t] ?? 0) + 1;
  }
  return out;
}

/** Start and end (exclusive) of a range of local days, as ISO times, for asking the database. */
export function dayRange(from: string, to: string): { start: string; end: string } {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return { start: new Date(fy, fm - 1, fd).toISOString(), end: new Date(ty, tm - 1, td + 1).toISOString() };
}

/** "YYYY-MM-DD" n days before a date. */
export function daysBefore(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return localDay(new Date(y, m - 1, d - n, 12).toISOString());
}

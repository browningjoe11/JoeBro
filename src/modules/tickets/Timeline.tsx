import type { ReactNode } from "react";
import { CHANGE_LABELS } from "../../core/contacts/changes";
import { contactVerb } from "../../core/activity";
import { STAGE_LABELS, type Person, type Stage, type TicketEvent } from "../../core/tickets";
import { fromDateKey } from "../../core/calendar";
import { formatWindow } from "../../core/route/plan";
import { formatDate, formatDateTime, formatMoney } from "./format";

const CENTS = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
/** "2027-05-03" printed as that day wherever the reader is. */
const formatDay = (d: string) => formatDate(`${d.slice(0, 10)}T12:00:00`);

const NOTICE_DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });

const FIELD_LABELS: Record<string, string> = {
  title: "title",
  scope: "scope of work",
  trade: "trade",
  assigned_to: "assigned person",
  estimated_value: "value",
  property_id: "job site",
  next_action_at: "next action date",
};

interface TimelineProps<E extends TicketEvent> {
  events: E[];
  people: Map<string, Person>;
  /** Extra line under each entry, e.g. which ticket it was on (the customer page shows several tickets). */
  context?: (e: E) => ReactNode;
  empty?: string;
}

export function Timeline<E extends TicketEvent>({ events, people, context, empty = "Nothing has happened on this ticket yet." }: TimelineProps<E>) {
  if (events.length === 0) return <p className="settings-help">{empty}</p>;
  const who = (id: string | null) => (id ? (people.get(id)?.name ?? "A former team member") : "The system");

  function show(field: string, v: unknown): string {
    if (v === null || v === undefined || v === "") return "blank";
    if (field === "assigned_to") return people.get(String(v))?.name ?? "someone";
    if (field === "estimated_value") return formatMoney(Number(v));
    if (field === "next_action_at") return formatDate(String(v));
    if (field === "property_id") return "another site";
    const text = String(v);
    return text.length > 80 ? `“${text.slice(0, 77)}…”` : `“${text}”`;
  }

  function describe(e: TicketEvent): ReactNode {
    switch (e.kind) {
      case "created":
        return (
          <>
            created the ticket
            {e.toStage && (
              <>
                {" "}
                at <strong>{STAGE_LABELS[e.toStage]}</strong>
              </>
            )}
          </>
        );
      case "stage_changed":
        return (
          <>
            {e.data.override === true ? "changed the status" : "moved it"} from <strong>{STAGE_LABELS[e.fromStage as Stage]}</strong> to <strong>{STAGE_LABELS[e.toStage as Stage]}</strong>
            {e.data.override === true && " (direct change)"}
            {typeof e.data.lost_reason === "string" && e.data.lost_reason ? (
              <span className="timeline-quote">Reason: {e.data.lost_reason}</span>
            ) : (
              typeof e.data.reason === "string" && e.data.reason && <span className="timeline-quote">Reason: {e.data.reason}</span>
            )}
          </>
        );
      case "updated":
        return (
          <>
            changed{" "}
            {Object.entries(e.data as Record<string, { from: unknown; to: unknown }>).map(([field, c], i, all) => (
              <span key={field}>
                the {FIELD_LABELS[field] ?? field} from {show(field, c?.from)} to {show(field, c?.to)}
                {i < all.length - 1 ? "; " : ""}
              </span>
            ))}
          </>
        );
      case "contact_changed": {
        const changes = (e.data.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
        const whose = e.data.site ? "the job site's" : "the customer's";
        return (
          <>
            {Object.entries(changes).map(([field, c], i, all) => (
              <span key={field}>
                {field === "site_added" ? (
                  <>added a job site {show(field, c?.to)}</>
                ) : (
                  <>
                    changed {whose} {CHANGE_LABELS[field] ?? field} from {show(field, c?.from)} to {show(field, c?.to)}
                  </>
                )}
                {i < all.length - 1 ? "; " : ""}
              </span>
            ))}
          </>
        );
      }
      case "note":
        return (
          <>
            added a note
            <span className="timeline-quote">{String(e.data.text ?? "")}</span>
          </>
        );
      case "email": {
        const d0 = e.data as { to?: string; subject?: string; estimate?: string; version?: number; total?: number; method?: string; notice?: string; day?: string; arrival_start?: string; arrival_end?: string };
        if (d0.notice === "day") {
          const d = d0;
          const day = d.day ? fromDateKey(d.day) : null;
          return (
            <>
              {d.method === "manual" ? "marked as sent from their own email" : "emailed"} the day notice
              {day ? ` for ${NOTICE_DAY.format(day)}` : ""}
              {d.arrival_start && d.arrival_end ? ` (${formatWindow(new Date(d.arrival_start), new Date(d.arrival_end))})` : ""} to{" "}
              <strong>{String(d.to ?? "the customer")}</strong>
              {d.subject && <span className="timeline-quote">Subject: {d.subject}</span>}
            </>
          );
        }
        if (e.data.type === "review_request") {
          const r = e.data as { to?: string; subject?: string; auto?: boolean; method?: string };
          return (
            <>
              {r.method === "manual" ? "marked a Google review request as sent from their own email" : r.auto ? "emailed a Google review request when the job was paid" : "emailed a Google review request"} to{" "}
              <strong>{String(r.to ?? "the customer")}</strong>
              {r.subject && <span className="timeline-quote">Subject: {r.subject}</span>}
            </>
          );
        }
        if (e.data.type === "site_visit") {
          const v = e.data as { to?: string; subject?: string; visit_start?: string; method?: string };
          return (
            <>
              {v.method === "manual" ? "marked a site visit confirmation as sent from their own email" : "emailed a site visit confirmation"}
              {v.visit_start ? ` for ${formatDateTime(String(v.visit_start))}` : ""} to <strong>{String(v.to ?? "the customer")}</strong>
              {v.subject && <span className="timeline-quote">Subject: {v.subject}</span>}
            </>
          );
        }
        const d = e.data as { to?: string; subject?: string; estimate?: string; version?: number; total?: number; method?: string };
        return (
          <>
            {d.method === "manual" ? "marked as sent from their own email" : "emailed"} the estimate{d.estimate ? ` “${d.estimate}”` : ""}
            {d.version ? ` (version ${d.version}${typeof d.total === "number" ? `, ${formatMoney(Number(d.total))}` : ""})` : ""} to{" "}
            <strong>{String(d.to ?? "the customer")}</strong>
            {d.subject && <span className="timeline-quote">Subject: {d.subject}</span>}
          </>
        );
      }
      case "signed": {
        const d = e.data as { signer?: string; estimate?: string; version?: number; total?: number; ip?: string | null };
        return (
          <>
            signed the estimate{d.estimate ? ` “${d.estimate}”` : ""}
            {d.version ? ` (version ${d.version}${typeof d.total === "number" ? `, ${formatMoney(Number(d.total))}` : ""})` : ""} online as <strong>{String(d.signer ?? "")}</strong>
            {d.ip ? <span className="timeline-quote">From IP address {d.ip}</span> : null}
          </>
        );
      }
      case "upsell": {
        const d = e.data as { signer?: string; total?: number; items?: { name?: string }[] };
        const names = (d.items ?? []).map((i) => i.name).filter(Boolean);
        return (
          <>
            added work onsite{typeof d.total === "number" ? ` (${formatMoney(Number(d.total))})` : ""}, approved and signed by <strong>{String(d.signer ?? "the customer")}</strong>
            {names.length > 0 && <span className="timeline-quote">{names.join(", ")}</span>}
          </>
        );
      }
      case "completed": {
        const d = e.data as { number?: number; done?: number; total?: number; before?: number; after?: number };
        const photos = (d.before ?? 0) + (d.after ?? 0);
        return (
          <>
            marked the job complete{d.number && d.number > 1 ? ` (report ${d.number})` : ""}
            <span className="timeline-quote">
              {d.total ? `${d.done ?? 0} of ${d.total} scope items done` : "No scope items"}
              {photos ? ` · ${d.before ?? 0} before, ${d.after ?? 0} after photos` : " · no photos"}
            </span>
          </>
        );
      }
      case "reviewed": {
        const d = e.data as { decision?: string; notes?: string };
        return (
          <>
            {d.decision === "approved" ? "approved the work for invoicing" : "sent the job back to the tech"}
            {d.notes && <span className="timeline-quote">{d.notes}</span>}
          </>
        );
      }
      case "invoice": {
        const d = e.data as { action?: string; number?: number; total?: number; amount?: number; balance?: number; due_on?: string; to?: string; reason?: string; method?: string };
        const no = d.number ? ` ${d.number}` : "";
        const money = (v: unknown) => (typeof v === "number" || (typeof v === "string" && v !== "") ? CENTS.format(Number(v)) : "");
        switch (d.action) {
          case "created":
            return (
              <>
                made invoice{no}
                {money(d.total) && ` for ${money(d.total)}`}
                {d.due_on && <span className="timeline-quote">Due {formatDay(d.due_on)}</span>}
              </>
            );
          case "voided":
            return (
              <>
                voided invoice{no}
                {d.reason && <span className="timeline-quote">{d.reason}</span>}
              </>
            );
          case "due_changed":
            return (
              <>
                moved the due date of invoice{no} to {d.to ? formatDay(d.to) : "a new date"}
              </>
            );
          case "payment":
            return (
              <>
                recorded a payment of {money(d.amount)} on invoice{no}
                <span className="timeline-quote">{Number(d.balance) > 0 ? `Balance ${money(d.balance)}` : "Paid in full"}</span>
              </>
            );
          case "emailed": {
            const m = d as { amount_due?: number; due_on?: string; to?: string; subject?: string; method?: string };
            return (
              <>
                {m.method === "manual" ? `marked invoice${no} as sent from their own email` : `emailed invoice${no}`} to <strong>{String(m.to ?? "the customer")}</strong>
                <span className="timeline-quote">
                  {money(m.amount_due) ? `${money(m.amount_due)} due` : "Amount due"}
                  {m.due_on ? ` by ${formatDay(m.due_on)}` : ""}
                  {m.subject ? ` · ${m.subject}` : ""}
                </span>
              </>
            );
          }
          case "reminded": {
            const m = d as { amount_due?: number; due_on?: string; days_past_due?: number; to?: string; subject?: string; method?: string };
            const late = Number(m.days_past_due) || 0;
            return (
              <>
                {m.method === "manual" ? `marked a payment reminder for invoice${no} as sent from their own email` : `sent a payment reminder for invoice${no}`} to{" "}
                <strong>{String(m.to ?? "the customer")}</strong>
                <span className="timeline-quote">
                  {money(m.amount_due) ? `${money(m.amount_due)} owed` : "Balance owed"}
                  {late > 0 ? ` · ${late} ${late === 1 ? "day" : "days"} past due` : m.due_on ? ` · due ${formatDay(m.due_on)}` : ""}
                  {m.subject ? ` · ${m.subject}` : ""}
                </span>
              </>
            );
          }
          case "payment_removed":
            return (
              <>
                removed a payment of {money(d.amount)} from invoice{no}
              </>
            );
          default:
            return <>changed invoice{no}</>;
        }
      }
      case "contact": {
        const d = e.data as { summary?: string; at?: string };
        return (
          <>
            {contactVerb(e.data)}
            {d.at && <> on {formatDateTime(d.at)}</>}
            {d.summary && <span className="timeline-quote">{d.summary}</span>}
          </>
        );
      }
      case "estimate": {
        const d = e.data as { estimate?: string; version?: number; total?: number; label?: string };
        return (
          <>
            saved version {d.version ?? ""} of the estimate{d.estimate ? ` “${d.estimate}”` : ""}
            {d.total !== undefined && d.total !== null ? ` (${CENTS.format(Number(d.total))})` : ""}
            {d.label && <span className="timeline-quote">{d.label}</span>}
          </>
        );
      }
      case "booking": {
        const d = e.data as { action?: string; event_kind?: string; title?: string; start?: string; from_start?: string; crew?: string; status?: string };
        const what = d.event_kind === "site_visit" ? "a site visit" : d.event_kind === "job" ? "the job" : `“${d.title ?? "a booking"}”`;
        const when = d.start ? formatDateTime(d.start) : "";
        const crew = d.crew ? ` for ${d.crew}` : "";
        switch (d.action) {
          case "booked":
            return (
              <>
                booked {what}
                {crew} {when && <>on {when}</>}
                {d.status === "tentative" && " (tentative)"}
              </>
            );
          case "moved":
            return (
              <>
                moved {what}
                {crew}
                {d.from_start ? ` from ${formatDateTime(d.from_start)}` : ""} to {when}
              </>
            );
          case "confirmed":
            return (
              <>
                confirmed {what}
                {crew} {when && <>on {when}</>}
              </>
            );
          case "removed":
            return (
              <>
                removed {what}
                {crew} {when && <>that was on {when}</>}
              </>
            );
          default:
            return <>changed {what}</>;
        }
      }
      case "photo": {
        const d = e.data as { action?: string; tag?: string; caption?: string };
        return (
          <>
            {d.action === "removed" ? "removed" : "added"} {d.tag === "after" ? "an after" : d.tag === "progress" ? "a daily update" : "a before"} photo
            {d.caption && <span className="timeline-quote">{d.caption}</span>}
          </>
        );
      }
      default:
        return e.kind;
    }
  }

  return (
    <ol className="timeline" aria-label="Activity">
      {events.map((e) => (
        <li key={e.id} className={`timeline-item timeline-item--${e.kind}`}>
          <span className="timeline-dot" aria-hidden="true" />
          <div>
            <p className="timeline-text">
              <strong>{e.kind === "signed" ? "The customer" : who(e.actorId)}</strong> {describe(e)}
            </p>
            <time className="timeline-time" dateTime={e.createdAt}>
              {formatDateTime(e.createdAt)}
            </time>
            {context && <span className="timeline-context">{context(e)}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
}

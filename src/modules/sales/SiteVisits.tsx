import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toDateKey, useCalendar, type CalendarEvent } from "../../core/calendar";
import { useCurrentUser } from "../../core/currentUser";
import { useEmail, visitDateText, visitTimeText, type SentVisitEmail } from "../../core/email";
import { movesFor, useTickets, type Person, type Ticket } from "../../core/tickets";
import {
  checkVisit,
  defaultVisitDraft,
  lengthLabel,
  movesToSiteVisit,
  ticketVisits,
  upcoming,
  VISIT_BOOKER_ROLES,
  VISIT_LENGTHS,
  VISIT_STAGES,
  visitEvent,
  type VisitDraft,
} from "../../core/visits";
import { Badge, Button, Section, SelectField, Sheet, TextAreaField, TextField } from "../../ui";
import { EmailVisitSheet } from "./EmailVisitSheet";
import "./estimates.css";

interface Props {
  ticket: Ticket;
  people: Person[];
  /** The ticket screen's "Book site visit" stage button opens the booking sheet through this. */
  booking: boolean;
  onBookingChange: (open: boolean) => void;
  /** After a booking (the ticket may have moved to Site visit) or a logged confirmation. */
  onChanged: () => Promise<void>;
}

/**
 * Site visits on the ticket screen (S9): the ticket's visit bookings with whether the
 * customer was sent a confirmation, a Book site visit button, and the confirmation email.
 */
export function TicketSiteVisits({ ticket, people, booking, onBookingChange, onChanged }: Props) {
  const calendar = useCalendar();
  const email = useEmail();
  const user = useCurrentUser();
  const [visits, setVisits] = useState<CalendarEvent[] | null>(null);
  const [mails, setMails] = useState<SentVisitEmail[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<CalendarEvent | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canBook = VISIT_BOOKER_ROLES.includes(user.role);

  const load = useCallback(async () => {
    try {
      const [evs, sent] = await Promise.all([calendar.forTickets([ticket.id]), email.visitEmails(ticket.id).catch(() => [])]);
      setVisits(ticketVisits(evs, ticket.id));
      setMails(sent);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [calendar, email, ticket.id]);

  useEffect(() => {
    if (canBook) void load();
  }, [canBook, load]);

  const nameOf = useMemo(() => {
    const byId = new Map(people.map((p) => [p.id, p.name]));
    return (id: string | null) => (id ? (byId.get(id) ?? "") : "");
  }, [people]);

  if (!canBook) return null;

  /** The latest confirmation for this booking at its current time, if any. */
  const confirmationOf = (v: CalendarEvent) => mails.find((m) => m.eventId === v.id && new Date(m.visitStart).getTime() === new Date(v.start).getTime());
  const sentEarlier = (v: CalendarEvent) => !confirmationOf(v) && mails.some((m) => m.eventId === v.id);
  const showBook = VISIT_STAGES.includes(ticket.stage);
  const ahead = visits ? upcoming(visits) : [];

  return (
    <Section
      title="Site visits"
      storageKey="tickets.siteVisits"
      summary={visits ? `${ahead.length} upcoming` : undefined}
      info="Visits to look at the job before the estimate. Booking one puts it on the shared calendar, moves a lead to Site visit, and drafts a confirmation email to the customer."
      actions={
        showBook && (
          <Button size="sm" onClick={() => onBookingChange(true)}>
            Book site visit
          </Button>
        )
      }
    >
      {notice && (
        <p className="email-sent-note" role="status">
          {notice}
        </p>
      )}
      {error ? (
        <p className="settings-error" role="alert">
          Couldn't load site visits: {error}
        </p>
      ) : visits === null ? (
        <p className="settings-help">Loading…</p>
      ) : visits.length === 0 ? (
        <p className="settings-help">No site visit booked yet.{showBook && " Use Book site visit to put one on the calendar."}</p>
      ) : (
        <ul className="visit-list">
          {[...visits].reverse().map((v) => {
            const start = new Date(v.start);
            const past = new Date(v.end) <= new Date();
            const sent = confirmationOf(v);
            const who = nameOf(v.assignedTo);
            return (
              <li key={v.id} className={past ? "visit-past" : ""}>
                <div className="visit-when">
                  <strong>{visitDateText(start)}</strong>
                  <span>{visitTimeText(start, new Date(v.end))}</span>
                  {who && <span className="visit-who">with {who}</span>}
                </div>
                <div className="visit-state">
                  {past ? (
                    <Badge>Done</Badge>
                  ) : sent ? (
                    <Badge tone="good">{sent.method === "manual" ? "Confirmation marked sent" : "Confirmation sent"}</Badge>
                  ) : sentEarlier(v) ? (
                    <Badge tone="warn">Time changed since the confirmation</Badge>
                  ) : (
                    <Badge tone="warn">Not confirmed yet</Badge>
                  )}
                </div>
                <div className="visit-actions">
                  <Link className="btn btn--ghost btn--sm" to={`/calendar?view=day&date=${toDateKey(start)}`}>
                    Calendar
                  </Link>
                  {!past && (
                    <Button size="sm" variant={sent ? "ghost" : "secondary"} onClick={() => (setNotice(null), setConfirming(v))}>
                      {sent ? "Email again" : "Email confirmation"}
                    </Button>
                  )}
                </div>
                {v.notes && <p className="visit-notes">{v.notes}</p>}
              </li>
            );
          })}
        </ul>
      )}

      {booking && (
        <BookVisitSheet
          ticket={ticket}
          people={people}
          onClose={() => onBookingChange(false)}
          onBooked={async (visit, moved) => {
            onBookingChange(false);
            setNotice(moved ? "Visit booked and the ticket moved to Site visit." : "Visit booked on the calendar.");
            await Promise.all([load(), onChanged()]);
            setConfirming(visit);
          }}
        />
      )}
      {confirming && (
        <EmailVisitSheet
          open
          ticket={ticket}
          visit={confirming}
          visitorName={nameOf(confirming.assignedTo)}
          onClose={() => setConfirming(null)}
          onSent={async (e) => {
            setConfirming(null);
            setNotice(e.method === "manual" ? `Confirmation to ${e.to} marked as sent.` : `Confirmation sent to ${e.to}.`);
            await Promise.all([load(), onChanged()]);
          }}
        />
      )}
    </Section>
  );
}

/** Pick a day, time and who's going; saving books the visit on the calendar. */
function BookVisitSheet({
  ticket,
  people,
  onClose,
  onBooked,
}: {
  ticket: Ticket;
  people: Person[];
  onClose: () => void;
  onBooked: (visit: CalendarEvent, moved: boolean) => Promise<void>;
}) {
  const calendar = useCalendar();
  const tickets = useTickets();
  const user = useCurrentUser();
  const [draft, setDraft] = useState<VisitDraft>(() => defaultVisitDraft(new Date(), ticket.assignedTo ?? user.id ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sameDay, setSameDay] = useState<CalendarEvent[]>([]);
  const set = (patch: Partial<VisitDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const visitors = people.filter((p) => p.active && p.role !== "technician");

  // Show what's already booked that day, so double bookings are easy to spot.
  useEffect(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(draft.date);
    if (!m) return setSameDay([]);
    const from = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
    let live = true;
    calendar
      .list(from, to)
      .then((evs) => live && setSameDay(evs.sort((a, b) => a.start.localeCompare(b.start))))
      .catch(() => live && setSameDay([]));
    return () => {
      live = false;
    };
  }, [calendar, draft.date]);

  async function book() {
    const p = checkVisit(draft);
    setProblem(p);
    if (p) return;
    setBusy(true);
    setError(null);
    try {
      const visit = await calendar.create(visitEvent(draft, ticket), user.id);
      let moved = false;
      if (movesToSiteVisit(ticket.stage)) {
        const ts = await tickets.transitions();
        if (movesFor(user.role, ticket.stage, ts).some((t) => t.to === "site_visit")) {
          await tickets.move(ticket.id, "site_visit");
          moved = true;
        }
      }
      await onBooked(visit, moved);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const clash = sameDay.filter((e) => {
    const start = new Date(`${draft.date}T${draft.time}`);
    const end = new Date(start.getTime() + draft.minutes * 60_000);
    return new Date(e.start) < end && new Date(e.end) > start && (!draft.assignedTo || e.assignedTo === draft.assignedTo || !e.assignedTo);
  });

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Book a site visit for ${ticket.customer}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void book()}>
            {busy ? "Booking…" : "Book visit"}
          </Button>
        </>
      }
    >
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          void book();
        }}
      >
        <p className="settings-help">{ticket.site ? `At ${ticket.site}.` : "This ticket has no job site yet; add one on the ticket so the address goes in the email."}</p>
        <div className="settings-grid">
          <TextField label="Day" type="date" value={draft.date} onChange={(e) => set({ date: e.target.value })} error={problem ?? undefined} />
          <TextField label="Start time" type="time" step={900} value={draft.time} onChange={(e) => set({ time: e.target.value })} />
          <SelectField label="Length" value={String(draft.minutes)} onChange={(e) => set({ minutes: Number(e.target.value) })}>
            {VISIT_LENGTHS.map((m) => (
              <option key={m} value={m}>
                {lengthLabel(m)}
              </option>
            ))}
          </SelectField>
          <SelectField label="Who's going" value={draft.assignedTo} onChange={(e) => set({ assignedTo: e.target.value })} info="Named in the customer's email.">
            <option value="">Not decided</option>
            {visitors.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectField>
        </div>
        <TextAreaField label="Notes for the visit" rows={2} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Gate code, dog in the yard, bring the ladder…" hint="Only the team sees these." />
        {sameDay.length > 0 && (
          <div className="visit-day">
            <p className="email-sig-label">Already on the calendar that day</p>
            <ul>
              {sameDay.map((e) => (
                <li key={e.id} className={clash.includes(e) ? "visit-clash" : ""}>
                  {visitTimeText(new Date(e.start), new Date(e.end))} · {e.title}
                  {clash.includes(e) && " (overlaps)"}
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Sheet>
  );
}

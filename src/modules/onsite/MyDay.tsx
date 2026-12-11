import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { addDays, formatTimeRange, fromDateKey, KIND_LABELS, sameDay, startOfDay, toDateKey, useCalendar, type CalendarEvent } from "../../core/calendar";
import { useContacts } from "../../core/contacts";
import { CrewChip, useCrews } from "../../core/crews";
import { useCurrentUser } from "../../core/currentUser";
import { ModulePage } from "../../core/ModulePage";
import { dayStops, directionsUrl, fullAddress, localDayStore, savedWhen, techForLogin, telHref, type DayOwner, type SavedCrew, type Stop } from "../../core/onsite";
import { InstallTip, useOnline } from "../../core/pwa";
import { formatWindow } from "../../core/route";
import { useTickets, type Stage } from "../../core/tickets";
import { Badge, Button, SelectField } from "../../ui";
import { PhotoBoard } from "./TicketPhotos";
import { UpsellBoard } from "./Upsells";
import { CompleteJobSheet } from "./Completion";
import { canComplete, openSendBack, useOptionalCompletion, type ReviewDecision } from "../../core/completion";
import "./myDay.css";

export type { Stop } from "../../core/onsite";

const DAY = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
});
const SHORT = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
});
/** How far ahead "Next job" looks when the day is empty. */
const LOOK_AHEAD_DAYS = 14;

/**
 * The tech's My Day screen (chunk M1): today's stops in route order, each with
 * big Navigate and Call buttons, the full scope of work and the site notes.
 * A tech sees their own crew's day; office roles pick a crew to see its day.
 */
export function MyDay() {
  const { id: userId, role } = useCurrentUser();
  const calendar = useCalendar();
  const tickets = useTickets();
  const contacts = useContacts();
  const { crews, technicians, crewById, loading: crewsLoading, error: crewsError } = useCrews();
  const [params, setParams] = useSearchParams();

  const me = techForLogin(technicians, userId);
  const activeCrews = crews.filter((c) => c.active);
  const online = useOnline();
  // Saved days (L2d) live on this phone, per login.
  const store = useMemo(() => localDayStore(userId), [userId]);
  const remembered = useMemo(() => store.lastOwner(), [store]);
  // With no signal (or while crews are still loading) the crew list isn't there: use the crew My Day showed last time.
  const crewsReady = !crewsLoading && !crewsError;
  // A signed-in tech always sees their own day. Office roles, and preview mode, pick a crew.
  const lockedToMe = role === "technician" && userId !== null;
  const pickedCrew = params.get("crew");
  const crewId = crewsReady
    ? lockedToMe
      ? (me?.crewId ?? null)
      : (pickedCrew ?? me?.crewId ?? activeCrews[0]?.id ?? null)
    : lockedToMe
      ? (remembered?.crewId ?? null)
      : (pickedCrew ?? remembered?.crewId ?? null);
  const owner: DayOwner = useMemo(() => ({ crewId, profileId: lockedToMe ? userId : null }), [crewId, lockedToMe, userId]);

  const day = useMemo(() => fromDateKey(params.get("date")) ?? startOfDay(new Date()), [params]);
  const dayKey = toDateKey(day);
  const isToday = sameDay(day, new Date());

  const [stops, setStops] = useState<Stop[] | null>(null);
  /** Where the stops on screen came from: the server, or the copy saved on this phone (while updating, or with no signal). */
  const [source, setSource] = useState<"live" | "saved" | "offline">("live");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [nextDay, setNextDay] = useState<Date | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    const saved = store.load(owner, dayKey);
    // Show the saved copy at once (instant open on weak signal), then replace it with the server's.
    setStops(saved?.stops ?? null);
    setSource(saved ? "saved" : "live");
    setSavedAt(saved?.savedAt ?? null);
    setNextDay(null);
    setError("");
    const noSignal = () => {
      if (!live) return;
      setSource("offline");
      setStops(saved?.stops ?? []);
    };
    if (!online) {
      noSignal();
      return;
    }
    if (crewsLoading) return;
    const start = fromDateKey(dayKey)!;
    const end = addDays(start, 1);
    const todayKey = toDateKey(new Date());
    (async () => {
      const loaded = await loadDay(start);
      if (!live) return;
      setStops(loaded);
      setSource("live");
      const copy = store.save(owner, dayKey, loaded, new Date(), todayKey);
      setSavedAt(copy?.savedAt ?? null);
      const crew = crewById(owner.crewId);
      const keep: SavedCrew | null = crew ? { id: crew.id, name: crew.name, color: crew.color } : null;
      if (crewsReady) store.rememberOwner({ crewId: owner.crewId, crew: keep });
      // Today's screen also saves tomorrow, so the first stop is there even if the morning starts with no signal.
      if (dayKey === todayKey && (owner.crewId || owner.profileId)) {
        loadDay(end).then(
          (next) => store.save(owner, toDateKey(end), next, new Date(), todayKey),
          () => undefined,
        );
      }
      if (loaded.length === 0 && (owner.crewId || owner.profileId)) {
        const ahead = dayStops(await calendar.list(end, addDays(end, LOOK_AHEAD_DAYS)), owner, end, addDays(end, LOOK_AHEAD_DAYS));
        if (live && ahead[0]) setNextDay(startOfDay(new Date(ahead[0].start)));
      }
    })().catch((e) => {
      if (!live) return;
      // No signal (or the server can't be reached): fall back to the copy on this phone when there is one.
      if (saved || looksLikeNoSignal(e)) noSignal();
      else setError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      live = false;
    };

    /** One day's stops for the owner, with each ticket's customer, scope and site filled in. */
    async function loadDay(dayStart: Date): Promise<Stop[]> {
      const dayEnd = addDays(dayStart, 1);
      const events = dayStops(await calendar.list(dayStart, dayEnd), owner, dayStart, dayEnd);
      return Promise.all(events.map((e) => loadStop(e)));
    }

    /** Fills in the ticket's customer, scope and site. A booking with no ticket shows what the booking itself has. */
    async function loadStop(e: CalendarEvent): Promise<Stop> {
      const base: Stop = {
        event: e,
        title: e.title,
        customer: "",
        phone: "",
        address: fullAddress(e.site),
        accessNotes: "",
        scope: "",
        ticketNumber: e.ticketNumber,
        ticketId: null,
        stage: null,
        trade: "",
      };
      if (e.ticketNumber === null) return base;
      const t = await tickets.get(e.ticketNumber);
      if (!t) return base;
      const stop: Stop = {
        ...base,
        ticketId: t.id,
        stage: t.stage,
        trade: t.trade,
        title: t.title,
        customer: t.customer,
        phone: t.phone,
        scope: t.scope,
        address: fullAddress(t.site || e.site),
      };
      // Site notes (gate codes, lockbox, dogs) and the full address live on the customer's property.
      try {
        const c = t.propertyId ? await contacts.get(t.contactId) : null;
        const p = c?.properties.find((x) => x.id === t.propertyId);
        if (p)
          return {
            ...stop,
            address: fullAddress(p) || stop.address,
            accessNotes: p.accessNotes,
          };
      } catch {
        // The ticket's own address is enough to drive there.
      }
      return stop;
    }
    // crewById/crewsReady only feed what gets remembered; re-running on them would reload the day.
  }, [calendar, tickets, contacts, owner, dayKey, crewsLoading, online, store]);

  const go = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  const crew = crewById(crewId) ?? (remembered?.crew && remembered.crew.id === crewId ? remembered.crew : undefined);
  const readOnly = source !== "live";

  return (
    <ModulePage title="My Day" description="Today's jobs in driving order. Tap Navigate to get directions, or Call to reach the customer.">
      <div className="myday">
        <div className="myday-bar">
          <div className="myday-date">
            <Button aria-label="Previous day" onClick={() => go({ date: toDateKey(addDays(day, -1)) })}>
              ‹
            </Button>
            <h2 className="myday-day">
              {isToday && <span className="myday-today">Today · </span>}
              {DAY.format(day)}
            </h2>
            <Button aria-label="Next day" onClick={() => go({ date: toDateKey(addDays(day, 1)) })}>
              ›
            </Button>
            {!isToday && (
              <Button variant="ghost" onClick={() => go({ date: null })}>
                Back to today
              </Button>
            )}
          </div>
          {lockedToMe ? (
            crew && <CrewChip name={crew.name} color={crew.color} />
          ) : (
            <SelectField label="Crew" value={crewId ?? ""} onChange={(e) => go({ crew: e.target.value || null })} disabled={activeCrews.length === 0}>
              {activeCrews.length === 0 && <option value="">No crews yet</option>}
              {activeCrews.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectField>
          )}
        </div>

        <InstallTip />

        {source === "live" && savedAt && stops && stops.length > 0 && (
          <p className="myday-savednote">Saved on this phone for when there's no signal.</p>
        )}
        {source === "offline" && savedAt && (
          <p className="myday-offline" role="status">
            <strong>No signal.</strong> This is the copy saved on this phone, last updated {savedWhen(savedAt)}. Photos, added work and Mark job complete come back when you have signal.
          </p>
        )}
        {source === "saved" && savedAt && (
          <p className="myday-saved" role="status" aria-busy="true">
            Showing the copy saved on this phone ({savedWhen(savedAt)}). Updating…
          </p>
        )}

        {error && (
          <p className="myday-error" role="alert">
            Couldn't load the day: {error}
          </p>
        )}

        {lockedToMe && crewsReady && !me && (
          <p className="myday-empty">Your login isn't linked to a technician yet. Ask the office to link it in Settings → Crews and techs.</p>
        )}
        {lockedToMe && me && !me.crewId && stops?.length === 0 && (
          <p className="myday-hint">You're not on a crew, so only jobs booked to you personally show here.</p>
        )}

        {source === "offline" && !savedAt ? (
          <div className="myday-empty" role="status">
            <p>No signal, and {isToday ? "today" : DAY.format(day)} isn't saved on this phone.</p>
            <p className="myday-hint">Open My Day once with signal and today's and tomorrow's jobs are saved for next time.</p>
          </div>
        ) : stops === null && !error ? (
          <p className="myday-empty" aria-busy="true">
            Loading the day…
          </p>
        ) : stops && stops.length === 0 ? (
          <div className="myday-empty">
            <p>No jobs booked {isToday ? "today" : `for ${DAY.format(day)}`}.</p>
            {nextDay && !readOnly && (
              <Button variant="primary" size="lg" onClick={() => go({ date: toDateKey(nextDay) })}>
                Next job: {SHORT.format(nextDay)}
              </Button>
            )}
          </div>
        ) : (
          <ol className="myday-stops" aria-label="Stops in driving order">
            {stops?.map((s, i) => (
              <li key={s.event.id}>
                <StopCard stop={s} n={i + 1} readOnly={readOnly} />
              </li>
            ))}
          </ol>
        )}
      </div>
    </ModulePage>
  );
}

/** Browsers report a dropped connection as a TypeError ("Failed to fetch", "Load failed", "NetworkError…"). */
function looksLikeNoSignal(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return e instanceof TypeError || /failed to fetch|load failed|networkerror|network request failed/i.test(msg);
}

/** One stop. `readOnly` is the saved copy (L2d): everything to read, call and navigate, but nothing that needs the server. */
function StopCard({ stop, n, readOnly = false }: { stop: Stop; n: number; readOnly?: boolean }) {
  const { event: e } = stop;
  const tel = telHref(stop.phone);
  const firstName = stop.customer.split(" ")[0];
  return (
    <article className="stop" aria-labelledby={`stop-${e.id}`}>
      <header className="stop-head">
        <span className="stop-num" aria-label={`Stop ${n}`}>
          {n}
        </span>
        <span className="stop-time">{formatTimeRange(new Date(e.start), new Date(e.end))}</span>
        {e.kind !== "job" && <Badge tone="info">{KIND_LABELS[e.kind]}</Badge>}
        {e.status === "tentative" && <Badge tone="warn">Not confirmed yet</Badge>}
      </header>

      <h3 className="stop-title" id={`stop-${e.id}`}>
        {stop.title}
      </h3>
      {e.arrivalStart && e.arrivalEnd && <p className="stop-window">Customer expects you {formatWindow(new Date(e.arrivalStart), new Date(e.arrivalEnd))}</p>}
      {stop.customer && <p className="stop-customer">{stop.customer}</p>}
      {stop.address && <p className="stop-address">{stop.address}</p>}

      <div className="stop-actions">
        {stop.address && (
          <a className="stop-btn stop-btn--go" href={directionsUrl(stop.address)} target="_blank" rel="noopener noreferrer">
            Navigate
          </a>
        )}
        {tel && (
          <a className="stop-btn" href={tel}>
            Call {firstName || "customer"}
          </a>
        )}
      </div>

      {stop.accessNotes && (
        <p className="stop-access">
          <strong>Site notes: </strong>
          {stop.accessNotes}
        </p>
      )}

      <section className="stop-block" aria-label="Scope of work">
        <h4>Scope of work</h4>
        <p className="stop-text">{stop.scope.trim() || "No scope written on the ticket yet. Call the office before starting."}</p>
      </section>

      {e.notes.trim() && (
        <section className="stop-block" aria-label="Booking notes">
          <h4>Notes from the office</h4>
          <p className="stop-text">{e.notes}</p>
        </section>
      )}

      {readOnly && stop.ticketId && (
        <p className="stop-later">Photos, added work and Mark job complete need signal.</p>
      )}

      {!readOnly && stop.ticketId && (
        <section className="stop-block" aria-label="Photos">
          <h4>Before and after photos</h4>
          <PhotoBoard ticketId={stop.ticketId} />
        </section>
      )}

      {!readOnly && stop.ticketId && stop.stage && (
        <section className="stop-block" aria-label="Added work">
          <h4>Added work</h4>
          <UpsellBoard ticketId={stop.ticketId} stage={stop.stage} customer={stop.customer} trade={stop.trade} />
        </section>
      )}

      {!readOnly && e.kind === "job" && stop.ticketId && stop.stage && <StopComplete ticketId={stop.ticketId} stage={stop.stage} title={stop.title} />}

      {stop.ticketNumber !== null && (
        <footer className="stop-foot">
          {readOnly ? <span>Ticket #{stop.ticketNumber}</span> : <Link to={`/tickets/${stop.ticketNumber}`}>Open ticket #{stop.ticketNumber}</Link>}
          {tel && <span className="stop-phone">{stop.phone}</span>}
        </footer>
      )}
    </article>
  );
}

/** "Mark job complete" at the bottom of a job stop (M4): writes the completion report and sends the job to Review. */
function StopComplete({ ticketId, stage, title }: { ticketId: string; stage: Stage; title: string }) {
  const user = useCurrentUser();
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(stage === "review");
  const backBlock = <SentBack ticketId={ticketId} stage={stage} />;
  if (sent) {
    return (
      <section className="stop-block stop-complete" aria-label="Job complete">
        <p className="stop-complete-done" role="status">
          Job complete. The report went to the office for review.
        </p>
      </section>
    );
  }
  if (!canComplete(user.role, stage)) return backBlock;
  return (
    <>
      {backBlock}
      <section className="stop-block stop-complete" aria-label="Finish the job">
        <Button variant="primary" size="lg" onClick={() => setOpen(true)}>
          Mark job complete
        </Button>
        {open && (
          <CompleteJobSheet
            ticketId={ticketId}
            title={title}
            onClose={() => setOpen(false)}
            onCompleted={() => {
              setOpen(false);
              setSent(true);
            }}
          />
        )}
      </section>
    </>
  );
}

/** R1: when the office sent the job back, the tech sees what to fix right on the stop. */
function SentBack({ ticketId, stage }: { ticketId: string; stage: Stage }) {
  const backend = useOptionalCompletion();
  const [back, setBack] = useState<ReviewDecision | null>(null);
  useEffect(() => {
    if (stage !== "onsite" || !backend) return setBack(null);
    let live = true;
    Promise.all([backend.reviews(ticketId), backend.list(ticketId)]).then(
      ([reviews, reports]) => live && setBack(openSendBack(reviews, reports)),
      () => live && setBack(null),
    );
    return () => {
      live = false;
    };
  }, [backend, ticketId, stage]);
  if (!back) return null;
  return (
    <section className="stop-block stop-sentback" aria-label="Sent back by the office" role="note">
      <strong>Sent back by the office</strong>
      <p>{back.notes}</p>
    </section>
  );
}

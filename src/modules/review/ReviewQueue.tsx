import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { canReview, checkReview, doneSummary, NOTES_MAX, useCompletion, type ReviewDecision, type ReviewOutcome } from "../../core/completion";
import { useCurrentUser } from "../../core/currentUser";
import { useTickets, type Person, type TicketSummary } from "../../core/tickets";
import { Badge, Button, Section, TextAreaField } from "../../ui";
import { CompletionReportView, useReports } from "../onsite/Completion";
import { JobReportButton } from "../onsite/JobReport";
import "./review.css";

const WHEN = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** R1: jobs waiting in Review, oldest first. Pick one to see its scope next to the tech's report, tick the checklist, then approve or send back. */
export function ReviewQueue() {
  const tickets = useTickets();
  const [params, setParams] = useSearchParams();
  const [list, setList] = useState<TicketSummary[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState("");
  const [flash, setFlash] = useState("");

  const load = useCallback(async () => {
    try {
      const all = await tickets.list();
      setList(all.filter((t) => t.stage === "review").sort((a, b) => a.stageChangedAt.localeCompare(b.stageChangedAt)));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [tickets]);
  useEffect(() => {
    void load();
    tickets.people().then(setPeople, () => setPeople([]));
  }, [load, tickets]);

  const picked = params.get("ticket");
  const current = list?.find((t) => String(t.number) === picked) ?? list?.[0] ?? null;

  return (
    <div className="review-queue">
      {error && (
        <p className="settings-error" role="alert">
          Couldn't load the review queue: {error}
        </p>
      )}
      {flash && (
        <p className="review-flash" role="status">
          {flash}
        </p>
      )}
      {!list && !error && <p className="settings-help">Loading…</p>}
      {list && !list.length && <p className="settings-help">Nothing waiting for review. Jobs land here when the crew marks them complete.</p>}
      {list && list.length > 0 && (
        <div className="review-layout">
          <nav className="review-list" aria-label="Jobs waiting for review">
            <h3>Waiting ({list.length})</h3>
            <ul>
              {list.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    className={`review-pick${current?.id === t.id ? " review-pick--on" : ""}`}
                    aria-current={current?.id === t.id ? "true" : undefined}
                    onClick={() => setParams({ ticket: String(t.number) })}
                  >
                    <span className="review-pick-title">
                      #{t.number} {t.title}
                    </span>
                    <span className="review-pick-meta">
                      {t.customer} · since {WHEN.format(new Date(t.stageChangedAt))}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          {current && (
            <ReviewJob
              key={current.id}
              ticket={current}
              people={people}
              onDecided={(d) => {
                setFlash(
                  d.decision === "approved"
                    ? `#${current.number} approved and moved to Invoicing.`
                    : `#${current.number} sent back to the tech with your notes.`,
                );
                setParams({});
                void load();
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function ReviewJob({ ticket, people, onDecided }: { ticket: TicketSummary; people: Person[]; onDecided: (d: ReviewDecision) => void }) {
  const backend = useCompletion();
  const user = useCurrentUser();
  const { reports, photos, error } = useReports(ticket.id);
  const [past, setPast] = useState<ReviewDecision[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const report = reports?.[0];

  useEffect(() => {
    backend.reviews(ticket.id).then(setPast, () => setPast([]));
  }, [backend, ticket.id]);

  const items = useMemo(() => report?.scope ?? [], [report]);
  const allChecked = items.length > 0 && items.every((i) => checked.has(i.key));

  async function decide(decision: ReviewOutcome) {
    const p = checkReview(decision, notes);
    if (p) return setProblem(p);
    setBusy(true);
    setProblem("");
    try {
      const d = await backend.review({
        ticketId: ticket.id,
        decision,
        notes,
        checked: [...checked],
      });
      onDecided(d);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const toggle = (key: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <section className="review-job" aria-label={`Review #${ticket.number}`}>
      <header className="review-job-head">
        <h3>
          <Link to={`/tickets/${ticket.number}`}>
            #{ticket.number} {ticket.title}
          </Link>
        </h3>
        <span className="review-pick-meta">
          {ticket.customer}
          {ticket.site && ` · ${ticket.site}`}
          {ticket.trade && ` · ${ticket.trade}`}
        </span>
      </header>

      {error && (
        <p className="settings-error" role="alert">
          Couldn't load the report: {error}
        </p>
      )}
      {!reports && !error && <p className="settings-help">Loading…</p>}
      {reports && !report && <p className="settings-help">No completion report on this job.</p>}

      {report && (
        <div className="review-cols">
          <Section
            title="Reviewer checklist"
            storageKey="review.checklist"
            summary={`${[...checked].filter((k) => items.some((i) => i.key === k)).length} of ${items.length} checked`}
            info="Tick each scope item once you've checked it against the tech's notes and photos."
          >
            {items.length ? (
              <ul className="review-checklist">
                {items.map((i) => (
                  <li key={i.key}>
                    <label className="review-check">
                      <input type="checkbox" checked={checked.has(i.key)} onChange={() => toggle(i.key)} />
                      <span>
                        {i.text}
                        {i.detail && <span className="review-detail"> · {i.detail}</span>}
                        {i.source === "upsell" && <span className="review-detail"> · added onsite</span>}
                      </span>
                      <Badge tone={i.done ? "good" : "warn"}>{i.done ? "Tech: done" : "Tech: not done"}</Badge>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="settings-help">No estimate lines on this job: check the tech's notes and photos.</p>
            )}
            <p className="settings-help">{doneSummary(items)} by the tech.</p>
          </Section>

          <Section title={`Tech's report${report.number > 1 ? ` (${report.number})` : ""}`} storageKey="review.report">
            <div className="report-actions">
              <JobReportButton report={report} photos={photos} ticket={ticket} people={people} />
            </div>
            <CompletionReportView report={report} photos={photos} people={people} />
          </Section>
        </div>
      )}

      {past.length > 0 && (
        <details className="report-earlier">
          <summary>Earlier reviews ({past.length})</summary>
          <ul className="review-past">
            {past.map((d) => (
              <li key={d.id}>
                {WHEN.format(new Date(d.decidedAt))}: {d.decision === "approved" ? "approved" : "sent back"}
                {d.notes && ` · ${d.notes}`}
              </li>
            ))}
          </ul>
        </details>
      )}

      {report && (
        <div className="review-decide">
          <TextAreaField
            label="Notes for the tech"
            hint="Needed to send it back: say what to fix. Optional when approving."
            value={notes}
            maxLength={NOTES_MAX}
            rows={3}
            onChange={(e) => setNotes(e.target.value)}
            error={problem || undefined}
          />
          <div className="review-actions">
            {canReview(user.role, ticket.stage, "approved") && (
              <Button variant="primary" disabled={busy} onClick={() => void decide("approved")}>
                Approve for invoicing
                {allChecked ? "" : items.length ? " (not all checked)" : ""}
              </Button>
            )}
            {canReview(user.role, ticket.stage, "sent_back") && (
              <Button disabled={busy} onClick={() => void decide("sent_back")}>
                Send back to tech
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

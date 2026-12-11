import { useCallback, useEffect, useMemo, useState } from "react";
import { checkCompletion, doneSummary, NOTES_MAX, photoPairs, useCompletion, type CompletionReport, type JobScope } from "../../core/completion";
import { photosByDay, usePhotos, photoSummary, type TicketPhoto } from "../../core/photos";
import type { Person } from "../../core/tickets";
import { Badge, Button, Section, Sheet, TextAreaField } from "../../ui";
import { JobReportButton, type JobReportTicket } from "./JobReport";
import "./completion.css";

const WHEN = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * "Mark job complete" (chunk M4): the tech ticks off the scope, adds notes, and
 * the report is written with the ticket's before and after photos. The ticket
 * moves to Review.
 */
export function CompleteJobSheet({ ticketId, title, onClose, onCompleted }: { ticketId: string; title?: string; onClose: () => void; onCompleted: (r: CompletionReport) => void }) {
  const backend = useCompletion();
  const photosBackend = usePhotos();
  const [scope, setScope] = useState<JobScope | null>(null);
  const [photos, setPhotos] = useState<TicketPhoto[] | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([backend.scope(ticketId), photosBackend.list(ticketId).catch(() => [] as TicketPhoto[])])
      .then(([s, p]) => {
        if (!live) return;
        setScope(s);
        setPhotos(p);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [backend, photosBackend, ticketId]);

  const problem = scope ? checkCompletion(scope.items, done, notes) : null;
  const toggle = (key: string) =>
    setDone((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const allDone = !!scope && scope.items.length > 0 && scope.items.every((i) => done.has(i.key));
  const afterCount = photos?.filter((p) => p.tag === "after").length ?? 0;

  async function submit() {
    setTried(true);
    if (!scope || problem) return;
    setSaving(true);
    setError("");
    try {
      onCompleted(await backend.complete({ ticketId, done: [...done], notes }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={title ? `Mark complete: ${title}` : "Mark job complete"}
      footer={
        <>
          {tried && problem && <span className="complete-why">{problem}</span>}
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!scope || saving}>
            {saving ? "Sending…" : "Mark complete and send to Review"}
          </Button>
        </>
      }
    >
      {!scope ? (
        error ? (
          <p className="settings-error" role="alert">
            Couldn't load the scope: {error}
          </p>
        ) : (
          <p className="settings-help">Loading the scope…</p>
        )
      ) : (
        <div className="complete">
          <section aria-label="Scope checklist" className="complete-block">
            <div className="complete-head">
              <h3>What got done</h3>
              {scope.items.length > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setDone(allDone ? new Set() : new Set(scope.items.map((i) => i.key)))}>
                  {allDone ? "Untick all" : "Tick all"}
                </Button>
              )}
            </div>
            {scope.source && <p className="complete-src">From {scope.source}</p>}
            {scope.items.length ? (
              <ul className="complete-list">
                {scope.items.map((i) => (
                  <li key={i.key}>
                    <label className={`complete-item${done.has(i.key) ? " complete-item--done" : ""}`}>
                      <input type="checkbox" checked={done.has(i.key)} onChange={() => toggle(i.key)} />
                      <span className="complete-text">
                        {i.text}
                        {i.source === "upsell" && <Badge tone="info">Added onsite</Badge>}
                      </span>
                      {i.detail && <span className="complete-detail">{i.detail}</span>}
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="settings-help">This job has no estimate lines to tick off. Write what was done in the notes.</p>
            )}
            {scope.notes && (
              <details className="complete-scope">
                <summary>Scope of work as written</summary>
                <p>{scope.notes}</p>
              </details>
            )}
          </section>

          <TextAreaField
            label="Notes for the office"
            hint={scope.items.some((i) => !done.has(i.key)) ? "Say why anything wasn't done, plus anything the office should know." : "Anything the office should know: leftovers, follow-ups, customer requests."}
            value={notes}
            maxLength={NOTES_MAX}
            onChange={(e) => setNotes(e.target.value)}
            error={tried && problem && /notes/.test(problem) ? problem : undefined}
          />

          <p className={`complete-photos${afterCount ? "" : " complete-photos--warn"}`}>
            {photos && photos.length ? `${photoSummary(photos)} photos go on the report.` : "No photos yet."}
            {!afterCount && " Add after photos first if you can: the office checks them before billing."}
          </p>

          {error && (
            <p className="settings-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** The report the office reviews: scope ticked off, before and after photos side by side, the tech's notes. */
export function CompletionReportView({ report, photos, people = [] }: { report: CompletionReport; photos: TicketPhoto[]; people?: Person[] }) {
  const byId = new Map(photos.map((p) => [p.id, p]));
  // Photos on the report that still exist, with their current tag and links.
  const shown = report.photos.map((p) => byId.get(p.id)).filter((p): p is TicketPhoto => !!p);
  const pairs = photoPairs(shown);
  const days = photosByDay(shown.filter((p) => p.tag === "progress"));
  const who = report.completedBy ? (people.find((p) => p.id === report.completedBy)?.name ?? "") : "";
  const open = report.scope.filter((i) => !i.done);

  return (
    <article className="report" aria-label={`Completion report ${report.number}`}>
      <header className="report-head">
        <span className="report-when">
          Completed {WHEN.format(new Date(report.completedAt))}
          {who && ` by ${who}`}
        </span>
        <Badge tone={open.length ? "warn" : "good"}>{doneSummary(report.scope)}</Badge>
      </header>

      <div className="report-cols">
        <section className="report-block" aria-label="Scope checked off">
          <h4>Scope{report.source ? ` · ${report.source}` : ""}</h4>
          {report.scope.length ? (
            <ul className="report-scope">
              {report.scope.map((i) => (
                <li key={i.key} className={i.done ? "report-done" : "report-open"}>
                  <span className="report-mark" aria-hidden="true">
                    {i.done ? "✓" : "✗"}
                  </span>
                  <span className="report-item">
                    {i.text}
                    {i.source === "upsell" && <span className="report-tag"> · added onsite</span>}
                    {!i.done && <span className="visually-hidden"> (not done)</span>}
                  </span>
                  {i.detail && <span className="report-detail">{i.detail}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="settings-help">No estimate lines on this job.</p>
          )}
          {report.scopeNotes && (
            <details className="complete-scope">
              <summary>Scope of work as written</summary>
              <p>{report.scopeNotes}</p>
            </details>
          )}
        </section>

        <section className="report-block" aria-label="Tech notes">
          <h4>Tech notes</h4>
          <p className="report-notes">{report.notes || "No notes."}</p>
        </section>
      </div>

      <section className="report-block" aria-label="Before and after photos">
        <h4>Before and after</h4>
        {pairs.length ? (
          <div className="report-photos" role="table" aria-label="Before and after photos side by side">
            <div className="report-photos-row report-photos-headrow" role="row">
              <span role="columnheader">Before</span>
              <span role="columnheader">After</span>
            </div>
            {pairs.map(([b, a], i) => (
              <div className="report-photos-row" role="row" key={i}>
                <PhotoCell photo={b} label="before" />
                <PhotoCell photo={a} label="after" />
              </div>
            ))}
          </div>
        ) : (
          <p className="settings-help">No before or after photos were on the job when it was marked complete.</p>
        )}
      </section>

      {days.length > 0 && (
        <section className="report-block" aria-label="Daily update photos">
          <h4>Daily updates</h4>
          {days.map((d, n) => (
            <div key={d.day} className="report-day">
              <h5 className="report-day-head">
                Day {n + 1} · {d.label}
              </h5>
              <div className="report-day-photos">
                {d.photos.map((p) => (
                  <PhotoCell key={p.id} photo={p} label="daily update" inTable={false} />
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
    </article>
  );
}

function PhotoCell({ photo, label, inTable = true }: { photo: TicketPhoto | null; label: string; inTable?: boolean }) {
  if (!photo) {
    return (
      <span role="cell" className="report-photo report-photo--none">
        No {label} photo
      </span>
    );
  }
  return (
    <span role={inTable ? "cell" : undefined} className="report-photo">
      <a href={photo.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${label} photo${photo.caption ? `: ${photo.caption}` : ""}`}>
        <img src={photo.url} alt={photo.caption || `${label} photo`} loading="lazy" />
      </a>
      {photo.caption && <span className="report-cap">{photo.caption}</span>}
    </span>
  );
}

/** Reports and photos for one ticket, reloaded when `version` changes. */
export function useReports(ticketId: string, version = 0) {
  const backend = useCompletion();
  const photosBackend = usePhotos();
  const [reports, setReports] = useState<CompletionReport[] | null>(null);
  const [photos, setPhotos] = useState<TicketPhoto[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([backend.list(ticketId), photosBackend.list(ticketId).catch(() => [] as TicketPhoto[])]);
      setReports(r);
      setPhotos(p);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [backend, photosBackend, ticketId]);
  useEffect(() => {
    void load();
  }, [load, version]);
  return { reports, photos, error, reload: load };
}

/** The completion report on the ticket screen; earlier reports (before a send-back) fold away underneath. */
export function TicketCompletionSection({ ticketId, people, version = 0, ticket }: { ticketId: string; people?: Person[]; version?: number; ticket?: JobReportTicket }) {
  const { reports, photos, error } = useReports(ticketId, version);
  const latest = reports?.[0];
  const earlier = useMemo(() => reports?.slice(1) ?? [], [reports]);
  if (reports && !reports.length && !error) return null;
  return (
    <Section
      title="Completion report"
      storageKey="tickets.completion"
      summary={latest ? doneSummary(latest.scope) : undefined}
      info="Written when the crew marks the job complete: the scope ticked off, the tech's notes and the before and after photos. The ticket then goes to Review."
    >
      {error && (
        <p className="settings-error" role="alert">
          Couldn't load the report: {error}
        </p>
      )}
      {!reports && !error && <p className="settings-help">Loading…</p>}
      {latest && ticket && (
        <div className="report-actions">
          <JobReportButton report={latest} photos={photos} ticket={ticket} people={people} />
        </div>
      )}
      {latest && <CompletionReportView report={latest} photos={photos} people={people} />}
      {earlier.map((r) => (
        <details key={r.id} className="report-earlier">
          <summary>
            Earlier report {r.number} · {WHEN.format(new Date(r.completedAt))} · {doneSummary(r.scope)}
          </summary>
          <CompletionReportView report={r} photos={photos} people={people} />
        </details>
      ))}
    </Section>
  );
}

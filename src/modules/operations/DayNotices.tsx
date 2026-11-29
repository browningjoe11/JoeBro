import { useCallback, useEffect, useMemo, useState } from "react";
import { SendingFrom } from "../../core/mailbox";
import { Link, useSearchParams } from "react-router-dom";
import { addDays, formatRangeTitle, fromDateKey, startOfDay, toDateKey, useCalendar } from "../../core/calendar";
import { CrewChip, useCrews } from "../../core/crews";
import { useCurrentUser } from "../../core/currentUser";
import { EmailNotReadyError, isEmail, mailtoHref, paragraphsOf, pickTemplate, renderEmailHtml, renderEmailText, useEmail, type EmailStatus, type EmailTemplate, type TemplateInput } from "../../core/email";
import { Icon } from "../../core/Icon";
import { ModulePage } from "../../core/ModulePage";
import {
  DAY_NOTICE_FIELDS,
  DEFAULT_DAY_NOTICE_TEMPLATE,
  fillNotice,
  noticeState,
  noticeStops,
  noticeValues,
  NOTICE_SAMPLE_VALUES,
  useNotices,
  type FilledNotice,
  type NoticeMessage,
  type NoticeStop,
  type NoticeTicket,
  type SentNotice,
} from "../../core/notice";
import { formatWindow } from "../../core/route";
import { useSettings } from "../../core/settings";
import { renderSignatureHtml, renderSignatureText, useSignatures, type EmailSignature } from "../../core/signature";
import { movesFor, useTickets } from "../../core/tickets";
import { Badge, Button, Sheet, TextAreaField, TextField } from "../../ui";
import { ViewSwitch } from "./ViewSwitch";
import "./notices.css";

const SENT_AT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** One customer on the day, with their filled-in message. */
interface Row {
  stop: NoticeStop;
  ticket: NoticeTicket | null;
  crewName: string;
  message: FilledNotice | null;
  last: SentNotice | null;
  changed: boolean;
  /** Why this customer can't get a notice, when they can't. */
  problem: string | null;
}

/**
 * Day notices (O5): pick a day, check every booked customer's message with their
 * arrival window, and send them all with one button. Each notice is logged on its
 * ticket, and the jobs turn confirmed (a ticket in Scheduling moves to Scheduled).
 * Until the email service is set up, each message can be opened in the person's
 * own email app and then marked as sent.
 */
export function DayNotices() {
  const calendar = useCalendar();
  const notices = useNotices();
  const email = useEmail();
  const tickets = useTickets();
  const signatures = useSignatures();
  const user = useCurrentUser();
  const { company } = useSettings();
  const { crewById, loading: crewsLoading } = useCrews();
  const [params, setParams] = useSearchParams();
  const day = useMemo(() => fromDateKey(params.get("date")) ?? startOfDay(new Date()), [params]);
  const dayKey = toDateKey(day);

  const [stops, setStops] = useState<NoticeStop[]>([]);
  const [ticketMap, setTicketMap] = useState<Map<string, NoticeTicket>>(() => new Map());
  const [log, setLog] = useState<SentNotice[]>([]);
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [status, setStatus] = useState<EmailStatus | null>(null);
  const [signature, setSignature] = useState<EmailSignature | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  /** Ticket ids picked to send. Null until the day loads, then the default pick. */
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    const from = fromDateKey(dayKey)!;
    setLoading(true);
    try {
      const [events, sent, st, ts, sig] = await Promise.all([
        calendar.list(from, addDays(from, 1)),
        notices.forDay(dayKey),
        notices.status(),
        email.templates(),
        user.id ? signatures.get(user.id).catch(() => null) : Promise.resolve(null),
      ]);
      const list = noticeStops(events, from);
      const numbers = [...new Set(list.flatMap((s) => (s.ticketNumber === null ? [] : [s.ticketNumber])))];
      const found = await Promise.all(numbers.map((n) => tickets.get(n).catch(() => null)));
      setTicketMap(new Map(found.flatMap((t) => (t ? [[t.id, t] as const] : []))));
      setStops(list);
      setLog(sent);
      setStatus(st);
      setTemplates(ts);
      setSignature(sig);
      setPicked(null);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [calendar, notices, email, tickets, signatures, user.id, dayKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const template = pickTemplate(templates, null, "day_notice") ?? DEFAULT_DAY_NOTICE_TEMPLATE;
  const senderName = signature?.fullName.trim() || user.name;

  const rows: Row[] = useMemo(
    () =>
      stops.map((stop) => {
        const ticket = ticketMap.get(stop.ticketId) ?? null;
        const crewName = crewById(stop.crewId)?.name ?? "";
        const { last, changed } = noticeState(stop, log);
        const message = ticket ? fillNotice(pickTemplate(templates, ticket.trade, "day_notice") ?? template, noticeValues({ stop, ticket, day, crewName, sender: { name: senderName }, company })) : null;
        const problem = !ticket ? "Couldn't load this job's ticket." : !ticket.email.trim() ? "No email address on file." : !isEmail(ticket.email) ? `${ticket.email} doesn't look like an email address.` : null;
        return { stop, ticket, crewName, message, last, changed, problem };
      }),
    [stops, ticketMap, log, templates, template, day, senderName, company, crewById],
  );

  // Pick everyone who can get a notice and hasn't had one for this window yet.
  const chosen = useMemo(() => picked ?? new Set(rows.filter((r) => !r.problem && (!r.last || r.changed)).map((r) => r.stop.ticketId)), [picked, rows]);
  const toSend = rows.filter((r) => chosen.has(r.stop.ticketId) && !r.problem && r.message && r.ticket);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };

  const sigHtml = signature ? renderSignatureHtml(signature, company, { logoUrl: company.emailLogoUrl }) : null;
  const sigText = signature ? renderSignatureText(signature, company) : null;
  const notReady = status !== null && !status.ready;
  const blanks = [...new Set(toSend.flatMap((r) => r.message!.blank))];
  const estimated = rows.filter((r) => r.stop.estimated).length;

  const messageOf = (r: Row): NoticeMessage => ({
    eventId: r.stop.event.id,
    ticketId: r.stop.ticketId,
    noticeDate: dayKey,
    arrivalStart: r.stop.start.toISOString(),
    arrivalEnd: r.stop.end.toISOString(),
    to: r.ticket!.email.trim(),
    subject: r.message!.subject,
    body: r.message!.body,
  });

  /** After notices go: the jobs' bookings turn confirmed, and a ticket in Scheduling moves to Scheduled. */
  async function confirmJobs(sent: readonly SentNotice[]): Promise<void> {
    const ids = new Set(sent.map((n) => n.ticketId));
    const transitions = await tickets.transitions();
    for (const r of rows) {
      if (!ids.has(r.stop.ticketId)) continue;
      if (r.stop.tentative) for (const id of r.stop.eventIds) await calendar.update(id, { status: "confirmed" });
      if (r.ticket?.stage === "scheduling" && movesFor(user.role, "scheduling", transitions).some((t) => t.to === "scheduled")) {
        await tickets.move(r.ticket.id, "scheduled");
      }
    }
  }

  async function finish(sent: SentNotice[], verb: string, warning?: string) {
    let note = `${verb} ${sent.length} notice${sent.length === 1 ? "" : "s"}.`;
    try {
      await confirmJobs(sent);
      if (sent.length) note += ` ${sent.length === 1 ? "That job is" : "Those jobs are"} confirmed.`;
    } catch (e) {
      note += ` The jobs couldn't all be confirmed: ${e instanceof Error ? e.message : String(e)}`;
    }
    setDone(note);
    if (warning) setError(warning);
    await load();
  }

  async function sendAll() {
    if (toSend.length === 0) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      const result = await notices.send(
        {
          notices: toSend.map((r) => {
            const m = messageOf(r);
            return { ...m, html: renderEmailHtml(m.body, sigHtml), text: renderEmailText(m.body, sigText) };
          }),
          replyTo: signature?.email || user.email || null,
          fromName: [senderName, company.name.trim()].filter(Boolean).join(" · "),
        },
        user.id,
      );
      await finish(result.sent, "Sent", result.warning);
    } catch (e) {
      if (e instanceof EmailNotReadyError) {
        setStatus({ ready: false, reason: e.message });
        setError("Sending from the app isn't switched on yet. Open each message in your own email app below, then mark them as sent.");
      } else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function markSent() {
    if (toSend.length === 0) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      await finish(await notices.logManual(toSend.map(messageOf), user.id), "Marked as sent:");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const go = (date: Date) => {
    const p = new URLSearchParams(params);
    p.set("date", toDateKey(date));
    setParams(p, { replace: true });
    setDone("");
    setError("");
  };

  const ready = rows.filter((r) => !r.problem).length;
  const sentCount = rows.filter((r) => r.last && !r.changed).length;
  const sendLabel = `${notReady ? "Mark" : "Send"} ${toSend.length} notice${toSend.length === 1 ? "" : "s"}${notReady ? " as sent" : ""}`;

  return (
    <ModulePage title="Day notices" description="Email every customer booked on a day their arrival window, with one button.">
      <div className="cal-toolbar">
        <div className="cal-nav">
          <Button size="sm" onClick={() => go(new Date())}>
            Today
          </Button>
          <button type="button" className="icon-btn" onClick={() => go(addDays(day, -1))} aria-label="Previous day">
            <Icon name="collapse" />
          </button>
          <button type="button" className="icon-btn" onClick={() => go(addDays(day, 1))} aria-label="Next day">
            <Icon name="next" />
          </button>
          <h2 className="cal-title" aria-live="polite">
            {formatRangeTitle("day", day)}
          </h2>
          <label className="map-date">
            <span className="visually-hidden">Pick a day</span>
            <input type="date" value={dayKey} onChange={(e) => fromDateKey(e.target.value) && go(fromDateKey(e.target.value)!)} />
          </label>
        </div>
        <div className="cal-actions">
          {user.role === "admin" && (
            <Button size="sm" onClick={() => setEditing(true)}>
              Edit message
            </Button>
          )}
          <ViewSwitch view="notices" />
        </div>
      </div>

      <SendingFrom status={status} />
      {notReady && (
        <p className="notice-setup" role="status">
          <strong>Sending from the app isn't switched on yet.</strong> {status?.reason} Until it is, open each message in your own email app, send it, then press "{sendLabel}" so it's logged and the jobs are confirmed.
        </p>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="settings-notice" role="status">
          {done}
        </p>
      )}

      <div className="notice-bar" role="region" aria-label="Send notices">
        <div className="notice-bar-text">
          <strong aria-live="polite">
            {loading || crewsLoading
              ? "Loading…"
              : rows.length === 0
                ? "Nobody is booked this day."
                : `${rows.length} customer${rows.length === 1 ? "" : "s"} booked · ${ready} with an email · ${sentCount} already told`}
          </strong>
          {estimated > 0 && (
            <span className="muted">
              {" "}
              {estimated === 1 ? "1 window is" : `${estimated} windows are`} worked out from the start time because the day hasn't been optimized.{" "}
              <Link to={`/operations?view=map&date=${dayKey}`}>Optimize on the map</Link>
            </span>
          )}
          {blanks.length > 0 && (
            <span className="notice-warn">
              {" "}
              Some messages have a blank {blanks.map((b) => DAY_NOTICE_FIELDS.find((f) => f.key === b)?.label.toLowerCase() ?? b).join(", ")}.
              {blanks.includes("company_phone") ? " Add the phone in Settings > Company profile." : ""}
            </span>
          )}
        </div>
        <Button variant="primary" onClick={() => void (notReady ? markSent() : sendAll())} disabled={busy || loading || toSend.length === 0 || status === null}>
          {busy ? (notReady ? "Saving…" : "Sending…") : sendLabel}
        </Button>
      </div>

      <ol className="notice-list" aria-label="Customers booked this day">
        {rows.map((r) => (
          <NoticeRow key={r.stop.ticketId} row={r} picked={chosen.has(r.stop.ticketId)} onPick={(on) => toggle(r.stop.ticketId, on)} notReady={notReady} sigText={sigText} />
        ))}
      </ol>

      {editing && (
        <NoticeTemplateSheet
          value={template}
          sample={rows.find((r) => r.ticket) ?? null}
          day={day}
          senderName={senderName}
          onClose={() => setEditing(false)}
          onSaved={async () => {
            setEditing(false);
            setTemplates(await email.templates());
          }}
        />
      )}
    </ModulePage>
  );
}

function NoticeRow({ row, picked, onPick, notReady, sigText }: { row: Row; picked: boolean; onPick: (on: boolean) => void; notReady: boolean; sigText: string | null }) {
  const { crewById } = useCrews();
  const { stop, ticket, message, last, changed, problem } = row;
  const crew = crewById(stop.crewId);
  const name = ticket?.customer || stop.event.title;
  const id = `notice-${stop.ticketId}`;
  return (
    <li className={`notice-row${problem ? " has-problem" : ""}${picked && !problem ? " is-picked" : ""}`}>
      <input id={id} type="checkbox" className="notice-check" checked={picked && !problem} disabled={!!problem} onChange={(e) => onPick(e.target.checked)} aria-label={`Send ${name} a notice`} />
      <div className="notice-main">
        <div className="notice-head">
          <label htmlFor={id} className="notice-name">
            {name}
          </label>
          <span className="notice-window">{formatWindow(stop.start, stop.end)}</span>
        </div>
        <div className="notice-meta">
          {stop.ticketNumber !== null && <Link to={`/tickets/${stop.ticketNumber}`}>#{stop.ticketNumber} {ticket?.title ?? ""}</Link>}
          {crew ? <CrewChip name={crew.name} color={crew.color} retired={!crew.active} /> : <span className="muted">No crew</span>}
          {stop.tentative ? <Badge tone="warn">Soft</Badge> : <Badge tone="good">Confirmed</Badge>}
          {stop.estimated && <Badge>Window estimated</Badge>}
          {last && !changed && <Badge tone="info">Told {SENT_AT.format(new Date(last.sentAt))}</Badge>}
          {last && changed && <Badge tone="warn">Window changed since the last notice</Badge>}
        </div>
        <div className="notice-to">{problem ? <span className="notice-warn">{problem} Add one on the ticket to include them.</span> : <span>To {ticket!.email}</span>}</div>
        {message && (
          <details className="notice-preview">
            <summary>Preview message</summary>
            <div className="notice-preview-body">
              <p className="notice-subject">{message.subject}</p>
              {paragraphsOf(message.body).map((p, i) => (
                <p key={i}>{p}</p>
              ))}
              {notReady && !problem && (
                <a className="btn btn--secondary btn--sm" href={mailtoHref(ticket!.email, message.subject, renderEmailText(message.body, sigText))}>
                  Open in my email app
                </a>
              )}
            </div>
          </details>
        )}
      </div>
    </li>
  );
}

/** Admins edit the day notice wording here (the template table, kind day_notice). */
function NoticeTemplateSheet({ value, sample, day, senderName, onClose, onSaved }: { value: EmailTemplate; sample: Row | null; day: Date; senderName: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const email = useEmail();
  const { company } = useSettings();
  const [t, setT] = useState<TemplateInput>(value.id === DEFAULT_DAY_NOTICE_TEMPLATE.id ? { ...value, id: undefined } : { ...value });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const values = sample?.ticket ? noticeValues({ stop: sample.stop, ticket: sample.ticket, day, crewName: sample.crewName, sender: { name: senderName }, company }) : NOTICE_SAMPLE_VALUES;
  const filled = fillNotice(t, values);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await email.saveTemplate({ ...t, kind: "day_notice", isDefault: true, active: true, trade: null });
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Day notice message"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save message"}
          </Button>
        </>
      }
    >
      <div className="notice-compose">
        <TextField label="Subject" value={t.subject} onChange={(e) => setT({ ...t, subject: e.target.value })} maxLength={200} />
        <TextAreaField label="Message" value={t.body} onChange={(e) => setT({ ...t, body: e.target.value })} rows={12} info="Leave a blank line between paragraphs. Your signature is added below automatically." />
        {filled.unknown.length > 0 && (
          <p className="notice-warn" role="alert">
            Not a known field: {filled.unknown.map((u) => `{{${u}}}`).join(", ")}. Check the spelling against the list below.
          </p>
        )}
        <details className="tpl-fields">
          <summary>Fields you can use</summary>
          <dl>
            {DAY_NOTICE_FIELDS.map((f) => (
              <div key={f.key}>
                <dt>
                  <code>{`{{${f.key}}}`}</code>
                </dt>
                <dd>{f.label}</dd>
              </div>
            ))}
          </dl>
        </details>
        <div className="tpl-preview" aria-label="Preview">
          <p className="notice-preview-label">{sample?.ticket ? `Preview for ${sample.ticket.customer}` : "Preview with a sample customer"}</p>
          <p className="notice-subject">{filled.subject}</p>
          {paragraphsOf(filled.body).map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

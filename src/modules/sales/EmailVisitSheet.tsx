import { useEffect, useMemo, useState } from "react";
import { SendingFrom } from "../../core/mailbox";
import { Link } from "react-router-dom";
import type { CalendarEvent } from "../../core/calendar";
import { useCurrentUser } from "../../core/currentUser";
import {
  EmailNotReadyError,
  fillTemplate,
  isEmail,
  mailtoHref,
  pickTemplate,
  renderEmailHtml,
  renderEmailText,
  useEmail,
  VISIT_MERGE_FIELDS,
  visitMergeValues,
  type EmailStatus,
  type EmailTemplate,
  type SentVisitEmail,
} from "../../core/email";
import { useSettings } from "../../core/settings";
import { renderSignatureHtml, renderSignatureText, useSignatures, type EmailSignature } from "../../core/signature";
import type { Ticket } from "../../core/tickets";
import { toBase64, visitIcs } from "../../core/visits";
import { Button, SelectField, Sheet, TextAreaField, TextField } from "../../ui";

interface Props {
  open: boolean;
  onClose: () => void;
  ticket: Ticket;
  visit: CalendarEvent;
  /** Name of the person going out, for {{visitor_name}}. Blank = the sender. */
  visitorName: string;
  onSent: (e: SentVisitEmail) => void;
}

const BLANK_LABEL = Object.fromEntries(VISIT_MERGE_FIELDS.map((f) => [f.key, f.label])) as Record<string, string>;
const ICS_NAME = "site-visit.ics";

/**
 * The site visit confirmation (S9): a draft filled in from the site visit template,
 * with the sender's signature and a calendar invite attached. Same path as estimate
 * emails: sent through the app once email is set up, otherwise opened in the
 * person's own email app and marked as sent, so it still shows on the ticket.
 */
export function EmailVisitSheet({ open, onClose, ticket, visit, visitorName, onSent }: Props) {
  const email = useEmail();
  const signatures = useSignatures();
  const user = useCurrentUser();
  const { company } = useSettings();

  const [templates, setTemplates] = useState<EmailTemplate[] | null>(null);
  const [status, setStatus] = useState<EmailStatus | null>(null);
  const [signature, setSignature] = useState<EmailSignature | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [to, setTo] = useState(ticket.email);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [copyMe, setCopyMe] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(null);
    setOpened(false);
    (async () => {
      try {
        const [ts, st, sig] = await Promise.all([email.templates(), email.status("site_visit"), user.id ? signatures.get(user.id) : Promise.resolve(null)]);
        if (!live) return;
        setTemplates(ts.filter((t) => t.kind === "site_visit"));
        setStatus(st);
        setSignature(sig);
      } catch (e) {
        if (live) setLoadError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [open, email, signatures, user.id]);

  const senderName = signature?.fullName.trim() || user.name;
  const values = useMemo(
    () =>
      visitMergeValues({
        ticket: { customer: ticket.customer, site: ticket.site, title: ticket.title },
        visit: { start: visit.start, end: visit.end, visitorName },
        sender: { name: senderName },
        company,
      }),
    [ticket, visit.start, visit.end, visitorName, senderName, company],
  );

  const chosen = templates ? (templates.find((t) => t.id === templateId) ?? pickTemplate(templates, ticket.trade, "site_visit")) : null;
  useEffect(() => {
    if (!open || !chosen) return;
    setTemplateId(chosen.id);
    setSubject(fillTemplate(chosen.subject, values, VISIT_MERGE_FIELDS).text);
    setBody(fillTemplate(chosen.body, values, VISIT_MERGE_FIELDS).text);
    setTo(ticket.email);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, chosen?.id, values]);

  const blanks = chosen ? [...new Set([...fillTemplate(chosen.subject, values, VISIT_MERGE_FIELDS).blank, ...fillTemplate(chosen.body, values, VISIT_MERGE_FIELDS).blank])] : [];
  const sigHtml = signature ? renderSignatureHtml(signature, company, { logoUrl: company.emailLogoUrl }) : null;
  const sigText = signature ? renderSignatureText(signature, company) : `${senderName}\n${company.name}`;
  const text = renderEmailText(body, sigText);
  const toProblem = to.trim() && !isEmail(to) ? "That doesn't look like an email address." : null;
  const canSend = isEmail(to) && subject.trim() !== "" && body.trim() !== "" && !busy;
  const notReady = status !== null && !status.ready;
  const senderEmail = user.email ?? signature?.email ?? null;

  const ics = () =>
    visitIcs({
      uid: visit.id,
      start: new Date(visit.start),
      end: new Date(visit.end),
      summary: `Site visit: ${company.name.trim() || "contractor"}`,
      location: ticket.site,
      description: [ticket.title, company.phone.trim() ? `Questions? Call ${company.phone.trim()}` : ""].filter(Boolean).join("\n"),
    });

  const base = () => ({ ticketId: ticket.id, eventId: visit.id, visitStart: visit.start, to: to.trim(), subject: subject.trim(), body });

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const sent = await email.sendVisit(
        {
          ...base(),
          visitEnd: visit.end,
          copyMe,
          html: renderEmailHtml(body, sigHtml),
          text,
          replyTo: signature?.email || user.email || null,
          fromName: [senderName, company.name.trim()].filter(Boolean).join(" · "),
          senderEmail,
          ics: { filename: ICS_NAME, base64: toBase64(ics()) },
        },
        user.id,
      );
      onSent(sent);
    } catch (e) {
      if (e instanceof EmailNotReadyError) {
        setStatus({ ready: false, reason: e.message });
        setError("Sending from the app isn't switched on yet. Use your own email app below, then mark it as sent.");
      } else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function openInMailApp() {
    setError(null);
    setOpened(true);
    try {
      const url = URL.createObjectURL(new Blob([ics()], { type: "text/calendar" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = ICS_NAME;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      /* the invite is optional */
    }
    window.location.href = mailtoHref(to, subject, text);
  }

  async function markSent() {
    setBusy(true);
    setError(null);
    try {
      onSent(await email.logVisitManual(base(), user.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const footer = notReady ? (
    <>
      <Button onClick={onClose}>Not now</Button>
      <Button disabled={!isEmail(to) || busy} onClick={openInMailApp}>
        Open in my email app
      </Button>
      <Button variant="primary" disabled={!isEmail(to) || busy} onClick={() => void markSent()}>
        {busy ? "Saving…" : "Mark as sent"}
      </Button>
    </>
  ) : (
    <>
      <Button onClick={onClose}>Not now</Button>
      <Button variant="primary" disabled={!canSend || status === null} onClick={() => void send()}>
        {busy ? "Sending…" : "Send confirmation"}
      </Button>
    </>
  );

  return (
    <Sheet open={open} onClose={onClose} title={`Confirm the visit with ${ticket.customer}`} footer={footer}>
      {loadError ? (
        <p className="settings-error" role="alert">
          Couldn't load the email templates: {loadError}
        </p>
      ) : !templates || !status ? (
        <p className="settings-help">Loading…</p>
      ) : !chosen ? (
        <p className="settings-error" role="alert">
          There's no site visit email template yet. An admin can add one in Settings, under Email templates.
        </p>
      ) : (
        <div className="email-compose">
          <SendingFrom status={status} />
          {notReady && (
            <div className="email-notice" role="status">
              <strong>Sending from the app isn't switched on yet.</strong> Open this draft in your own email app (the calendar invite downloads so you can attach it), send
              it there, then press Mark as sent to log it on the ticket.
              {status.reason && <span className="email-notice-why"> {status.reason}</span>}
            </div>
          )}
          {opened && notReady && <p className="settings-help">Your email app should have opened with the draft. Send it there, then press Mark as sent.</p>}
          {templates.filter((t) => t.active).length > 1 && (
            <SelectField label="Template" value={templateId} onChange={(e) => setTemplateId(e.target.value)} info="Admins edit the templates in Settings. A template for this job's trade is picked first.">
              {templates
                .filter((t) => t.active)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.trade ? ` (${t.trade})` : ""}
                  </option>
                ))}
            </SelectField>
          )}
          <TextField
            label="To"
            type="email"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            error={toProblem ?? undefined}
            hint={!ticket.email ? "This customer has no email on file. Type it here, or add it on the ticket so it's saved." : undefined}
          />
          <TextField label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
          <TextAreaField label="Message" value={body} onChange={(e) => setBody(e.target.value)} rows={12} info="Edit anything you like. Leave a blank line between paragraphs. Your signature is added below." />
          {blanks.length > 0 && (
            <p className="email-warning" role="alert">
              Check the wording: {blanks.map((b) => BLANK_LABEL[b]?.toLowerCase() ?? b).join(", ")} {blanks.length === 1 ? "is" : "are"} blank, so the template left a gap.
            </p>
          )}
          {!notReady && (
            <label className="est-check">
              <input type="checkbox" checked={copyMe} onChange={(e) => setCopyMe(e.target.checked)} disabled={!senderEmail} /> Send me a copy
              {senderEmail ? ` (${senderEmail})` : ""}
            </label>
          )}
          <div className="email-extras">
            <p className="email-attach">Attached: {ICS_NAME} (adds the visit to the customer's calendar)</p>
            <div className="email-sig">
              <p className="email-sig-label">Signature</p>
              <pre className="email-sig-text">{sigText}</pre>
              {!signature && (
                <p className="settings-help">
                  You haven't set up a signature yet, so a plain one is used. <Link to="/signature">Set up your signature</Link>.
                </p>
              )}
            </div>
          </div>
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

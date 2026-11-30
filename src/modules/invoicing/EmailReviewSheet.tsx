import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useCurrentUser } from "../../core/currentUser";
import {
  EmailNotReadyError,
  isEmail,
  mailtoHref,
  pickTemplate,
  REVIEW_MERGE_FIELDS,
  useEmail,
  type EmailStatus,
  type EmailTemplate,
  type SentReviewRequest,
} from "../../core/email";
import { SendingFrom } from "../../core/mailbox";
import { useSettings } from "../../core/settings";
import { useSignatures, type EmailSignature } from "../../core/signature";
import { Button, Sheet, TextAreaField, TextField } from "../../ui";
import { fillReview, reviewEmailParts, type ReviewTicket } from "./reviewRequest";

interface Props {
  open: boolean;
  onClose: () => void;
  ticket: ReviewTicket;
  onSent: (r: SentReviewRequest) => void;
}

const BLANK_LABEL = Object.fromEntries(REVIEW_MERGE_FIELDS.map((f) => [f.key, f.label])) as Record<string, string>;

/**
 * The Google review request (I5), sent by hand: the review request template filled in for this
 * customer, with the sender's signature. Sent through the app once email is set up, otherwise
 * opened in the person's own email app and marked as sent, so it still shows on the ticket.
 */
export function EmailReviewSheet({ open, onClose, ticket, onSent }: Props) {
  const email = useEmail();
  const signatures = useSignatures();
  const user = useCurrentUser();
  const { company } = useSettings();

  const [template, setTemplate] = useState<EmailTemplate | null | undefined>(undefined);
  const [status, setStatus] = useState<EmailStatus | null>(null);
  const [signature, setSignature] = useState<EmailSignature | null>(null);
  const [to, setTo] = useState(ticket.email);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [blank, setBlank] = useState<string[]>([]);
  const [copyMe, setCopyMe] = useState(false);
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
        const [ts, st, sig] = await Promise.all([email.templates(), email.status("review_request"), user.id ? signatures.get(user.id) : Promise.resolve(null)]);
        if (!live) return;
        const t = pickTemplate(ts, ticket.trade, "review_request");
        const senderName = sig?.fullName.trim() || user.name;
        setTemplate(t);
        setStatus(st);
        setSignature(sig);
        setTo(ticket.email);
        if (t) {
          const filled = fillReview(t, ticket, senderName, company);
          setSubject(filled.subject);
          setBody(filled.body);
          setBlank(filled.blank);
        }
      } catch (e) {
        if (live) setLoadError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [open, email, signatures, user.id, user.name, ticket, company]);

  const senderName = signature?.fullName.trim() || user.name;
  const parts = reviewEmailParts(body, signature, senderName, company);
  const toProblem = to.trim() && !isEmail(to) ? "That doesn't look like an email address." : null;
  const canSend = isEmail(to) && subject.trim() !== "" && body.trim() !== "" && !busy;
  const notReady = status !== null && !status.ready;
  const senderEmail = user.email ?? signature?.email ?? null;
  const noLink = !company.googleReviewUrl.trim();
  // A missing review link already has its own warning.
  const gaps = blank.filter((b) => b !== "review_link" || !noLink);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const sent = await email.sendReview(
        {
          ticketId: ticket.id,
          auto: false,
          to: to.trim(),
          copyMe,
          subject: subject.trim(),
          body,
          html: parts.html,
          text: parts.text,
          replyTo: signature?.email || user.email || null,
          fromName: [senderName, company.name.trim()].filter(Boolean).join(" · "),
          senderEmail,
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

  async function markSent() {
    setBusy(true);
    setError(null);
    try {
      onSent(await email.logReviewManual({ ticketId: ticket.id, to: to.trim(), subject: subject.trim(), body }, user.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const footer = notReady ? (
    <>
      <Button onClick={onClose}>Not now</Button>
      <Button disabled={!isEmail(to) || busy} onClick={() => (setOpened(true), (window.location.href = mailtoHref(to, subject, parts.text)))}>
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
        {busy ? "Sending…" : "Send review request"}
      </Button>
    </>
  );

  return (
    <Sheet open={open} onClose={onClose} title={`Ask ${ticket.customer} for a Google review`} footer={footer}>
      {loadError ? (
        <p className="settings-error" role="alert">
          Couldn't load the email template: {loadError}
        </p>
      ) : template === undefined || !status ? (
        <p className="settings-help">Loading…</p>
      ) : !template ? (
        <p className="settings-error" role="alert">
          There's no review request template yet. An admin can add one in Settings, under Email templates.
        </p>
      ) : (
        <div className="email-compose">
          <SendingFrom status={status} />
          {noLink && (
            <p className="email-warning" role="alert">
              Your Google review link isn't set up, so the message has no link to follow. An admin can paste it in <Link to="/settings">Settings</Link>, under Company profile.
            </p>
          )}
          {notReady && (
            <div className="email-notice" role="status">
              <strong>Sending from the app isn't switched on yet.</strong> Open this draft in your own email app, send it there, then press Mark as sent to log it on the ticket.
              {status.reason && <span className="email-notice-why"> {status.reason}</span>}
            </div>
          )}
          {opened && notReady && <p className="settings-help">Your email app should have opened with the draft. Send it there, then press Mark as sent.</p>}
          <TextField
            label="To"
            type="email"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            error={toProblem ?? undefined}
            hint={!ticket.email ? "This customer has no email on file. Type it here, or add it on the ticket so it's saved." : undefined}
          />
          <TextField label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
          <TextAreaField
            label="Message"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={12}
            info="Edit anything you like. Leave a blank line between paragraphs. Your signature is added below."
          />
          {gaps.length > 0 && (
            <p className="email-warning" role="alert">
              Check the wording: {gaps.map((b) => BLANK_LABEL[b]?.toLowerCase() ?? b).join(", ")} {gaps.length === 1 ? "is" : "are"} blank, so the template left a gap.
            </p>
          )}
          {!notReady && (
            <label className="est-check">
              <input type="checkbox" checked={copyMe} onChange={(e) => setCopyMe(e.target.checked)} disabled={!senderEmail} /> Send me a copy
              {senderEmail ? ` (${senderEmail})` : ""}
            </label>
          )}
          <div className="email-extras">
            <div className="email-sig">
              <p className="email-sig-label">Signature</p>
              <pre className="email-sig-text">{parts.sigText}</pre>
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

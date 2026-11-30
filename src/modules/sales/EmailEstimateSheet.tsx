import { useEffect, useMemo, useState } from "react";
import { SendingFrom } from "../../core/mailbox";
import { Link } from "react-router-dom";
import { useCurrentUser } from "../../core/currentUser";
import {
  EmailNotReadyError,
  fillTemplate,
  isEmail,
  mailtoHref,
  MERGE_FIELDS,
  mergeValues,
  pickTemplate,
  renderEmailHtml,
  renderEmailText,
  useEmail,
  type EmailStatus,
  type EmailTemplate,
  type SentEmail,
} from "../../core/email";
import { documentFileName, downloadEstimatePdf, estimatePdf, logoAsPng, type EstimateDocument } from "../../core/estimate";
import { useSettings } from "../../core/settings";
import { renderSignatureHtml, renderSignatureText, useSignatures, type EmailSignature } from "../../core/signature";
import { movesFor, useTickets, type Ticket } from "../../core/tickets";
import { Button, SelectField, Sheet, TextAreaField, TextField } from "../../ui";

export type PdfAttachment = { filename: string; base64: string } | null;

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

interface Props {
  open: boolean;
  onClose: () => void;
  doc: EstimateDocument;
  estimateId: string;
  ticket: Ticket;
  /** After a send or a manual "mark as sent": the logged email and whether the ticket moved to Estimate sent. */
  onSent: (e: SentEmail, moved: boolean) => void;
  /** Makes the PDF to attach. Tests pass a stub; the app builds the real PDF. */
  makePdf?: (doc: EstimateDocument) => Promise<PdfAttachment>;
  /** The customer's private signing link for this version (S7), filled into {{signing_link}}. */
  signingLink?: string;
}

const BLANK_LABEL = Object.fromEntries(MERGE_FIELDS.map((f) => [f.key, f.label])) as Record<string, string>;

/**
 * The estimate email (S6): a draft filled in from the template for this job, for this
 * customer, with the sender's signature and the PDF attached. The person reviews and
 * edits it, then sends. Sending logs it on the ticket and moves an Estimating ticket
 * to Estimate sent. Until the email service is set up, it offers the person's own
 * email app and a "Mark as sent" button instead.
 */
export function EmailEstimateSheet({ open, onClose, doc, estimateId, ticket, onSent, makePdf, signingLink }: Props) {
  const email = useEmail();
  const signatures = useSignatures();
  const tickets = useTickets();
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

  // Load templates, the service status and the sender's signature each time the sheet opens.
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(null);
    setOpened(false);
    (async () => {
      try {
        const [ts, st, sig] = await Promise.all([email.templates(), email.status(), user.id ? signatures.get(user.id) : Promise.resolve(null)]);
        if (!live) return;
        setTemplates(ts.filter((t) => t.kind === "estimate"));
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
    () => mergeValues({ doc, ticket: { customer: ticket.customer, site: ticket.site, scope: ticket.scope }, sender: { name: senderName }, company, signingLink }),
    [doc, ticket, senderName, company, signingLink],
  );

  // Fill the draft from the job's template once everything is loaded (and again if another template is picked).
  const chosen = templates ? (templates.find((t) => t.id === templateId) ?? pickTemplate(templates, ticket.trade)) : null;
  useEffect(() => {
    if (!open || !chosen) return;
    setTemplateId(chosen.id);
    setSubject(fillTemplate(chosen.subject, values).text);
    setBody(fillTemplate(chosen.body, values).text);
    setTo(ticket.email);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, chosen?.id, values]);

  const blanks = chosen ? [...new Set([...fillTemplate(chosen.subject, values).blank, ...fillTemplate(chosen.body, values).blank])] : [];
  const sigHtml = signature ? renderSignatureHtml(signature, company, { logoUrl: company.emailLogoUrl }) : null;
  const sigText = signature ? renderSignatureText(signature, company) : `${senderName}\n${company.name}`;
  const text = renderEmailText(body, sigText);
  const toProblem = to.trim() && !isEmail(to) ? "That doesn't look like an email address." : null;
  const canSend = isEmail(to) && subject.trim() !== "" && body.trim() !== "" && !busy && doc.version !== null;
  const notReady = status !== null && !status.ready;
  const senderEmail = user.email ?? signature?.email ?? null;

  const buildPdf = makePdf ?? (async (d: EstimateDocument) => ({ filename: documentFileName(d), base64: await blobToBase64(await estimatePdf(d, { logo: await logoAsPng(company.logoDataUrl) })) }));

  /** Moves an Estimating ticket to Estimate sent when this role may; true when it moved. */
  async function moveToSent(): Promise<boolean> {
    if (ticket.stage !== "estimating") return false;
    const ts = await tickets.transitions();
    if (!movesFor(user.role, ticket.stage, ts).some((t) => t.to === "estimate_sent")) return false;
    await tickets.move(ticket.id, "estimate_sent");
    return true;
  }

  const base = () => ({ ticketId: ticket.id, estimateId, version: doc.version!, total: doc.total, to: to.trim(), subject: subject.trim(), body });

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const pdf = await buildPdf(doc);
      const sent = await email.sendEstimate(
        { ...base(), copyMe, html: renderEmailHtml(body, sigHtml), text, replyTo: signature?.email || user.email || null, fromName: [senderName, company.name.trim()].filter(Boolean).join(" · "), senderEmail, pdf },
        user.id,
      );
      onSent(sent, await moveToSent());
    } catch (e) {
      if (e instanceof EmailNotReadyError) {
        setStatus({ ready: false, reason: e.message });
        setError("Sending from the app isn't switched on yet. Use your own email app below, then mark it as sent.");
      } else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function openInMailApp() {
    setError(null);
    setOpened(true);
    try {
      await downloadEstimatePdf(doc, documentFileName(doc), { logo: await logoAsPng(company.logoDataUrl) });
    } catch {
      /* the person can still download it from the page */
    }
    window.location.href = mailtoHref(to, subject, text);
  }

  async function markSent() {
    setBusy(true);
    setError(null);
    try {
      const sent = await email.logManual(base(), user.id);
      onSent(sent, await moveToSent());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const footer = notReady ? (
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button disabled={!isEmail(to) || busy} onClick={() => void openInMailApp()}>
        Open in my email app
      </Button>
      <Button variant="primary" disabled={!isEmail(to) || busy || doc.version === null} onClick={() => void markSent()}>
        {busy ? "Saving…" : "Mark as sent"}
      </Button>
    </>
  ) : (
    <>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!canSend || status === null} onClick={() => void send()}>
        {busy ? "Sending…" : "Send email"}
      </Button>
    </>
  );

  return (
    <Sheet open={open} onClose={onClose} title={`Email estimate to ${ticket.customer}`} footer={footer}>
      {loadError ? (
        <p className="settings-error" role="alert">
          Couldn't load the email templates: {loadError}
        </p>
      ) : !templates || !status ? (
        <p className="settings-help">Loading…</p>
      ) : (
        <div className="email-compose">
          <SendingFrom status={status} />
          {notReady && (
            <div className="email-notice" role="status">
              <strong>Sending from the app isn't switched on yet.</strong> Open this draft in your own email app (the PDF downloads so you can attach it), send it there, then
              press Mark as sent to log it on the ticket.
              {status.reason && <span className="email-notice-why"> {status.reason}</span>}
            </div>
          )}
          {opened && notReady && <p className="settings-help">Your email app should have opened with the draft. Attach the downloaded PDF, send it, then press Mark as sent.</p>}
          {templates.length > 1 && (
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
          <TextAreaField label="Message" value={body} onChange={(e) => setBody(e.target.value)} rows={14} info="Edit anything you like. Leave a blank line between paragraphs. Your signature is added below." />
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
            <p className="email-attach">
              Attached: {documentFileName(doc)}
            </p>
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

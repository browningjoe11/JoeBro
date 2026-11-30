import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useCurrentUser } from "../../core/currentUser";
import {
  EmailNotReadyError,
  fillTemplate,
  INVOICE_MERGE_FIELDS,
  invoiceMergeValues,
  REMINDER_MERGE_FIELDS,
  reminderMergeValues,
  isEmail,
  mailtoHref,
  pickTemplate,
  renderEmailHtml,
  renderEmailText,
  useEmail,
  type EmailStatus,
  type EmailTemplate,
  type InvoiceMailKind,
  type MergeField,
  type SentInvoiceEmail,
} from "../../core/email";
import { logoAsPng } from "../../core/estimate";
import { balanceOf, downloadInvoicePdf, isoDate, invoiceFileName, invoicePdf, type Invoice, type InvoiceDocument } from "../../core/invoice";
import { SendingFrom } from "../../core/mailbox";
import { useSettings } from "../../core/settings";
import { renderSignatureHtml, renderSignatureText, useSignatures, type EmailSignature } from "../../core/signature";
import type { Ticket } from "../../core/tickets";
import { Button, SelectField, Sheet, TextAreaField, TextField } from "../../ui";
import { blobToBase64, type PdfAttachment } from "../sales/EmailEstimateSheet";

interface Props {
  open: boolean;
  onClose: () => void;
  invoice: Invoice;
  /** The invoice as the customer sees it (always the itemized or summary view on screen). */
  doc: InvoiceDocument;
  ticket: Ticket;
  onSent: (e: SentInvoiceEmail) => void;
  /** Makes the PDF to attach. Tests pass a stub; the app builds the real PDF. */
  makePdf?: (doc: InvoiceDocument) => Promise<PdfAttachment>;
  /** "reminder" makes it a payment reminder (I3) from the reminder template. Defaults to the invoice email (I2). */
  kind?: InvoiceMailKind;
  /** YYYY-MM-DD for the days past due; tests pin it. */
  today?: string;
}

const BLANK_LABEL = Object.fromEntries(REMINDER_MERGE_FIELDS.map((f) => [f.key, f.label])) as Record<string, string>;

/**
 * The invoice email (I2): a draft filled in from the invoice template for this customer and
 * the work done, with the amount due, the due date, the sender's signature and the invoice PDF
 * attached. Same path as estimate emails: sent through the app once email is set up, otherwise
 * opened in the person's own email app and marked as sent, so it still shows on the ticket.
 */
export function EmailInvoiceSheet({ open, onClose, invoice, doc, ticket, onSent, makePdf, kind = "invoice", today }: Props) {
  const reminder = kind === "reminder";
  const templateKind = reminder ? "invoice_reminder" : "invoice";
  const FIELDS: readonly MergeField[] = reminder ? REMINDER_MERGE_FIELDS : INVOICE_MERGE_FIELDS;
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
        const [ts, st, sig] = await Promise.all([email.templates(), email.status(templateKind), user.id ? signatures.get(user.id) : Promise.resolve(null)]);
        if (!live) return;
        setTemplates(ts.filter((t) => t.kind === templateKind));
        setStatus(st);
        setSignature(sig);
      } catch (e) {
        if (live) setLoadError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [open, email, signatures, user.id, templateKind]);

  const balance = balanceOf(invoice);
  const senderName = signature?.fullName.trim() || user.name;
  const day = today ?? isoDate();
  const values: Record<string, string> = useMemo(() => {
    const source = {
      invoice: { number: invoice.number, title: invoice.title, notes: invoice.notes, total: invoice.total, balance, dueOn: invoice.dueOn },
      ticket: { customer: ticket.customer, site: ticket.site, scope: ticket.scope },
      sender: { name: senderName },
      company,
    };
    return reminder ? reminderMergeValues({ ...source, today: day }) : invoiceMergeValues(source);
  }, [invoice.number, invoice.title, invoice.notes, invoice.total, invoice.dueOn, balance, ticket, senderName, company, reminder, day]);

  const chosen = templates ? (templates.find((t) => t.id === templateId) ?? pickTemplate(templates, ticket.trade, templateKind)) : null;
  useEffect(() => {
    if (!open || !chosen) return;
    setTemplateId(chosen.id);
    setSubject(fillTemplate(chosen.subject, values, FIELDS).text);
    setBody(fillTemplate(chosen.body, values, FIELDS).text);
    setTo(ticket.email);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, chosen?.id, values]);

  const blanks = chosen
    ? [...new Set([...fillTemplate(chosen.subject, values, FIELDS).blank, ...fillTemplate(chosen.body, values, FIELDS).blank])]
    : [];
  const sigHtml = signature ? renderSignatureHtml(signature, company, { logoUrl: company.emailLogoUrl }) : null;
  const sigText = signature ? renderSignatureText(signature, company) : `${senderName}\n${company.name}`;
  const text = renderEmailText(body, sigText);
  const toProblem = to.trim() && !isEmail(to) ? "That doesn't look like an email address." : null;
  const canSend = isEmail(to) && subject.trim() !== "" && body.trim() !== "" && !busy;
  const notReady = status !== null && !status.ready;
  const senderEmail = user.email ?? signature?.email ?? null;
  const fileName = invoiceFileName(doc);

  const buildPdf = makePdf ?? (async (d: InvoiceDocument) => ({ filename: invoiceFileName(d), base64: await blobToBase64(await invoicePdf(d, { logo: await logoAsPng(company.logoDataUrl) })) }));

  const base = () => ({
    kind,
    invoiceId: invoice.id,
    ticketId: invoice.ticketId,
    invoiceNumber: invoice.number,
    amountDue: balance,
    dueOn: invoice.dueOn,
    to: to.trim(),
    subject: subject.trim(),
    body,
  });

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const sent = await email.sendInvoice(
        {
          ...base(),
          copyMe,
          html: renderEmailHtml(body, sigHtml),
          text,
          replyTo: signature?.email || user.email || null,
          fromName: [senderName, company.name.trim()].filter(Boolean).join(" · "),
          senderEmail,
          pdf: await buildPdf(doc),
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

  async function openInMailApp() {
    setError(null);
    setOpened(true);
    try {
      await downloadInvoicePdf(doc, fileName, { logo: await logoAsPng(company.logoDataUrl) });
    } catch {
      /* they can still download it from the page */
    }
    window.location.href = mailtoHref(to, subject, text);
  }

  async function markSent() {
    setBusy(true);
    setError(null);
    try {
      onSent(await email.logInvoiceManual(base(), user.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const footer = notReady ? (
    <>
      <Button onClick={onClose}>Not now</Button>
      <Button disabled={!isEmail(to) || busy} onClick={() => void openInMailApp()}>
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
        {busy ? "Sending…" : reminder ? "Send reminder" : "Send invoice"}
      </Button>
    </>
  );

  return (
    <Sheet open={open} onClose={onClose} title={reminder ? `Payment reminder for invoice ${invoice.number} to ${ticket.customer}` : `Email invoice ${invoice.number} to ${ticket.customer}`} footer={footer}>
      {loadError ? (
        <p className="settings-error" role="alert">
          Couldn't load the email templates: {loadError}
        </p>
      ) : !templates || !status ? (
        <p className="settings-help">Loading…</p>
      ) : !chosen ? (
        <p className="settings-error" role="alert">
          There's no {reminder ? "payment reminder" : "invoice email"} template yet. An admin can add one in Settings, under Email templates.
        </p>
      ) : (
        <div className="email-compose">
          <SendingFrom status={status} />
          {reminder && (
            <p className="settings-help" data-testid="reminder-facts">
              Balance {values.amount_due} · invoice {invoice.number} {values.due_status}.
            </p>
          )}
          {notReady && (
            <div className="email-notice" role="status">
              <strong>Sending from the app isn't switched on yet.</strong> Open this draft in your own email app (the invoice PDF downloads so you can attach it), send it
              there, then press Mark as sent to log it on the ticket.
              {status.reason && <span className="email-notice-why"> {status.reason}</span>}
            </div>
          )}
          {opened && notReady && <p className="settings-help">Your email app should have opened with the draft. Attach the PDF, send it there, then press Mark as sent.</p>}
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
          <TextAreaField
            label="Message"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={14}
            info="Edit anything you like. Leave a blank line between paragraphs. Your signature is added below. The work done comes from the invoice's notes."
          />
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
            <p className="email-attach">Attached: {fileName}</p>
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

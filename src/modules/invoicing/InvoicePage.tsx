import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ModulePage } from "../../core/ModulePage";
import { useCurrentUser } from "../../core/currentUser";
import { useEmail, type InvoiceMailKind, type SentInvoiceEmail, type SentReviewRequest } from "../../core/email";
import { logoAsPng, type DetailLevel } from "../../core/estimate";
import {
  balanceOf,
  buildInvoiceDocument,
  canEditInvoices,
  checkDueDate,
  checkPayment,
  checkVoidReason,
  downloadInvoicePdf,
  invoiceFileName,
  invoiceState,
  isoDate,
  methodLabel,
  PAYMENT_METHODS,
  STATE_LABELS,
  useInvoices,
  type Invoice,
  type Payment,
  type PaymentMethod,
} from "../../core/invoice";
import { useSettings } from "../../core/settings";
import { useSignatures } from "../../core/signature";
import { STAGE_LABELS, useTickets, type Ticket } from "../../core/tickets";
import { Badge, Button, Section, SelectField, Sheet, TextAreaField, TextField } from "../../ui";
import { formatMoney } from "../sales/format";
import { formatDay, STATE_TONES } from "./format";
import { EmailInvoiceSheet } from "./EmailInvoiceSheet";
import { InvoiceSheet } from "./InvoiceSheet";
import { EmailReviewSheet } from "./EmailReviewSheet";
import { sendAutoReview, type AutoReviewOutcome } from "./reviewRequest";

const sentAt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** /invoicing/:number?detail=itemized|summary: the customer invoice, its PDF, due date and payments. */
export function InvoicePage() {
  const { number = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const invoices = useInvoices();
  const tickets = useTickets();
  const email = useEmail();
  const { company } = useSettings();
  const signatures = useSignatures();
  const user = useCurrentUser();
  const { role, id: actorId } = user;
  const canEdit = canEditInvoices(role);

  const [invoice, setInvoice] = useState<Invoice | null | undefined>(undefined);
  const [payments, setPayments] = useState<Payment[]>([]);
  /** The ticket's other invoices, for a part invoice's payment schedule (I4). */
  const [siblings, setSiblings] = useState<Invoice[]>([]);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [emailing, setEmailing] = useState<InvoiceMailKind | null>(null);
  const [mails, setMails] = useState<SentInvoiceEmail[]>([]);
  const [sentNotice, setSentNotice] = useState<string | null>(null);
  /** I5: the job was just paid in full and closed; what happened to the review request. */
  const [closed, setClosed] = useState<{ ticketNumber: number; review: AutoReviewOutcome | "sending" } | null>(null);
  const [asking, setAsking] = useState(false);

  const load = useCallback(async (): Promise<Ticket | null> => {
    try {
      const inv = await invoices.get(Number(number));
      if (!inv) {
        setInvoice(null);
        return null;
      }
      const [pays, list, sent, others] = await Promise.all([
        invoices.payments(inv.id),
        tickets.list(),
        email.invoiceEmails(inv.id).catch(() => [] as SentInvoiceEmail[]),
        inv.part ? invoices.list({ ticketId: inv.ticketId }) : Promise.resolve([] as Invoice[]),
      ]);
      setMails(sent);
      setSiblings(others);
      const summary = list.find((t) => t.id === inv.ticketId);
      const fresh = summary ? await tickets.get(summary.number) : null;
      setTicket(fresh);
      setPayments(pays);
      setInvoice(inv);
      setLoadError(null);
      return fresh;
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, [invoices, tickets, email, number]);

  // I5: the payment that pays the job in full closes the ticket (the database moves it to Paid);
  // then the customer gets the Google review request on its own.
  async function afterPayment() {
    const wasPaid = ticket?.stage === "paid";
    const fresh = await load();
    if (!fresh || wasPaid || fresh.stage !== "paid") return;
    setClosed({ ticketNumber: fresh.number, review: "sending" });
    const review = await sendAutoReview({ ticket: fresh, company, sender: { id: user.id, name: user.name, email: user.email ?? null }, email, signatures });
    setClosed({ ticketNumber: fresh.number, review });
  }
  useEffect(() => {
    void load();
  }, [load]);

  const detail: DetailLevel = params.get("detail") === "summary" ? "summary" : "itemized";
  const doc = useMemo(
    () =>
      invoice
        ? buildInvoiceDocument({
            invoice,
            payments,
            ticket: ticket ? { number: ticket.number, customer: ticket.customer, site: ticket.site, phone: ticket.phone, email: ticket.email } : null,
            company,
            detail,
            siblings,
          })
        : null,
    [invoice, payments, ticket, company, detail, siblings],
  );

  async function download() {
    if (!doc) return;
    setPdfBusy(true);
    setPdfError(null);
    try {
      await downloadInvoicePdf(doc, invoiceFileName(doc), { logo: await logoAsPng(company.logoDataUrl) });
    } catch (e) {
      setPdfError(e instanceof Error ? e.message : String(e));
    } finally {
      setPdfBusy(false);
    }
  }

  // ?remind=1 (the dashboard's Send reminder) opens the reminder draft straight away, once.
  const wantsReminder = params.get("remind") === "1";
  useEffect(() => {
    if (!wantsReminder || !invoice || !ticket) return;
    const p = new URLSearchParams(params);
    p.delete("remind");
    setParams(p, { replace: true });
    if (canEdit && invoice.status === "open" && balanceOf(invoice) > 0) setEmailing("reminder");
  }, [wantsReminder, invoice, ticket, canEdit, params, setParams]);

  if (loadError) {
    return (
      <ModulePage title="Invoice" description="">
        <p className="settings-error" role="alert">
          Couldn't load the invoice: {loadError}
        </p>
      </ModulePage>
    );
  }
  if (invoice === undefined) return <ModulePage title="Invoice" description="Loading…" />;
  if (invoice === null || !doc) {
    return (
      <ModulePage title="Invoice not found" description="It may not exist, or your role can't open it.">
        <p className="back-link">
          <Link to="/invoicing">← All invoices</Link>
        </p>
      </ModulePage>
    );
  }

  const state = invoiceState(invoice);
  const balance = balanceOf(invoice);
  const open = invoice.status === "open";
  // I3: a reminder can go out for any open invoice with money still owed.
  const canRemind = canEdit && open && !!ticket && balance > 0;
  const invoiceMails = mails.filter((m) => m.kind !== "reminder");
  const reminders = mails.filter((m) => m.kind === "reminder");
  return (
    <ModulePage title={`Invoice ${invoice.number}: ${invoice.title}`} description={ticket ? `${ticket.customer} · ticket #${ticket.number}` : "Customer invoice"}>
      <p className="back-link estdoc-noprint">
        <Link to="/invoicing">← All invoices</Link>
        {ticket && (
          <>
            {" · "}
            <Link to={`/tickets/${ticket.number}`}>Ticket #{ticket.number}</Link>
          </>
        )}
      </p>

      <div className="inv-status estdoc-noprint">
        <Badge tone={STATE_TONES[state]}>{STATE_LABELS[state]}</Badge>
        {doc.partName && <span data-testid="part-name">{doc.partName}</span>}
        {open && (
          <span>
            Balance <strong data-testid="balance">{formatMoney(balance)}</strong> of {formatMoney(invoice.total)} · due {formatDay(invoice.dueOn)}
          </span>
        )}
        {invoiceMails[0] && (
          <span className="settings-help" data-testid="last-emailed">
            {invoiceMails[0].method === "manual" ? "Marked as sent" : "Emailed"} to {invoiceMails[0].to} on {sentAt.format(new Date(invoiceMails[0].sentAt))}
            {invoiceMails.length > 1 ? ` (${invoiceMails.length} times in all)` : ""}
          </span>
        )}
        {reminders[0] && (
          <span className="settings-help" data-testid="last-reminder">
            Last reminder {sentAt.format(new Date(reminders[0].sentAt))} to {reminders[0].to}
            {reminders[0].daysPastDue ? `, ${reminders[0].daysPastDue} ${reminders[0].daysPastDue === 1 ? "day" : "days"} past due` : ""}
            {reminders.length > 1 ? ` (${reminders.length} reminders in all)` : ""}
          </span>
        )}
        {open && balance <= 0 && invoice.part && doc.paymentSchedule.length > 0 && (
          <span className="settings-help">This part is paid.</span>
        )}
        {open && balance <= 0 && ticket?.stage === "paid" && !closed && <span className="settings-help">The job is paid and the ticket is closed.</span>}
      </div>

      <div className="estdoc-toolbar estdoc-noprint">
        <SelectField
          label="Show the customer"
          value={detail}
          onChange={(e) => {
            const p = new URLSearchParams(params);
            p.set("detail", e.target.value);
            setParams(p, { replace: true });
          }}
          info="Itemized lists every line with its quantity and price. The summary shows one price for labor, materials, additional items and onsite work. Your cost and markup never show."
        >
          <option value="itemized">Every line, itemized</option>
          <option value="summary">Summary by part</option>
        </SelectField>
        <div className="estdoc-actions">
          {canEdit && open && ticket && (
            <Button variant={canRemind ? "secondary" : "primary"} onClick={() => (setSentNotice(null), setEmailing("invoice"))}>
              Email customer
            </Button>
          )}
          {canRemind && (
            <Button variant="primary" onClick={() => (setSentNotice(null), setEmailing("reminder"))}>
              Send reminder
            </Button>
          )}
          <Button variant={canEdit && open && ticket ? "secondary" : "primary"} disabled={pdfBusy} onClick={() => void download()}>
            {pdfBusy ? "Making PDF…" : "Download PDF"}
          </Button>
          <Button onClick={() => window.print()}>Print</Button>
        </div>
      </div>
      {closed && (
        <div className="settings-notice estdoc-noprint inv-closed" role="status" data-testid="job-closed">
          <p>
            <strong>Paid in full.</strong> Ticket <Link to={`/tickets/${closed.ticketNumber}`}>#{closed.ticketNumber}</Link> is closed as {STAGE_LABELS.paid}.
          </p>
          {closed.review === "sending" ? (
            <p>Sending the customer a Google review request…</p>
          ) : "sent" in closed.review ? (
            <p>A Google review request is on its way to {closed.review.sent.to}. It's on the ticket's history.</p>
          ) : (
            <p>
              No review request went out: {closed.review.skipped}{" "}
              {canEdit && ticket && (
                <Button size="sm" variant="secondary" onClick={() => setAsking(true)}>
                  Send review request
                </Button>
              )}
            </p>
          )}
        </div>
      )}
      {sentNotice && (
        <p className="settings-notice estdoc-noprint" role="status">
          {sentNotice}
        </p>
      )}
      {pdfError && (
        <p className="settings-error estdoc-noprint" role="alert">
          Couldn't make the PDF: {pdfError}
        </p>
      )}

      <div className="estdoc-stage">
        <InvoiceSheet doc={doc} logoUrl={company.logoDataUrl} />
      </div>

      <div className="estdoc-noprint">
        <PaymentsSection invoice={invoice} payments={payments} canEdit={canEdit && open} actorId={actorId} onChanged={afterPayment} />
        {canEdit && open && <DetailsSection invoice={invoice} onSaved={async () => void (await load())} onVoid={() => setVoiding(true)} hasPayments={payments.length > 0} />}
      </div>
      {ticket && canEdit && open && (
        <EmailInvoiceSheet
          open={emailing !== null}
          kind={emailing ?? "invoice"}
          onClose={() => setEmailing(null)}
          invoice={invoice}
          doc={doc}
          ticket={ticket}
          onSent={(m) => {
            setEmailing(null);
            const what = m.kind === "reminder" ? `the reminder for invoice ${m.invoiceNumber}` : `invoice ${m.invoiceNumber}`;
            setSentNotice(m.method === "manual" ? `Marked ${what} as sent to ${m.to}. It's on the ticket's history.` : `${what[0].toUpperCase()}${what.slice(1)} is on its way to ${m.to}. It's on the ticket's history.`);
            void load();
          }}
        />
      )}
      {ticket && canEdit && (
        <EmailReviewSheet
          open={asking}
          onClose={() => setAsking(false)}
          ticket={ticket}
          onSent={(r: SentReviewRequest) => {
            setAsking(false);
            setClosed((c) => (c ? { ...c, review: { sent: r } } : c));
            void load();
          }}
        />
      )}
      <VoidSheet invoice={invoice} open={voiding} onClose={() => setVoiding(false)} onVoided={() => (setVoiding(false), void load())} />
    </ModulePage>
  );
}

function PaymentsSection({ invoice, payments, canEdit, actorId, onChanged }: { invoice: Invoice; payments: Payment[]; canEdit: boolean; actorId: string | null; onChanged: () => Promise<void> }) {
  const backend = useInvoices();
  const balance = balanceOf(invoice);
  const [amount, setAmount] = useState(balance > 0 ? balance.toFixed(2) : "");
  const [paidOn, setPaidOn] = useState(isoDate());
  const [method, setMethod] = useState<PaymentMethod>("check");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => setAmount(balance > 0 ? balance.toFixed(2) : ""), [balance]);

  async function record(e: FormEvent) {
    e.preventDefault();
    const p = { amount: amount.trim() === "" ? Number.NaN : Number(amount.replace(/[$,\s]/g, "")), paidOn, method, reference, note: "" };
    const bad = checkPayment(p, balance);
    if (bad) return setError(bad);
    setBusy(true);
    setError(null);
    try {
      await backend.addPayment(invoice.id, p, actorId);
      setReference("");
      setNotice(`Recorded ${formatMoney(p.amount)}.`);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: Payment) {
    setError(null);
    try {
      await backend.removePayment(p);
      setNotice(`Removed the ${formatMoney(p.amount)} payment.`);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Section
      title="Payments"
      storageKey="invoicing.payments"
      summary={payments.length ? `${payments.length} · ${formatMoney(invoice.paid)} paid` : undefined}
      info="Record checks, cash and other payments by hand. The balance on the invoice and its PDF updates as you go."
    >
      {payments.length === 0 ? (
        <p className="settings-help">No payments recorded yet.</p>
      ) : (
        <table className="inv-payments">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Method</th>
              <th scope="col">Reference</th>
              <th scope="col" className="num">
                Amount
              </th>
              {canEdit && <th scope="col">
                <span className="visually-hidden">Remove</span>
              </th>}
            </tr>
          </thead>
          <tbody>
            {payments.map((p) => (
              <tr key={p.id}>
                <td>{formatDay(p.paidOn)}</td>
                <td>{methodLabel(p.method)}</td>
                <td>{p.reference}</td>
                <td className="num">{formatMoney(p.amount)}</td>
                {canEdit && (
                  <td>
                    <Button variant="ghost" size="sm" className="btn--danger-text" onClick={() => void remove(p)} aria-label={`Remove the ${formatMoney(p.amount)} payment`}>
                      Remove
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canEdit && balance > 0 && (
        <form className="inv-form" onSubmit={(e) => void record(e)} aria-label="Record a payment">
          <TextField label="Amount ($)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <TextField label="Paid on" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
          <SelectField label="Method" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </SelectField>
          <TextField label="Check no. or reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} />
          <div className="inv-form-wide">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "Recording…" : "Record payment"}
            </Button>
            <p className="settings-help">The amount starts at the full balance. Once the whole job is paid, the ticket closes as Paid and the customer is asked for a Google review.</p>
          </div>
        </form>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      {notice && !error && (
        <p className="settings-notice" role="status">
          {notice}
        </p>
      )}
    </Section>
  );
}

function DetailsSection({ invoice, onSaved, onVoid, hasPayments }: { invoice: Invoice; onSaved: () => Promise<void>; onVoid: () => void; hasPayments: boolean }) {
  const backend = useInvoices();
  const [dueOn, setDueOn] = useState(invoice.dueOn);
  const [notes, setNotes] = useState(invoice.notes);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = dueOn !== invoice.dueOn || notes !== invoice.notes;

  async function save(e: FormEvent) {
    e.preventDefault();
    const bad = checkDueDate(dueOn, invoice.issuedOn);
    if (bad) return setMessage({ ok: false, text: bad });
    setBusy(true);
    try {
      await backend.update(invoice.id, { dueOn, notes });
      await onSaved();
      setMessage({ ok: true, text: "Saved." });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Due date and notes"
      storageKey="invoicing.details"
      info="The lines and total are fixed when the invoice is made, so it always matches what was billed. To change them, void this invoice and create a new one."
    >
      <form className="inv-form" onSubmit={(e) => void save(e)}>
        <TextField label="Due date" type="date" value={dueOn} min={invoice.issuedOn} onChange={(e) => setDueOn(e.target.value)} />
        <div className="inv-form-wide">
          <TextAreaField
            label="Work done (printed on the invoice)"
            rows={4}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            hint="Starts as the estimate's scope of work. One paragraph per line."
          />
        </div>
        <div className="inv-form-wide settings-actions">
          <Button type="submit" variant="primary" disabled={busy || !dirty}>
            {busy ? "Saving…" : "Save"}
          </Button>
          <Button variant="ghost" className="btn--danger-text" disabled={hasPayments} onClick={onVoid} title={hasPayments ? "Remove the payments first." : undefined}>
            Void invoice
          </Button>
          {message && (
            <p className={message.ok ? "settings-notice" : "settings-error"} role={message.ok ? "status" : "alert"}>
              {message.text}
            </p>
          )}
        </div>
      </form>
    </Section>
  );
}

function VoidSheet({ invoice, open, onClose, onVoided }: { invoice: Invoice; open: boolean; onClose: () => void; onVoided: () => void }) {
  const backend = useInvoices();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    const bad = checkVoidReason(reason);
    if (bad) return setError(bad);
    setBusy(true);
    setError(null);
    try {
      await backend.void(invoice.id, reason);
      setReason("");
      onVoided();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Void invoice ${invoice.number}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => void confirm()}>
            {busy ? "Voiding…" : "Void invoice"}
          </Button>
        </>
      }
    >
      <p>The invoice stays on file marked void, and the ticket shows up in Ready to invoice again so you can make a new one.</p>
      <TextAreaField label="Why is it void?" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

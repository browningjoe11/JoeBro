import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useCurrentUser } from "../../core/currentUser";
import { milestoneLabel } from "../../core/estimate";
import {
  balanceOf,
  canEditInvoices,
  canReadInvoices,
  invoiceState,
  loadScheduleStatus,
  openInvoice,
  STATE_LABELS,
  useInvoices,
  type Invoice,
  type ScheduleStatus,
} from "../../core/invoice";
import { useEmail, type SentReviewRequest } from "../../core/email";
import type { Stage } from "../../core/tickets";
import { useUpsells } from "../../core/upsells";
import { Badge, Button, Section } from "../../ui";
import { formatMoney } from "../sales/format";
import { STATE_TONES } from "./format";
import { useCreateInvoice } from "./useCreateInvoice";
import { EmailReviewSheet } from "./EmailReviewSheet";
import type { ReviewTicket } from "./reviewRequest";

const askedOn = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Stages where a payment schedule can have a part due (signed onwards). */
const BILLABLE: readonly Stage[] = ["signed", "materials", "scheduling", "scheduled", "onsite", "review", "invoicing", "paid"];

/** The invoices on one ticket, shown on the ticket screen, with the one-click Create invoice for approved jobs. */
export function TicketInvoices({ ticketId, stage, refreshKey, ticket }: { ticketId: string; stage: Stage; refreshKey?: unknown; ticket?: ReviewTicket }) {
  const backend = useInvoices();
  const upsells = useUpsells();
  const { role } = useCurrentUser();
  const { create, createPart, busy, error: createError } = useCreateInvoice();
  const [list, setList] = useState<Invoice[] | null>(null);
  const [schedule, setSchedule] = useState<ScheduleStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canRead = canReadInvoices(role);
  const canEdit = canEditInvoices(role);

  useEffect(() => {
    if (!canRead) return;
    let live = true;
    (async () => {
      try {
        const l = await backend.list({ ticketId });
        if (!live) return;
        setList(l);
        const s = BILLABLE.includes(stage) ? await loadScheduleStatus(ticketId, stage, { invoices: backend, upsells }, l) : null;
        if (live) setSchedule(s);
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [backend, upsells, ticketId, stage, canRead, refreshKey]);

  // Show the section once a job is billable or has been billed.
  if (!canRead || (stage !== "invoicing" && stage !== "paid" && !list?.length && !schedule)) return null;
  const canCreate = canEdit && stage === "invoicing" && list !== null && !schedule && !openInvoice(list);
  return (
    <Section
      title="Invoices"
      storageKey="tickets.invoices"
      summary={list?.length ? String(list.length) : undefined}
      info={
        schedule
          ? "This job is paid in parts, as agreed on the estimate. Each part is billed as its own invoice once the job reaches it; the last part is whatever is left, including onsite work."
          : "Create invoice bills the estimate the customer signed plus any onsite work they approved, and opens the invoice and its PDF."
      }
      actions={
        canCreate && (
          <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => void create(ticketId)}>
            {busy ? "Creating…" : "Create invoice"}
          </Button>
        )
      }
    >
      {error ? (
        <p className="settings-error" role="alert">
          Couldn't load invoices: {error}
        </p>
      ) : list === null ? (
        <p className="settings-help">Loading…</p>
      ) : schedule ? (
        <ScheduleList schedule={schedule} canEdit={canEdit} busy={busy !== null} onBill={(key) => void createPart(ticketId, key, stage)} />
      ) : list.length === 0 ? (
        <p className="settings-help">No invoice yet.{canCreate && " Create invoice bills this job in one click."}</p>
      ) : null}
      {list && list.some((i) => !schedule || !i.part || i.status === "void") && (
        <ul className="inv-ticket-list">
          {list
            .filter((i) => !schedule || !i.part || i.status === "void")
            .map((i) => (
              <InvoiceRow key={i.id} invoice={i} canEdit={canEdit} />
            ))}
        </ul>
      )}
      {createError && (
        <p className="settings-error" role="alert">
          {createError.text}
        </p>
      )}
      {stage === "paid" && <ReviewRequestRow ticketId={ticketId} ticket={ticket} canEdit={canEdit} refreshKey={refreshKey} />}
    </Section>
  );
}

/** I5: whether the customer of a paid job was asked for a Google review, with Send review request. */
function ReviewRequestRow({ ticketId, ticket, canEdit, refreshKey }: { ticketId: string; ticket?: ReviewTicket; canEdit: boolean; refreshKey?: unknown }) {
  const email = useEmail();
  const [list, setList] = useState<SentReviewRequest[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let live = true;
    email
      .reviewRequests(ticketId)
      .then((l) => live && setList(l))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [email, ticketId, refreshKey, version]);

  if (list === null) return null;
  const last = list[0];
  return (
    <div className="inv-review" data-testid="review-request">
      <span>
        <strong>Google review</strong>{" "}
        {last ? (
          <>
            asked {askedOn.format(new Date(last.sentAt))} ({last.method === "manual" ? "marked as sent from their own email" : last.auto ? "sent on its own when the job was paid" : "sent by hand"}) to {last.to}
            {list.length > 1 ? `, ${list.length} times in all` : ""}.
          </>
        ) : (
          "not asked yet."
        )}
      </span>
      {canEdit && ticket && (
        <Button size="sm" variant={last ? "ghost" : "primary"} onClick={() => setAsking(true)}>
          {last ? "Ask again" : "Send review request"}
        </Button>
      )}
      {canEdit && ticket && (
        <EmailReviewSheet open={asking} onClose={() => setAsking(false)} ticket={ticket} onSent={() => (setAsking(false), setVersion((v) => v + 1))} />
      )}
    </div>
  );
}

function InvoiceRow({ invoice: i, canEdit }: { invoice: Invoice; canEdit: boolean }) {
  const state = invoiceState(i);
  return (
    <li>
      {canEdit ? <Link to={`/invoicing/${i.number}`}>Invoice {i.number}</Link> : <span>Invoice {i.number}</span>}
      {i.part && <span className="inv-part-name">{i.part.label}</span>}
      <Badge tone={STATE_TONES[state]}>{STATE_LABELS[state]}</Badge>
      <span className="inv-amount">
        {formatMoney(i.total)}
        {i.status === "open" && balanceOf(i) > 0 && i.paid > 0 ? ` · ${formatMoney(balanceOf(i))} due` : ""}
      </span>
    </li>
  );
}

/** Each part of the payment schedule: its invoice, or Bill now once it's due. Then the running balance. */
export function ScheduleList({ schedule, canEdit, busy, onBill }: { schedule: ScheduleStatus; canEdit: boolean; busy: boolean; onBill?: (partKey: string) => void }) {
  return (
    <div className="inv-schedule" data-testid="payment-schedule">
      {schedule.problem && (
        <p className="settings-error" role="alert">
          The payment schedule on the estimate needs fixing before it can be billed: {schedule.problem}
        </p>
      )}
      <ol className="inv-schedule-list">
        {schedule.parts.map((p) => {
          const inv = p.invoice;
          const state = inv ? invoiceState(inv) : null;
          return (
            <li key={p.part.id}>
              <span className="inv-schedule-main">
                <strong>{p.part.label || `Part ${p.index + 1}`}</strong>
                <small>
                  {p.isRest ? "The rest" : p.part.kind === "percent" ? `${p.part.value}%` : "Fixed amount"} · {milestoneLabel(p.part.milestone).toLowerCase()}
                </small>
              </span>
              <span className="inv-amount">{formatMoney(p.amount)}</span>
              <span className="inv-schedule-state">
                {inv && state ? (
                  <>
                    {canEdit ? <Link to={`/invoicing/${inv.number}`}>Invoice {inv.number}</Link> : <span>Invoice {inv.number}</span>}
                    <Badge tone={STATE_TONES[state]}>{STATE_LABELS[state]}</Badge>
                  </>
                ) : p.state === "due" ? (
                  canEdit && onBill ? (
                    <Button size="sm" variant="primary" disabled={busy || !!schedule.problem} onClick={() => onBill(p.part.id)}>
                      Bill {p.part.label || "this part"}
                    </Button>
                  ) : (
                    <Badge tone="warn">Ready to bill</Badge>
                  )
                ) : p.state === "waiting" ? (
                  <span className="settings-help">Bill the parts above first</span>
                ) : (
                  <span className="settings-help">Not due yet</span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <dl className="inv-schedule-sum">
        <div>
          <dt>Job total</dt>
          <dd>{formatMoney(schedule.jobTotal)}</dd>
        </div>
        <div>
          <dt>Billed</dt>
          <dd>{formatMoney(schedule.billed)}</dd>
        </div>
        <div>
          <dt>Paid</dt>
          <dd>{formatMoney(schedule.paid)}</dd>
        </div>
        <div>
          <dt>Left to pay</dt>
          <dd data-testid="left-to-pay">{formatMoney(schedule.leftToPay)}</dd>
        </div>
      </dl>
    </div>
  );
}

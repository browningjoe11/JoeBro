import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useCurrentUser } from "../../core/currentUser";
import { balanceOf, canEditInvoices, canReadInvoices, invoiceState, openInvoice, STATE_LABELS, useInvoices, type Invoice } from "../../core/invoice";
import type { Stage } from "../../core/tickets";
import { Badge, Button, Section } from "../../ui";
import { formatMoney } from "../sales/format";
import { STATE_TONES } from "./format";
import { useCreateInvoice } from "./useCreateInvoice";

/** The invoices on one ticket, shown on the ticket screen, with the one-click Create invoice for approved jobs. */
export function TicketInvoices({ ticketId, stage, refreshKey }: { ticketId: string; stage: Stage; refreshKey?: unknown }) {
  const backend = useInvoices();
  const { role } = useCurrentUser();
  const { create, busy, error: createError } = useCreateInvoice();
  const [list, setList] = useState<Invoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canRead = canReadInvoices(role);
  const canEdit = canEditInvoices(role);

  useEffect(() => {
    if (!canRead) return;
    let live = true;
    backend
      .list({ ticketId })
      .then((l) => live && setList(l))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [backend, ticketId, canRead, refreshKey]);

  // Show the section once a job is billable or has been billed.
  if (!canRead || (stage !== "invoicing" && stage !== "paid" && !list?.length)) return null;
  const canCreate = canEdit && stage === "invoicing" && list !== null && !openInvoice(list);
  return (
    <Section
      title="Invoices"
      storageKey="tickets.invoices"
      summary={list?.length ? String(list.length) : undefined}
      info="Create invoice bills the estimate the customer signed plus any onsite work they approved, and opens the invoice and its PDF."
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
      ) : list.length === 0 ? (
        <p className="settings-help">No invoice yet.{canCreate && " Create invoice bills this job in one click."}</p>
      ) : (
        <ul className="inv-ticket-list">
          {list.map((i) => {
            const state = invoiceState(i);
            return (
              <li key={i.id}>
                {canEdit ? <Link to={`/invoicing/${i.number}`}>Invoice {i.number}</Link> : <span>Invoice {i.number}</span>}
                <Badge tone={STATE_TONES[state]}>{STATE_LABELS[state]}</Badge>
                <span className="inv-amount">
                  {formatMoney(i.total)}
                  {i.status === "open" && balanceOf(i) > 0 && i.paid > 0 ? ` · ${formatMoney(balanceOf(i))} due` : ""}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {createError && (
        <p className="settings-error" role="alert">
          {createError.text}
        </p>
      )}
    </Section>
  );
}

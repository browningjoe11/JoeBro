import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ModulePage } from "../../core/ModulePage";
import { useCurrentUser } from "../../core/currentUser";
import { balanceOf, canEditInvoices, invoiceState, loadScheduleStatus, STATE_LABELS, useInvoices, type Invoice, type InvoiceState, type PartStatus, type ScheduleStatus } from "../../core/invoice";
import { useTickets, type Stage, type TicketSummary } from "../../core/tickets";
import { useUpsells } from "../../core/upsells";
import { Badge, Button, DataTable, Section, TextField, type Column } from "../../ui";
import { formatMoney } from "../sales/format";
import { formatDay, STATE_TONES } from "./format";
import { useCreateInvoice } from "./useCreateInvoice";

type Row = Invoice & { ticket: TicketSummary | undefined; state: InvoiceState };
/** A job waiting for a bill: the whole job, or one part of its payment schedule (I4). */
type Ready = { ticket: TicketSummary; part: PartStatus | null };

/** Stages where a payment schedule part can come due. */
const SCHEDULE_STAGES: readonly Stage[] = ["signed", "materials", "scheduling", "scheduled", "onsite", "review", "invoicing"];


/** /invoicing: approved jobs waiting for an invoice, then every invoice. */
export function InvoiceList() {
  const invoices = useInvoices();
  const tickets = useTickets();
  const upsells = useUpsells();
  const { role } = useCurrentUser();
  const canEdit = canEditInvoices(role);
  const { create, createPart, busy, error: createError } = useCreateInvoice();
  const [schedules, setSchedules] = useState<Map<string, ScheduleStatus | null>>(new Map());
  const [list, setList] = useState<Invoice[] | null>(null);
  const [ticketList, setTicketList] = useState<TicketSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    Promise.all([invoices.list(), tickets.list()])
      .then(([inv, ts]) => {
        if (!live) return;
        setList(inv);
        setTicketList(ts);
        // Which jobs are paid in parts, and where each stands. Failures just leave a job off the list.
        const candidates = ts.filter((t) => SCHEDULE_STAGES.includes(t.stage));
        void Promise.all(
          candidates.map((t) =>
            loadScheduleStatus(t.id, t.stage, { invoices, upsells }, inv)
              .then((st) => [t.id, st] as const)
              .catch(() => [t.id, null] as const),
          ),
        ).then((pairs) => live && setSchedules(new Map(pairs)));
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [invoices, tickets, upsells]);

  const ready = useMemo<Ready[]>(() => {
    const billed = new Set((list ?? []).filter((i) => i.status === "open").map((i) => i.ticketId));
    const out: Ready[] = [];
    for (const t of [...ticketList].sort((a, b) => a.stageChangedAt.localeCompare(b.stageChangedAt))) {
      const st = schedules.get(t.id);
      if (st) {
        const due = st.parts.find((p) => p.state === "due");
        if (due) out.push({ ticket: t, part: due });
      } else if (t.stage === "invoicing" && !billed.has(t.id)) {
        out.push({ ticket: t, part: null });
      }
    }
    return out;
  }, [list, ticketList, schedules]);

  const rows = useMemo<Row[]>(() => {
    const byId = new Map(ticketList.map((t) => [t.id, t]));
    const q = query.trim().toLowerCase();
    return (list ?? [])
      .map((i) => ({ ...i, ticket: byId.get(i.ticketId), state: invoiceState(i) }))
      .filter((r) => !q || [String(r.number), r.title, r.ticket ? `#${r.ticket.number}` : "", r.ticket?.customer ?? "", r.ticket?.site ?? ""].some((v) => v.toLowerCase().includes(q)));
  }, [list, ticketList, query]);

  const columns: Column<Row>[] = [
    {
      key: "invoice",
      header: "Invoice",
      render: (r) => (
        <span className="ticket-cell">
          <Link to={`/invoicing/${r.number}`} className="ticket-link">
            {r.number} · {r.title}
          </Link>
          <small>{r.ticket ? `#${r.ticket.number} ${r.ticket.title}` : "Ticket not available"}</small>
        </span>
      ),
    },
    { key: "customer", header: "Customer", render: (r) => r.ticket?.customer ?? "" },
    { key: "date", header: "Date", render: (r) => formatDay(r.issuedOn) },
    { key: "due", header: "Due", render: (r) => formatDay(r.dueOn) },
    { key: "status", header: "Status", render: (r) => <Badge tone={STATE_TONES[r.state]}>{STATE_LABELS[r.state]}</Badge> },
    { key: "total", header: "Total", numeric: true, render: (r) => formatMoney(r.total) },
    { key: "balance", header: "Balance", numeric: true, render: (r) => (r.status === "void" ? "" : formatMoney(balanceOf(r))) },
  ];

  return (
    <ModulePage title="Invoicing" description="Bill approved jobs, download the invoice PDF and record payments.">
      {error && (
        <p className="settings-error" role="alert">
          Couldn't load invoices: {error}
        </p>
      )}
      <Section
        title="Ready to invoice"
        storageKey="invoicing.ready"
        summary={list ? String(ready.length) : undefined}
        info="Jobs approved in the review queue that don't have an invoice yet, plus payments due on jobs paid in parts (a deposit once the estimate is signed, a payment when work starts...). Create invoice bills the estimate the customer signed plus any onsite work they approved."
      >
        {list === null && !error ? (
          <p className="settings-help">Loading…</p>
        ) : ready.length === 0 ? (
          <p className="settings-help">Nothing waiting. Jobs land here when they're approved for invoicing in Review, or when a scheduled payment comes due.</p>
        ) : (
          <ul className="inv-ready">
            {ready.map(({ ticket: t, part }) => (
              <li key={`${t.id}-${part?.part.id ?? "all"}`}>
                <span className="inv-ready-main">
                  <Link to={`/tickets/${t.number}`}>
                    #{t.number} {t.title}
                  </Link>
                  <small>
                    {t.customer}
                    {t.site ? ` · ${t.site}` : ""}
                    {part ? ` · ${part.part.label} (part ${part.index + 1} of ${schedules.get(t.id)?.parts.length ?? ""})` : ""}
                  </small>
                </span>
                {part ? (
                  <span className="inv-ready-value">{formatMoney(part.amount)}</span>
                ) : (
                  t.estimatedValue !== null && <span className="inv-ready-value">{formatMoney(t.estimatedValue)}</span>
                )}
                {canEdit && (
                  <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => void (part ? createPart(t.id, part.part.id, t.stage) : create(t.id))}>
                    {busy === t.id ? "Creating…" : part ? `Bill ${part.part.label}` : "Create invoice"}
                  </Button>
                )}
                {createError?.ticketId === t.id && (
                  <p className="settings-error" role="alert">
                    {createError.text}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Invoices" storageKey="invoicing.all" summary={list ? String(list.length) : undefined}>
        <div className="toolbar">
          <TextField label="Search" type="search" placeholder="Invoice no., ticket #, customer or address" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {list && (
          <DataTable
            caption="Invoices"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
            empty={query ? "No invoices match. Try another word." : "No invoices yet."}
          />
        )}
      </Section>
    </ModulePage>
  );
}

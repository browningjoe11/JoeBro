import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { daysPastDue, memoryEmail } from "../../core/email";
import { memoryEstimates } from "../../core/estimate";
import { createInvoiceFor, isoDate, memoryInvoices } from "../../core/invoice";
import { memorySettings } from "../../core/settings";
import { memoryTickets, type Stage } from "../../core/tickets";
import { memoryUpsells } from "../../core/upsells";

vi.mock("../../core/invoice/pdf", async (orig) => ({
  ...(await orig<typeof import("../../core/invoice/pdf")>()),
  invoicePdf: async () => new Blob(["%PDF-1.3 test"], { type: "application/pdf" }),
  downloadInvoicePdf: async () => {},
}));

const PATH: Stage[] = ["signed", "scheduling", "scheduled", "onsite", "review", "invoicing"];
const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

/** Ticket 1001 (Dana Whitfield's deck) in Invoicing with invoice 1001, due October 15, 2026, and $500 paid. */
async function setup(path: (n: number) => string, opts: { paid?: "part" | "all" } = {}) {
  const tickets = memoryTickets();
  const t = (await tickets.backend.list()).find((x) => x.number === 1001)!;
  for (const s of PATH) await tickets.backend.move(t.id, s);
  const estimates = memoryEstimates().backend;
  const [est] = await estimates.list({ ticketId: t.id });
  const upsells = memoryUpsells();
  const invoices = memoryInvoices({
    basis: async () => ({ estimateId: est.id, version: null, title: est.title, notes: "Rebuilt the deck.", lines: est.lines }),
    stageOf: async (id) => (await tickets.backend.list()).find((x) => x.id === id)?.stage ?? null,
    onLogged: (ticketId, data, actorId) => tickets.logInvoice(ticketId, data, actorId),
  });
  const inv = await createInvoiceFor(t.id, { invoices: invoices.backend, upsells: upsells.backend, dueDays: 14, actorId: null, today: "2026-10-01" });
  const amount = opts.paid === "all" ? inv.total : 500;
  await invoices.backend.addPayment(inv.id, { amount, paidOn: "2026-10-02", method: "check", reference: "1042", note: "" }, null);
  const email = memoryEmail({
    ready: true,
    onInvoiceLogged: (e) =>
      tickets.logInvoice(e.ticketId, { action: e.kind === "reminder" ? "reminded" : "emailed", number: e.invoiceNumber, amount_due: e.amountDue, days_past_due: e.daysPastDue, to: e.to, method: e.method }, e.sentBy),
  });
  const settings = memorySettings({ company: { phone: "(302) 555-0100" } });
  render(
    <MemoryRouter initialEntries={[path(inv.number)]}>
      <App initialRole="reviewer" tickets={tickets.backend} estimates={estimates} upsells={upsells.backend} invoices={invoices.backend} email={email.backend} settings={settings.backend} />
    </MemoryRouter>,
  );
  return { tickets, email, inv, t, due: inv.total - amount, late: daysPastDue("2026-10-15", isoDate()) };
}

beforeEach(() => localStorage.clear());

describe("Payment reminders", () => {
  it("flags the overdue invoice on the dashboard and sends a reminder in two clicks, logged on the ticket", async () => {
    const user = userEvent.setup();
    const { tickets, email, inv, t, due, late } = await setup(() => "/dashboard");
    await waitFor(async () => expect(await screen.findByTestId("overdue-invoice-count")).toHaveTextContent("1"));
    const list = await screen.findByRole("list", { name: "Overdue invoices" });
    expect(within(list).getByText(`${late} days late`)).toBeInTheDocument();
    expect(within(list).getByText("Dana Whitfield")).toBeInTheDocument();
    expect(within(list).getByText(money(due))).toBeInTheDocument();

    // Click 1: Send reminder on the dashboard opens the draft on the invoice page.
    await user.click(within(list).getByRole("link", { name: "Send reminder" }));
    const sheet = await screen.findByRole("dialog", { name: `Payment reminder for invoice ${inv.number} to Dana Whitfield` });
    await waitFor(() => expect(within(sheet).getByRole("textbox", { name: "Subject" })).toHaveValue(`Reminder: invoice ${inv.number} from Joebros Contracting Services`));
    const message = within(sheet).getByRole("textbox", { name: /Message/ }) as HTMLTextAreaElement;
    expect(message.value).toMatch(/^Hi Dana,/);
    expect(message.value).toContain(`friendly reminder that invoice ${inv.number} was due on October 15, 2026, ${late} days ago, and there is a balance of ${money(due)} left on it.`);
    expect(within(sheet).getByTestId("reminder-facts")).toHaveTextContent(`Balance ${money(due)}`);

    // Click 2: send it.
    await user.click(within(sheet).getByRole("button", { name: "Send reminder" }));
    expect(await screen.findByText(`The reminder for invoice ${inv.number} is on its way to dana.whitfield@example.com. It's on the ticket's history.`)).toBeInTheDocument();
    expect(await screen.findByTestId("last-reminder")).toHaveTextContent(`${late} days past due`);
    expect(screen.queryByTestId("last-emailed")).not.toBeInTheDocument();

    expect(email.outbox).toHaveLength(1);
    expect(email.outbox[0]).toMatchObject({ kind: "reminder", amountDue: due });
    expect(email.invoiceMails[0]).toMatchObject({ kind: "reminder", daysPastDue: late, method: "sent" });
    const ev = (await tickets.backend.events(t.id)).find((e) => e.kind === "invoice" && e.data.action === "reminded");
    expect(ev?.data).toMatchObject({ number: inv.number, days_past_due: late, amount_due: due });
  });

  it("offers Send reminder on the invoice page only while money is owed", async () => {
    await setup((n) => `/invoicing/${n}`, { paid: "all" });
    expect(await screen.findByRole("button", { name: "Email customer" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send reminder" })).not.toBeInTheDocument();
  });
});

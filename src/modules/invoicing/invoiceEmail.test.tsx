import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { memoryEmail } from "../../core/email";
import { memoryEstimates } from "../../core/estimate";
import { createInvoiceFor, memoryInvoices } from "../../core/invoice";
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

/** Ticket 1001 (Dana Whitfield's deck) in Invoicing with invoice 1001 made and $500 paid. */
async function setup(ready: boolean) {
  const tickets = memoryTickets();
  const t = (await tickets.backend.list()).find((x) => x.number === 1001)!;
  for (const s of PATH) await tickets.backend.move(t.id, s);
  const estimates = memoryEstimates().backend;
  const [est] = await estimates.list({ ticketId: t.id });
  const upsells = memoryUpsells();
  const invoices = memoryInvoices({
    basis: async () => ({ estimateId: est.id, version: null, title: est.title, notes: "Tore out the old deck boards.\nRebuilt the deck with composite boards.", lines: est.lines }),
    stageOf: async (id) => (await tickets.backend.list()).find((x) => x.id === id)?.stage ?? null,
    onLogged: (ticketId, data, actorId) => tickets.logInvoice(ticketId, data, actorId),
  });
  const inv = await createInvoiceFor(t.id, { invoices: invoices.backend, upsells: upsells.backend, dueDays: 14, actorId: null, today: "2026-12-01" });
  await invoices.backend.addPayment(inv.id, { amount: 500, paidOn: "2026-12-01", method: "check", reference: "1042", note: "" }, null);
  const email = memoryEmail({
    ready,
    onInvoiceLogged: (e) =>
      tickets.logInvoice(e.ticketId, { action: "emailed", invoice: e.invoiceId, number: e.invoiceNumber, amount_due: e.amountDue, due_on: e.dueOn, to: e.to, subject: e.subject, method: e.method }, e.sentBy),
  });
  const settings = memorySettings({ company: { phone: "(302) 555-0100" } });
  render(
    <MemoryRouter initialEntries={[`/invoicing/${inv.number}`]}>
      <App initialRole="reviewer" tickets={tickets.backend} estimates={estimates} upsells={upsells.backend} invoices={invoices.backend} email={email.backend} settings={settings.backend} />
    </MemoryRouter>,
  );
  return { tickets, email, inv, t, due: inv.total - 500 };
}

beforeEach(() => localStorage.clear());

describe("Email an invoice", () => {
  it("fills a thank-you draft for this customer and job, sends it with the PDF and logs it on the ticket", async () => {
    const user = userEvent.setup();
    const { tickets, email, inv, t, due } = await setup(true);
    await user.click(await screen.findByRole("button", { name: "Email customer" }));
    const sheet = await screen.findByRole("dialog", { name: `Email invoice ${inv.number} to Dana Whitfield` });
    expect(within(sheet).getByRole("textbox", { name: "To" })).toHaveValue("dana.whitfield@example.com");
    await waitFor(() => expect(within(sheet).getByRole("textbox", { name: "Subject" })).toHaveValue(`Invoice ${inv.number} from Joebros Contracting Services: Deck rebuild`));
    const message = within(sheet).getByRole("textbox", { name: /Message/ }) as HTMLTextAreaElement;
    expect(message.value).toMatch(/^Hi Dana,/);
    expect(message.value).toContain("Thank you for choosing Joebros Contracting Services for your Deck rebuild");
    expect(message.value).toContain("Tore out the old deck boards.\nRebuilt the deck with composite boards.");
    expect(message.value).toContain(`The amount due is ${money(due)}, due by December 15, 2026.`);
    expect(message.value).toContain("(302) 555-0100");
    expect(within(sheet).getByText(`Attached: Deck rebuild - Invoice ${inv.number}.pdf`)).toBeInTheDocument();

    await user.click(within(sheet).getByRole("button", { name: "Send invoice" }));
    expect(await screen.findByText(`Invoice ${inv.number} is on its way to dana.whitfield@example.com. It's on the ticket's history.`)).toBeInTheDocument();
    expect(await screen.findByTestId("last-emailed")).toHaveTextContent("Emailed to dana.whitfield@example.com");

    expect(email.outbox).toHaveLength(1);
    const sent = email.outbox[0] as { pdf: { base64: string; filename: string }; html: string; amountDue: number };
    expect(sent.pdf.base64).toBe(btoa("%PDF-1.3 test"));
    expect(sent.amountDue).toBe(due);
    expect(sent.html).toContain("Hi Dana,");
    const ev = (await tickets.backend.events(t.id)).find((e) => e.kind === "invoice" && e.data.action === "emailed");
    expect(ev?.data).toMatchObject({ number: inv.number, to: "dana.whitfield@example.com", method: "sent", amount_due: due });
  });

  it("offers the person's own email app and Mark as sent until sending is set up", async () => {
    const user = userEvent.setup();
    const { email, inv } = await setup(false);
    await user.click(await screen.findByRole("button", { name: "Email customer" }));
    const sheet = await screen.findByRole("dialog", { name: `Email invoice ${inv.number} to Dana Whitfield` });
    expect(await within(sheet).findByText(/Sending from the app isn't switched on yet/)).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Open in my email app" })).toBeEnabled();
    await user.click(within(sheet).getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByText(/Marked invoice \d+ as sent to dana.whitfield@example.com/)).toBeInTheDocument();
    expect(email.invoiceMails[0]).toMatchObject({ method: "manual", invoiceNumber: inv.number });
    expect(email.outbox).toHaveLength(0);
  });
});

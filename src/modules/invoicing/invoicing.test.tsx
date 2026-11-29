import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { calculateEstimate, memoryEstimates } from "../../core/estimate";
import { memoryInvoices } from "../../core/invoice";
import { memoryTickets, type Stage } from "../../core/tickets";
import { memoryUpsells } from "../../core/upsells";

const PATH: Stage[] = ["signed", "scheduling", "scheduled", "onsite", "review", "invoicing"];
const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

/** Ticket 1001 (the sample deck job with the sample estimate) walked to Invoicing, with one approved upsell. */
async function setup() {
  const tickets = memoryTickets();
  const t = (await tickets.backend.list()).find((x) => x.number === 1001)!;
  for (const s of PATH) await tickets.backend.move(t.id, s);
  const estimates = memoryEstimates().backend;
  const [est] = await estimates.list({ ticketId: t.id });
  const upsells = memoryUpsells();
  const extra = await upsells.backend.add(t.id, { priceItemId: null, section: "adders", line: { id: "z", name: "Extra dump load", unit: "load", quantity: 1, price: 225 } });
  await upsells.backend.approve({ ticketId: t.id, ids: [extra.id], signerName: "Dana Whitfield", signature: "data:image/png;base64,AAAA", device: "test" });
  const invoices = memoryInvoices({
    basis: async () => ({ estimateId: est.id, version: null, title: est.title, notes: est.notes, lines: est.lines }),
    stageOf: async (id) => (await tickets.backend.list()).find((x) => x.id === id)?.stage ?? null,
    onLogged: (ticketId, data, actorId) => tickets.logInvoice(ticketId, data, actorId),
  });
  const total = calculateEstimate(est.lines).total + 225;
  return { tickets, estimates, upsells, invoices, total, t };
}

describe("invoicing", () => {
  it("turns an approved job into an invoice in one click, then records a payment", async () => {
    const user = userEvent.setup();
    const { tickets, estimates, upsells, invoices, total, t } = await setup();
    render(
      <MemoryRouter initialEntries={["/invoicing"]}>
        <App initialRole="reviewer" tickets={tickets.backend} estimates={estimates} upsells={upsells.backend} invoices={invoices.backend} />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("link", { name: /#1001/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create invoice" }));

    expect(await screen.findByRole("heading", { name: /Invoice 1001: Deck rebuild/ })).toBeInTheDocument();
    expect(await screen.findByTestId("invoice-total")).toHaveTextContent(money(total));
    expect(screen.getByText("Approved onsite work")).toBeInTheDocument();
    expect(screen.getByText("Extra dump load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeEnabled();

    const payments = screen.getByRole("form", { name: "Record a payment" });
    await user.clear(within(payments).getByLabelText(/Amount/));
    await user.type(within(payments).getByLabelText(/Amount/), "500");
    await user.type(within(payments).getByLabelText(/Check no/), "1042");
    await user.click(within(payments).getByRole("button", { name: "Record payment" }));
    expect(await screen.findByText(`Recorded ${money(500)}.`)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("invoice-balance")).toHaveTextContent(money(total - 500)));
    expect(screen.getByText("Partly paid")).toBeInTheDocument();

    const kinds = (await tickets.backend.events(t.id)).filter((e) => e.kind === "invoice").map((e) => e.data.action);
    expect(kinds.sort()).toEqual(["created", "payment"]);
  });

  it("shows the invoice on the ticket screen and offers Create invoice only once", async () => {
    const user = userEvent.setup();
    const { tickets, estimates, upsells, invoices } = await setup();
    render(
      <MemoryRouter initialEntries={["/tickets/1001"]}>
        <App initialRole="admin" tickets={tickets.backend} estimates={estimates} upsells={upsells.backend} invoices={invoices.backend} />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole("button", { name: "Create invoice" }));
    expect(await screen.findByRole("heading", { name: /Invoice 1001/ })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Ticket #1001" }));
    expect(await screen.findByRole("link", { name: "Invoice 1001" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create invoice" })).toBeNull();
  });
});

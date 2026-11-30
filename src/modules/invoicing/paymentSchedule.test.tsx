import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { calculateEstimate, memoryEstimates, planSchedule, SCHEDULE_PRESETS } from "../../core/estimate";
import { memoryInvoices } from "../../core/invoice";
import { memoryTickets, type Stage } from "../../core/tickets";
import { memoryUpsells } from "../../core/upsells";

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

/** Ticket 1001 (the sample deck job with the sample estimate) walked to `upTo`. */
async function setup(upTo: Stage, withSchedule = true) {
  const tickets = memoryTickets();
  const t = (await tickets.backend.list()).find((x) => x.number === 1001)!;
  const path: Stage[] = ["signed", "scheduling", "scheduled", "onsite", "review", "invoicing"];
  for (const s of path.slice(0, path.indexOf(upTo) + 1)) await tickets.backend.move(t.id, s);
  const estimates = memoryEstimates().backend;
  const [est] = await estimates.list({ ticketId: t.id });
  if (withSchedule) {
    const lines = { ...est.lines, schedule: SCHEDULE_PRESETS[0].make() };
    await estimates.saveDraft(est.id, { title: est.title, lines, notes: est.notes, internalNotes: est.internalNotes, total: calculateEstimate(lines).total }, null);
  }
  const upsells = memoryUpsells();
  const invoices = memoryInvoices({
    basis: async (ticketId) => {
      if (ticketId !== t.id) return null;
      const e = (await estimates.get(est.id))!;
      return { estimateId: e.id, version: null, title: e.title, notes: e.notes, lines: e.lines };
    },
    stageOf: async (id) => (await tickets.backend.list()).find((x) => x.id === id)?.stage ?? null,
    onLogged: (ticketId, data, actorId) => tickets.logInvoice(ticketId, data, actorId),
  });
  return { tickets, estimates, upsells, invoices, est, t };
}

describe("payment schedules", () => {
  it("sets a 30/40/30 schedule on the estimate builder and saves it with the draft", async () => {
    const user = userEvent.setup();
    const { tickets, estimates, upsells, invoices, est } = await setup("estimating" as Stage, false);
    render(
      <MemoryRouter initialEntries={[`/sales/estimates/${est.id}`]}>
        <App initialRole="sales" tickets={tickets.backend} estimates={estimates} upsells={upsells.backend} invoices={invoices.backend} />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole("button", { name: /^Payment schedule/ }));
    await user.click(await screen.findByRole("button", { name: /30% deposit, 40% at start/ }));
    const list = screen.getByRole("list", { name: "Payments" });
    const total = calculateEstimate(est.lines).total;
    const plan = planSchedule(SCHEDULE_PRESETS[0].make(), total);
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list).getByLabelText("Amount of Deposit")).toHaveTextContent(money(plan[0].amount));
    expect(within(list).getByLabelText("Amount of On completion")).toHaveTextContent(money(plan[2].amount));

    await user.clear(within(list).getByLabelText("Percent for Deposit"));
    await user.type(within(list).getByLabelText("Percent for Deposit"), "25");
    await waitFor(async () => expect((await estimates.get(est.id))?.lines.schedule?.map((p) => p.value)).toEqual([25, 40, 30]), { timeout: 3000 });
  });

  it("bills the deposit from the ticket screen once the estimate is signed", async () => {
    const user = userEvent.setup();
    const { tickets, estimates, upsells, invoices, est } = await setup("signed");
    const total = calculateEstimate((await estimates.get(est.id))!.lines).total;
    render(
      <MemoryRouter initialEntries={["/tickets/1001"]}>
        <App initialRole="admin" tickets={tickets.backend} estimates={estimates} upsells={upsells.backend} invoices={invoices.backend} />
      </MemoryRouter>,
    );
    const schedule = await screen.findByTestId("payment-schedule");
    expect(within(schedule).getAllByText("Not due yet")).toHaveLength(2);
    await user.click(within(schedule).getByRole("button", { name: "Bill Deposit" }));

    expect(await screen.findByRole("heading", { name: /Invoice 1001: Deck rebuild \(Deposit\)/ })).toBeInTheDocument();
    expect(await screen.findByTestId("invoice-part")).toHaveTextContent("Deposit (part 1 of 3)");
    expect(screen.getByTestId("invoice-total")).toHaveTextContent(money(total));
    expect(screen.getByTestId("invoice-amount")).toHaveTextContent(money(Math.round(total * 30) / 100));
    expect(screen.getByTestId("invoice-balance")).toHaveTextContent(money(Math.round(total * 30) / 100));
    expect(within(screen.getByTestId("invoice-schedule")).getByText("this invoice")).toBeInTheDocument();
  });

  it("lists a due deposit under Ready to invoice", async () => {
    const user = userEvent.setup();
    const { tickets, estimates, upsells, invoices } = await setup("scheduling");
    render(
      <MemoryRouter initialEntries={["/invoicing"]}>
        <App initialRole="reviewer" tickets={tickets.backend} estimates={estimates} upsells={upsells.backend} invoices={invoices.backend} />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole("button", { name: "Bill Deposit" }));
    expect(await screen.findByTestId("invoice-part")).toHaveTextContent("Deposit (part 1 of 3)");
  });
});

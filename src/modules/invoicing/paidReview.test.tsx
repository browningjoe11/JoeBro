import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { memoryEmail } from "../../core/email";
import { memoryEstimates } from "../../core/estimate";
import { createInvoiceFor, memoryInvoices } from "../../core/invoice";
import { memorySettings, type CompanySettings } from "../../core/settings";
import { memoryTickets, type Stage } from "../../core/tickets";
import { memoryUpsells } from "../../core/upsells";

vi.mock("../../core/invoice/pdf", async (orig) => ({
  ...(await orig<typeof import("../../core/invoice/pdf")>()),
  invoicePdf: async () => new Blob(["%PDF-1.3 test"], { type: "application/pdf" }),
  downloadInvoicePdf: async () => {},
}));

const PATH: Stage[] = ["signed", "scheduling", "scheduled", "onsite", "review", "invoicing"];
const LINK = "https://g.page/r/joebros-test/review";

/** Ticket 1001 (Dana Whitfield's deck) in Invoicing with invoice 1001 made and $500 paid. */
async function setup(opts: { ready?: boolean; company?: Partial<CompanySettings> } = {}) {
  const tickets = memoryTickets();
  const t = (await tickets.backend.list()).find((x) => x.number === 1001)!;
  for (const s of PATH) await tickets.backend.move(t.id, s);
  const estimates = memoryEstimates().backend;
  const [est] = await estimates.list({ ticketId: t.id });
  const upsells = memoryUpsells();
  const stageOf = async (id: string) => (await tickets.backend.list()).find((x) => x.id === id)?.stage ?? null;
  const invoices = memoryInvoices({
    basis: async () => ({ estimateId: est.id, version: null, title: est.title, notes: est.notes, lines: est.lines }),
    stageOf,
    moveTicket: (id, to) => tickets.backend.move(id, to),
    onLogged: (ticketId, data, actorId) => tickets.logInvoice(ticketId, data, actorId),
  });
  const inv = await createInvoiceFor(t.id, { invoices: invoices.backend, upsells: upsells.backend, dueDays: 14, actorId: null, today: "2026-12-01" });
  await invoices.backend.addPayment(inv.id, { amount: 500, paidOn: "2026-12-01", method: "check", reference: "1042", note: "" }, null);
  const email = memoryEmail({
    ready: opts.ready ?? true,
    stageOf,
    onReviewLogged: (e) => void tickets.logEmail(e.ticketId, { type: "review_request", to: e.to, subject: e.subject, auto: e.auto, method: e.method }, e.sentBy),
  });
  const settings = memorySettings({ company: { phone: "(302) 555-0100", googleReviewUrl: LINK, ...opts.company } });
  return { tickets, invoices, upsells, estimates, email, settings, inv, t };
}

type Setup = Awaited<ReturnType<typeof setup>>;
function show(s: Setup, path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App initialRole="reviewer" tickets={s.tickets.backend} estimates={s.estimates} upsells={s.upsells.backend} invoices={s.invoices.backend} email={s.email.backend} settings={s.settings.backend} />
    </MemoryRouter>,
  );
}

async function payTheRest(user: ReturnType<typeof userEvent.setup>) {
  const form = await screen.findByRole("form", { name: "Record a payment" });
  await user.click(within(form).getByRole("button", { name: "Record payment" }));
}

beforeEach(() => localStorage.clear());

describe("Paid and review request", () => {
  it("closes the ticket on the last payment and emails the customer a Google review request on its own", async () => {
    const user = userEvent.setup();
    const s = await setup();
    show(s, `/invoicing/${s.inv.number}`);
    await payTheRest(user);

    const closed = await screen.findByTestId("job-closed");
    expect(closed).toHaveTextContent("Paid in full. Ticket #1001 is closed as Paid.");
    await waitFor(() => expect(closed).toHaveTextContent("A Google review request is on its way to dana.whitfield@example.com"));
    expect((await s.tickets.backend.get(1001))?.stage).toBe("paid");

    expect(s.email.reviews).toHaveLength(1);
    expect(s.email.reviews[0]).toMatchObject({ auto: true, method: "sent", to: "dana.whitfield@example.com" });
    const out = s.email.outbox[0] as { body: string; subject: string; html: string };
    expect(out.subject).toBe("Thank you from Joebros Contracting Services");
    expect(out.body).toMatch(/^Hi Dana,/);
    expect(out.body).toContain("your Rebuild 12×16 back deck at 118 Fox Hall Dr, Dover");
    expect(out.body).toContain(LINK);
    expect(out.html).toContain(LINK);

    const events = await s.tickets.backend.events(s.t.id);
    expect(events.some((e) => e.kind === "stage_changed" && e.toStage === "paid")).toBe(true);
    expect(events.find((e) => e.kind === "email" && e.data.type === "review_request")?.data).toMatchObject({ auto: true, to: "dana.whitfield@example.com" });
  });

  it("says why no request went out when the review link isn't set up, and offers to send one by hand", async () => {
    const user = userEvent.setup();
    const s = await setup({ company: { googleReviewUrl: "" } });
    show(s, `/invoicing/${s.inv.number}`);
    await payTheRest(user);

    const closed = await screen.findByTestId("job-closed");
    await waitFor(() => expect(closed).toHaveTextContent("No review request went out: Add your Google review link in Settings"));
    expect(s.email.reviews).toHaveLength(0);
    await user.click(within(closed).getByRole("button", { name: "Send review request" }));
    const sheet = await screen.findByRole("dialog", { name: "Ask Dana Whitfield for a Google review" });
    expect(await within(sheet).findByText(/Your Google review link isn't set up/)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Send review request" }));
    await waitFor(() => expect(closed).toHaveTextContent("A Google review request is on its way"));
    expect(s.email.reviews[0]).toMatchObject({ auto: false, method: "sent" });
  });

  it("doesn't send on its own when switched off, and removing the payment reopens billing", async () => {
    const user = userEvent.setup();
    const s = await setup({ company: { reviewRequestAuto: false } });
    show(s, `/invoicing/${s.inv.number}`);
    await payTheRest(user);
    const closed = await screen.findByTestId("job-closed");
    await waitFor(() => expect(closed).toHaveTextContent("Automatic review requests are switched off in Settings."));
    expect(s.email.reviews).toHaveLength(0);

    const [last] = (await s.invoices.backend.payments(s.inv.id)).slice(-1);
    await s.invoices.backend.removePayment(last);
    expect((await s.tickets.backend.get(1001))?.stage).toBe("invoicing");
  });

  it("shows on the ticket whether the customer was asked, with Mark as sent until email is set up", async () => {
    const user = userEvent.setup();
    const s = await setup({ ready: false });
    await s.invoices.backend.addPayment(s.inv.id, { amount: s.inv.total - 500, paidOn: "2026-12-02", method: "check", reference: "", note: "" }, null);
    expect((await s.tickets.backend.get(1001))?.stage).toBe("paid");
    show(s, "/tickets/1001");

    const row = await screen.findByTestId("review-request");
    expect(row).toHaveTextContent("Google review not asked yet.");
    await user.click(within(row).getByRole("button", { name: "Send review request" }));
    const sheet = await screen.findByRole("dialog", { name: "Ask Dana Whitfield for a Google review" });
    expect(await within(sheet).findByText(/Sending from the app isn't switched on yet/)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(screen.getByTestId("review-request")).toHaveTextContent("marked as sent from their own email"));
    expect(s.email.reviews[0]).toMatchObject({ method: "manual", auto: false });
  });
});

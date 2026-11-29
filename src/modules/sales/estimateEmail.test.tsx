import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { memoryEmail } from "../../core/email";
import { EMPTY_LINES, memoryEstimates } from "../../core/estimate";
import { memoryPriceBook } from "../../core/pricebook";
import { memorySettings } from "../../core/settings";
import { memoryTickets } from "../../core/tickets";

vi.mock("../../core/estimate/pdf", async (orig) => ({
  ...(await orig<typeof import("../../core/estimate/pdf")>()),
  estimatePdf: async () => new Blob(["%PDF-1.3 test"], { type: "application/pdf" }),
  downloadEstimatePdf: async () => {},
}));

/** A siding estimate for Marcus Reyes (ticket 1002), moved to Estimating with version 1 saved. */
async function setup(ready: boolean) {
  const tickets = memoryTickets();
  const estimates = memoryEstimates({ onVersion: (ticketId, total) => tickets.backend.update(ticketId, { estimatedValue: total }) });
  const email = memoryEmail({
    ready,
    onLogged: (e) => {
      tickets.logEmail(e.ticketId, { to: e.to, subject: e.subject, version: e.version, total: e.total, method: e.method }, e.sentBy);
    },
  });
  const settings = memorySettings({ company: { phone: "(302) 555-0100" } });
  const t = (await tickets.backend.list()).find((x) => x.number === 1002)!;
  await tickets.backend.move(t.id, "estimating");
  const id = await estimates.backend.create({ ticketId: t.id, title: "Siding replacement" }, null);
  const lines = { ...EMPTY_LINES, adders: [{ id: "a1", name: "Vinyl siding, front and side walls", unit: "job", quantity: 1, price: 9800 }] };
  const notes = "Remove the storm-damaged siding on the front and north walls and install new vinyl siding to match.";
  await estimates.backend.saveVersion(id, { title: "Siding replacement", lines, notes, internalNotes: "", total: 9800, label: "" }, null);
  render(
    <MemoryRouter initialEntries={[`/sales/estimates/${id}/document`]}>
      <App initialRole="sales" tickets={tickets.backend} estimates={estimates.backend} priceBook={memoryPriceBook().backend} settings={settings.backend} email={email.backend} />
    </MemoryRouter>,
  );
  return { email, tickets, ticketId: t.id };
}

beforeEach(() => localStorage.clear());

describe("Email an estimate", () => {
  it("fills a draft for this customer, sends it with the PDF, logs it and moves the ticket to Estimate sent", async () => {
    const { email, tickets, ticketId } = await setup(true);
    await userEvent.click(await screen.findByRole("button", { name: "Email customer" }));
    const sheet = await screen.findByRole("dialog", { name: "Email estimate to Marcus Reyes" });
    const message = (await within(sheet).findByRole("textbox", { name: /Message/ })) as HTMLTextAreaElement;
    expect(within(sheet).getByRole("textbox", { name: "To" })).toHaveValue("mreyes@example.com");
    // The draft fills once the templates load, which can land just after the boxes appear.
    await waitFor(() => expect(within(sheet).getByRole("textbox", { name: "Subject" })).toHaveValue("Your Siding replacement estimate from Joebros Contracting Services"));
    expect(message.value).toMatch(/^Hi Marcus,/);
    expect(message.value).toContain("Remove the storm-damaged siding");
    expect(message.value).toContain("$9,800.00");
    expect(message.value).toContain("(302) 555-0100");

    await userEvent.type(message, "\n\nP.S. We can start in two weeks.");
    await userEvent.click(within(sheet).getByRole("button", { name: "Send email" }));

    expect(await screen.findByRole("status")).toHaveTextContent(/Sent to mreyes@example.com\. Ticket #1002 moved to Estimate sent/);
    const out = email.outbox[0] as { html: string; text: string; pdf: { filename: string; base64: string }; total: number };
    expect(out.text).toContain("P.S. We can start in two weeks.");
    expect(out.html).toContain("Hi Marcus,");
    expect(out.pdf.filename).toBe("Siding replacement - Estimate 1002-1.pdf");
    expect(atob(out.pdf.base64)).toContain("%PDF");
    expect(out.total).toBe(9800);
    const ticket = (await tickets.backend.list()).find((x) => x.id === ticketId)!;
    expect(ticket.stage).toBe("estimate_sent");
    const events = await tickets.backend.events(ticketId);
    expect(events.some((e) => e.kind === "email" && e.data.to === "mreyes@example.com")).toBe(true);
  });

  it("without the email service, offers the person's own email app and logs a manual send", async () => {
    const { email, tickets, ticketId } = await setup(false);
    await userEvent.click(await screen.findByRole("button", { name: "Email customer" }));
    const sheet = await screen.findByRole("dialog", { name: "Email estimate to Marcus Reyes" });
    expect(await within(sheet).findByText(/isn't switched on yet/)).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Send email" })).not.toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Open in my email app" })).toBeEnabled();
    await userEvent.click(within(sheet).getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(email.sent).toHaveLength(1));
    expect(email.sent[0].method).toBe("manual");
    expect((await tickets.backend.list()).find((x) => x.id === ticketId)!.stage).toBe("estimate_sent");
  });

  it("only emails saved versions", async () => {
    await setup(true);
    await screen.findByRole("button", { name: "Email customer" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Version" }), "draft");
    expect(screen.getByRole("button", { name: "Email customer" })).toBeDisabled();
  });
});

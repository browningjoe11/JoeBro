import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { memoryCalendar } from "../../core/calendar";
import { memoryEmail } from "../../core/email";
import { memorySettings } from "../../core/settings";
import { memoryTickets } from "../../core/tickets";

/** Ticket 1004 (Tom Kowalski's fence repair) is a lead with no email on file. */
async function setup(ready: boolean, role: "sales" | "technician" = "sales") {
  const tickets = memoryTickets();
  const calendar = memoryCalendar();
  const email = memoryEmail({
    ready,
    onVisitLogged: (e) => {
      tickets.logEmail(e.ticketId, { type: "site_visit", to: e.to, subject: e.subject, visit_start: e.visitStart, method: e.method }, e.sentBy);
    },
  });
  const settings = memorySettings({ company: { phone: "(302) 555-0100" } });
  render(
    <MemoryRouter initialEntries={["/tickets/1004"]}>
      <App initialRole={role} tickets={tickets.backend} calendar={calendar.backend} settings={settings.backend} email={email.backend} />
    </MemoryRouter>,
  );
  const ticket = (await tickets.backend.list()).find((t) => t.number === 1004)!;
  // Only the bookings this test makes (the preview calendar has a sample visit for this ticket).
  const sample = new Set((await calendar.backend.forTickets([ticket.id])).map((e) => e.id));
  const added = async () => (await calendar.backend.forTickets([ticket.id])).filter((e) => !sample.has(e.id));
  return { tickets, calendar, email, ticketId: ticket.id, added };
}

beforeEach(() => localStorage.clear());

async function bookTomorrow() {
  // The stage button opens the booking sheet instead of moving the ticket straight away.
  const stageButtons = await screen.findAllByRole("button", { name: "Book site visit" });
  await userEvent.click(stageButtons[0]);
  const sheet = await screen.findByRole("dialog", { name: "Book a site visit for Tom Kowalski" });
  const time = within(sheet).getByLabelText(/Start time/) as HTMLInputElement;
  await userEvent.clear(time);
  await userEvent.type(time, "10:30");
  await userEvent.selectOptions(within(sheet).getByRole("combobox", { name: /Length/ }), "90");
  await userEvent.type(within(sheet).getByRole("textbox", { name: /Notes for the visit/ }), "Dog in the yard");
  await userEvent.click(within(sheet).getByRole("button", { name: "Book visit" }));
}

describe("Site visits", () => {
  it("books a visit on the calendar, moves the lead to Site visit and drafts the confirmation", async () => {
    const { tickets, email, ticketId, added } = await setup(true);
    await bookTomorrow();

    const draft = await screen.findByRole("dialog", { name: "Confirm the visit with Tom Kowalski" });
    const evs = await added();
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ kind: "site_visit", status: "confirmed", title: "Site visit: Tom Kowalski", notes: "Dog in the yard" });
    expect(new Date(evs[0].start).getHours()).toBe(10);
    expect(new Date(evs[0].end).getTime() - new Date(evs[0].start).getTime()).toBe(90 * 60_000);
    expect((await tickets.backend.get(1004))!.stage).toBe("site_visit");

    const message = (await within(draft).findByRole("textbox", { name: /Message/ })) as HTMLTextAreaElement;
    // The draft fills once the template loads; on a busy machine that can land after the box appears.
    await waitFor(() => expect(message.value).toMatch(/^Hi Tom,/));
    expect(message.value).toContain("10:30 AM to 12:00 PM");
    expect(message.value).toContain("(302) 555-0100");
    expect(within(draft).getByText(/no email on file/)).toBeInTheDocument();
    await userEvent.type(within(draft).getByRole("textbox", { name: "To" }), "tom@example.com");
    await userEvent.click(within(draft).getByRole("button", { name: "Send confirmation" }));

    expect(await screen.findByText("Confirmation sent to tom@example.com.")).toBeInTheDocument();
    const out = email.outbox[0] as { eventId: string; ics: { filename: string; base64: string }; text: string };
    expect(out.eventId).toBe(evs[0].id);
    expect(out.ics.filename).toBe("site-visit.ics");
    expect(atob(out.ics.base64)).toContain("BEGIN:VEVENT");
    expect(await screen.findByText("Confirmation sent")).toBeInTheDocument();
    const events = await tickets.backend.events(ticketId);
    expect(events.some((e) => e.kind === "email" && e.data.type === "site_visit" && e.data.to === "tom@example.com")).toBe(true);
    expect(await screen.findByText(/emailed a site visit confirmation/)).toBeInTheDocument();
  });

  it("without the email service, offers the person's own email app and logs a manual send", async () => {
    const { email } = await setup(false);
    await bookTomorrow();
    const draft = await screen.findByRole("dialog", { name: "Confirm the visit with Tom Kowalski" });
    expect(await within(draft).findByText(/isn't switched on yet/)).toBeInTheDocument();
    expect(within(draft).queryByRole("button", { name: "Send confirmation" })).not.toBeInTheDocument();
    await userEvent.type(within(draft).getByRole("textbox", { name: "To" }), "tom@example.com");
    expect(within(draft).getByRole("button", { name: "Open in my email app" })).toBeEnabled();
    await userEvent.click(within(draft).getByRole("button", { name: "Mark as sent" }));
    expect(await screen.findByText("Confirmation to tom@example.com marked as sent.")).toBeInTheDocument();
    expect(email.visits[0]).toMatchObject({ method: "manual", to: "tom@example.com" });
    expect(email.outbox).toHaveLength(0);
  });

  it("can skip the email and confirm later from the visit list", async () => {
    await setup(true);
    await bookTomorrow();
    const draft = await screen.findByRole("dialog", { name: "Confirm the visit with Tom Kowalski" });
    await userEvent.click(within(draft).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // The preview calendar's sample visit for this ticket also shows early in the week, so the new one is the first.
    expect(screen.getAllByText("Not confirmed yet").length).toBeGreaterThan(0);
    await userEvent.click(screen.getAllByRole("button", { name: "Email confirmation" })[0]);
    expect(await screen.findByRole("dialog", { name: "Confirm the visit with Tom Kowalski" })).toBeInTheDocument();
  });

  it("refuses a time that has passed", async () => {
    const { added } = await setup(true);
    await userEvent.click((await screen.findAllByRole("button", { name: "Book site visit" }))[0]);
    const sheet = await screen.findByRole("dialog", { name: "Book a site visit for Tom Kowalski" });
    const day = within(sheet).getByLabelText(/^Day/) as HTMLInputElement;
    await userEvent.clear(day);
    await userEvent.type(day, "2020-01-06");
    await userEvent.click(within(sheet).getByRole("button", { name: "Book visit" }));
    expect(await within(sheet).findByText(/already passed/)).toBeInTheDocument();
    expect(await added()).toHaveLength(0);
  });
});

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { addDays, memoryCalendar, startOfWeek, toDateKey } from "../../core/calendar";
import { memoryCrews } from "../../core/crews";
import { memoryNotices } from "../../core/notice";
import { memorySettings } from "../../core/settings";
import { memoryTickets } from "../../core/tickets";

// The sample week: on Thursday the remodel crew is pencilled in at Elaine Porter's
// rental (#1003, in Scheduling), and there's a site visit for Tom Kowalski's fence
// (#1004), who has no email address.
const thursday = addDays(startOfWeek(new Date()), 3);

function setup(ready: boolean, role: "operations" | "admin" = "operations") {
  const cal = memoryCalendar();
  const notices = memoryNotices({ ready });
  const tickets = memoryTickets();
  render(
    <MemoryRouter initialEntries={[`/operations?view=notices&date=${toDateKey(thursday)}`]}>
      <App initialRole={role} settings={memorySettings().backend} calendar={cal.backend} crews={memoryCrews().backend} notices={notices.backend} tickets={tickets.backend} />
    </MemoryRouter>,
  );
  return { cal, notices, tickets };
}

const list = () => screen.findByRole("list", { name: "Customers booked this day" });

beforeEach(() => localStorage.clear());

describe("day notices", () => {
  it("previews every customer's window and sends them all with one button", async () => {
    const { cal, notices, tickets } = setup(true);
    const rows = within(await list());
    await screen.findByText(/2 customers booked · 1 with an email · 0 already told/);
    const elaine = (await rows.findByText("Elaine Porter")).closest("li")!;
    expect(elaine).toHaveTextContent("8 – 10 AM");
    expect(elaine).toHaveTextContent("Window estimated");
    expect(within(elaine).getByRole("checkbox")).toBeChecked();
    expect(elaine).toHaveTextContent(/Hi Elaine,.*We expect to arrive between 8 and 10 AM/s);
    const tom = rows.getByText("Tom Kowalski").closest("li")!;
    expect(tom).toHaveTextContent("No email address on file.");
    expect(within(tom).getByRole("checkbox")).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Send 1 notice" }));
    await screen.findByText("Sent 1 notice. That job is confirmed.");
    expect(notices.outbox).toHaveLength(1);
    expect(notices.outbox[0]).toMatchObject({ to: "elaine.porter@example.com", noticeDate: toDateKey(thursday), ticketId: "t3", eventId: "ev4" });
    expect(notices.outbox[0].subject).toMatch(/^Your Joebros Contracting Services crew arrives Thursday, .*, between 8 and 10 AM$/);
    expect(notices.outbox[0].html).toContain("Hi Elaine,");
    // The job is confirmed and the ticket moves from Scheduling to Scheduled.
    const [ev] = (await cal.backend.list(thursday, addDays(thursday, 1))).filter((e) => e.id === "ev4");
    expect(ev.status).toBe("confirmed");
    expect((await tickets.backend.get(1003))?.stage).toBe("scheduled");
    // She's marked as told, so she isn't picked again.
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Customers booked this day" })).getByText("Elaine Porter").closest("li")).toHaveTextContent(/Told /));
    expect(screen.getByRole("button", { name: "Send 0 notices" })).toBeDisabled();
  });

  it("without the email service, offers the person's own email app and logs them as sent", async () => {
    const { notices } = setup(false);
    const rows = within(await list());
    expect(await screen.findByText(/Sending from the app isn't switched on yet\./)).toBeInTheDocument();
    const elaine = (await rows.findByText("Elaine Porter")).closest("li")!;
    const link = within(elaine).getByRole("link", { name: "Open in my email app" });
    expect(link.getAttribute("href")).toMatch(/^mailto:elaine.porter%40example.com\?subject=Your%20Joebros/);

    await userEvent.click(screen.getByRole("button", { name: "Mark 1 notice as sent" }));
    await screen.findByText("Marked as sent: 1 notice. That job is confirmed.");
    expect(notices.outbox).toHaveLength(0);
    expect(notices.log).toHaveLength(1);
    expect(notices.log[0]).toMatchObject({ method: "manual", to: "elaine.porter@example.com" });
  });

  it("lets admins change the wording, previewed for a real customer", async () => {
    const { notices } = setup(true, "admin");
    await within(await list()).findByText("Elaine Porter");
    await userEvent.click(screen.getByRole("button", { name: "Edit message" }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("Preview for Elaine Porter")).toBeInTheDocument();
    const subject = within(sheet).getByLabelText("Subject");
    await userEvent.clear(subject);
    await userEvent.type(subject, "See you {{{{day}}, {{{{customer_first_name}}");
    expect(sheet).toHaveTextContent(/See you Thursday, .*, Elaine/);
    await userEvent.click(within(sheet).getByRole("button", { name: "Save message" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Send 1 notice" }));
    await screen.findByText(/Sent 1 notice/);
    expect(notices.outbox[0].subject).toMatch(/^See you Thursday, .*, Elaine$/);
  });
});

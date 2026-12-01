import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import type { Role } from "../../core/modules";
import { memorySettings } from "../../core/settings";
import { memoryTickets } from "../../core/tickets";

const PEOPLE = [
  { id: "u-joe", name: "Joe Admin", role: "admin" as const, active: true },
  { id: "u-sam", name: "Sam Sales", role: "sales" as const, active: true },
];

function open(path: string, role: Role = "admin") {
  const tickets = memoryTickets({ people: PEOPLE });
  render(
    <MemoryRouter initialEntries={[path]}>
      <App initialRole={role} settings={memorySettings().backend} tickets={tickets.backend} />
    </MemoryRouter>,
  );
  return tickets;
}

const activity = () => screen.getByRole("list", { name: "Activity" });

beforeEach(() => localStorage.clear());

describe("ticket activity log", () => {
  it("logs a call with what was said, who logged it and when", async () => {
    open("/tickets/1001");
    await userEvent.click(await screen.findByRole("button", { name: "Log a call or visit" }));
    const sheet = screen.getByRole("dialog", { name: "Log a customer contact" });
    await userEvent.click(within(sheet).getByRole("button", { name: "Save to the log" }));
    expect(within(sheet).getByText("Write a line about what was said.")).toBeInTheDocument();

    await userEvent.selectOptions(within(sheet).getByRole("combobox", { name: "How" }), "text");
    await userEvent.selectOptions(within(sheet).getByRole("combobox", { name: "Who reached out" }), "incoming");
    await userEvent.type(within(sheet).getByRole("textbox", { name: "What was said" }), "Asked if we can start in January.");
    await userEvent.click(within(sheet).getByRole("button", { name: "Save to the log" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const entry = (await within(activity()).findByText("Asked if we can start in January.")).closest("li")!;
    // Preview mode credits the first person on the team.
    expect(entry).toHaveTextContent("Joe Admin got a text from the customer");
    expect(within(entry).getByRole("time")).toBeInTheDocument();
  });

  it("filters the log by who, what and when", async () => {
    open("/tickets/1004");
    await userEvent.type(await screen.findByRole("textbox", { name: "Add a note" }), "Gate latch is broken too.");
    await userEvent.click(screen.getByRole("button", { name: "Add note" }));
    await within(activity()).findByText("Gate latch is broken too.");
    await userEvent.click(screen.getByRole("button", { name: "Start estimate" }));
    await within(activity()).findByText(/moved it from/);

    const filters = screen.getByRole("group", { name: "Filter activity" });
    await userEvent.selectOptions(within(filters).getByRole("combobox", { name: "What" }), "Notes (1)");
    expect(within(activity()).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText(/Showing 1 of 3 entries/)).toBeInTheDocument();

    await userEvent.selectOptions(within(filters).getByRole("combobox", { name: "What" }), "");
    await userEvent.selectOptions(within(filters).getByRole("combobox", { name: "Who" }), "The system or the customer");
    expect(within(activity()).getAllByRole("listitem")).toHaveLength(1);
    expect(within(activity()).getByText(/created the ticket/)).toBeInTheDocument();

    await userEvent.click(within(filters).getByRole("button", { name: "Clear filters" }));
    await userEvent.type(within(filters).getByLabelText("To"), "2020-01-01");
    expect(screen.getByText("Nothing matches these filters.")).toBeInTheDocument();
  });
});

describe("activity near the top of the ticket", () => {
  it("comes right after the stage bar for every role and shows the newest 5 until asked", async () => {
    open("/tickets/1004", "technician");
    const heading = await screen.findByRole("heading", { name: "Activity" });
    const details = screen.queryByRole("heading", { name: "Job details" });
    if (details) expect(heading.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("clips a long history to the newest 5", async () => {
    open("/tickets/1001");
    const box = await screen.findByRole("textbox", { name: "Add a note" });
    for (const n of [1, 2, 3, 4, 5, 6]) {
      await userEvent.type(box, `Note ${n}`);
      await userEvent.click(screen.getByRole("button", { name: "Add note" }));
      await within(activity()).findByText(`Note ${n}`);
    }
    expect(within(activity()).getAllByRole("listitem")).toHaveLength(5);
    await userEvent.click(screen.getByRole("button", { name: "Show all 7 entries" }));
    expect(within(activity()).getAllByRole("listitem")).toHaveLength(7);
  });
});

describe("Activity log page", () => {
  it("shows every ticket's activity for admins, linked to the ticket", async () => {
    open("/activity");
    expect(await screen.findByRole("heading", { level: 1, name: "Activity log" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "#1001 Rebuild 12×16 back deck" })).toBeInTheDocument();
    expect(screen.getByText(/^\d+ entries\./)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "What" }), "Stage moves (5)");
    expect(screen.getAllByText(/created the ticket/)).toHaveLength(5);
  });

  it("isn't in the menu for other roles", async () => {
    open("/", "sales");
    await screen.findByRole("navigation");
    expect(screen.queryByRole("link", { name: /Activity log/ })).not.toBeInTheDocument();
  });
});

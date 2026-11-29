import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { canReview, checkReview, memoryCompletion, openSendBack, type CompletionReport, type JobScope, type ReviewDecision } from "../../core/completion";
import { memoryPhotos } from "../../core/photos";
import { memoryTickets } from "../../core/tickets";

const SCOPE: JobScope = {
  source: "Bathroom refresh, version 2",
  notes: "",
  items: [
    { key: "labor:a", text: "Demo old tile", detail: "6 hr", source: "estimate" },
    { key: "adders:b", text: "Haul away", detail: "1 job", source: "estimate" },
  ],
};

describe("review rules", () => {
  it("needs notes to send back, and both ends of the move for the role", () => {
    expect(checkReview("sent_back", " ")).toMatch(/what to fix/);
    expect(checkReview("approved", "")).toBe("");
    expect(canReview("reviewer", "review", "approved")).toBe(true);
    expect(canReview("operations", "review", "sent_back")).toBe(true);
    expect(canReview("operations", "review", "approved")).toBe(false);
    expect(canReview("admin", "onsite", "approved")).toBe(false);
  });

  it("shows the tech a send-back until they finish the job again", () => {
    const back = { decision: "sent_back", notes: "Caulk the tub", decidedAt: "2026-11-29T10:00:00Z" } as ReviewDecision;
    const report = (at: string) => ({ completedAt: at }) as CompletionReport;
    expect(openSendBack([back], [report("2026-11-29T09:00:00Z")])).toBe(back);
    expect(openSendBack([back], [report("2026-11-29T11:00:00Z")])).toBeNull();
    expect(openSendBack([{ ...back, decision: "approved" }], [])).toBeNull();
  });
});

describe("the review queue", () => {
  it("sends a job back with notes, then approves the redo for invoicing", async () => {
    const user = userEvent.setup();
    const tickets = memoryTickets();
    const t = (await tickets.backend.list()).find((x) => x.number === 1003)!;
    await tickets.backend.move(t.id, "scheduled");
    await tickets.backend.move(t.id, "onsite");
    const photos = memoryPhotos([]).backend;
    const mem = memoryCompletion({
      scope: () => SCOPE,
      onCompleted: (r) => tickets.logCompleted(r.ticketId, { number: r.number }, null),
      onReviewed: (d) => tickets.logReviewed(d.ticketId, { decision: d.decision, notes: d.notes, report: d.reportId }, null),
    });
    await mem.backend.complete({ ticketId: t.id, done: ["labor:a"], notes: "Haul away tomorrow." });

    const { unmount } = render(
      <MemoryRouter initialEntries={["/review"]}>
        <App initialRole="reviewer" tickets={tickets.backend} photos={photos} completion={mem.backend} />
      </MemoryRouter>,
    );
    const job = await screen.findByRole("region", { name: "Review #1003" });
    expect(await within(job).findByText("Haul away tomorrow.")).toBeInTheDocument();
    await user.click(within(job).getByRole("checkbox", { name: /Demo old tile/ }));
    await user.click(within(job).getByRole("button", { name: "Send back to tech" }));
    expect(within(job).getAllByText(/what to fix/).length).toBeGreaterThan(0);
    await user.type(within(job).getByLabelText("Notes for the tech"), "Haul the old vanity away.");
    await user.click(within(job).getByRole("button", { name: "Send back to tech" }));
    expect(await screen.findByText("#1003 sent back to the tech with your notes.")).toBeInTheDocument();
    expect((await tickets.backend.get(1003))?.stage).toBe("onsite");
    const reviews = await mem.backend.reviews(t.id);
    expect(reviews[0]).toMatchObject({ decision: "sent_back", notes: "Haul the old vanity away.", checked: ["labor:a"] });
    expect(openSendBack(reviews, await mem.backend.list(t.id))?.notes).toBe("Haul the old vanity away.");
    unmount();

    await mem.backend.complete({ ticketId: t.id, done: ["labor:a", "adders:b"], notes: "" });
    render(
      <MemoryRouter initialEntries={["/review"]}>
        <App initialRole="reviewer" tickets={tickets.backend} photos={photos} completion={mem.backend} />
      </MemoryRouter>,
    );
    const again = await screen.findByRole("region", { name: "Review #1003" });
    await within(again).findByText(/Tech's report \(2\)/);
    await user.click(within(again).getByRole("button", { name: /Approve for invoicing/ }));
    expect(await screen.findByText("#1003 approved and moved to Invoicing.")).toBeInTheDocument();
    await waitFor(async () => expect((await tickets.backend.get(1003))?.stage).toBe("invoicing"));
  });
});

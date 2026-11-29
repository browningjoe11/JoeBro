import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { buildScope, canComplete, checkCompletion, memoryCompletion, photoPairs, type JobScope } from "../../core/completion";
import { EMPTY_LINES } from "../../core/estimate";
import { memoryPhotos, type TicketPhoto } from "../../core/photos";
import { memoryTickets } from "../../core/tickets";
import type { TicketUpsell } from "../../core/upsells";

const SCOPE: JobScope = {
  source: "Bathroom refresh, version 2",
  notes: "Retile the floor and swap the vanity.",
  items: [
    { key: "labor:a", text: "Demo old tile", detail: "6 hr", source: "estimate" },
    { key: "upsell:u1", text: "Fix subfloor", detail: "2 hr", source: "upsell" },
  ],
};

describe("completion rules", () => {
  it("builds the checklist from estimate lines and approved upsells, without prices", () => {
    const lines = {
      ...EMPTY_LINES,
      labor: [{ id: "a", name: "Demo old tile", unit: "hr", quantity: 6, rate: 75 }],
      materials: [{ id: "m", name: "Tile", unit: "sq ft", quantity: 42.5, unitCost: 4, markupPct: 30 }],
      adders: [{ id: "d", name: "", unit: "job", quantity: 1, price: 150 }],
    };
    const up = (id: string, status: TicketUpsell["status"]) => ({ id, name: "Fix subfloor", quantity: 2, unit: "hr", status }) as TicketUpsell;
    const s = buildScope({ title: "Bath", lines, notes: "", version: 2 }, [up("u1", "approved"), up("u2", "proposed")], "Ticket scope");
    expect(s.source).toBe("Bath, version 2");
    expect(s.notes).toBe("Ticket scope");
    expect(s.items.map((i) => [i.key, i.text, i.detail])).toEqual([
      ["labor:a", "Demo old tile", "6 hr"],
      ["materials:m", "Tile", "42.5 sq ft"],
      ["adders:d", "Unnamed line", "1 job"],
      ["upsell:u1", "Fix subfloor", "2 hr"],
    ]);
    expect(JSON.stringify(s)).not.toMatch(/75|rate|price/);
    expect(buildScope(null, [], "").items).toEqual([]);
  });

  it("asks for notes when anything is left undone, or when there's no scope", () => {
    expect(checkCompletion(SCOPE.items, new Set(["labor:a"]), "")).toMatch(/why some scope items/);
    expect(checkCompletion(SCOPE.items, new Set(["labor:a"]), "Back ordered")).toBeNull();
    expect(checkCompletion(SCOPE.items, new Set(["labor:a", "upsell:u1"]), "")).toBeNull();
    expect(checkCompletion([], new Set(), " ")).toMatch(/what was done/);
  });

  it("lets the roles that run jobs complete them from Scheduled or Onsite", () => {
    expect(canComplete("technician", "onsite")).toBe(true);
    expect(canComplete("operations", "scheduled")).toBe(true);
    expect(canComplete("reviewer", "scheduled")).toBe(false);
    expect(canComplete("sales", "onsite")).toBe(false);
    expect(canComplete("admin", "review")).toBe(false);
  });

  it("pairs before and after photos row by row", () => {
    const p = (id: string, tag: "before" | "after") => ({ id, tag });
    expect(photoPairs([p("b1", "before"), p("a1", "after"), p("a2", "after")]).map(([b, a]) => [b?.id ?? null, a?.id ?? null])).toEqual([
      ["b1", "a1"],
      [null, "a2"],
    ]);
  });
});

const photo = (id: string, ticketId: string, tag: "before" | "after", caption: string): TicketPhoto => ({
  id,
  ticketId,
  tag,
  caption,
  url: `data:image/png;base64,${id}`,
  thumbUrl: `data:image/png;base64,${id}`,
  width: 10,
  height: 10,
  bytes: 10,
  takenAt: null,
  uploadedBy: null,
  createdAt: `2026-11-29T10:0${id.length}:00Z`,
});

describe("marking a job complete on the ticket", () => {
  it("writes the report with photos side by side and moves the ticket to Review", async () => {
    const user = userEvent.setup();
    const tickets = memoryTickets();
    const t = (await tickets.backend.list()).find((x) => x.number === 1003)!;
    await tickets.backend.move(t.id, "scheduled");
    await tickets.backend.move(t.id, "onsite");
    const photos = memoryPhotos([photo("b", t.id, "before", "Old tile"), photo("aa", t.id, "after", "New tile")]).backend;
    const completion = memoryCompletion({
      scope: () => SCOPE,
      photos: (id) => photos.list(id),
      onCompleted: (r) => tickets.logCompleted(r.ticketId, { number: r.number, done: r.scope.filter((i) => i.done).length, total: r.scope.length, before: 1, after: 1 }, null),
    }).backend;
    render(
      <MemoryRouter initialEntries={["/tickets/1003"]}>
        <App initialRole="operations" tickets={tickets.backend} photos={photos} completion={completion} />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole("button", { name: "Mark job complete" }));
    const sheet = await screen.findByRole("dialog", { name: /Mark complete/ });
    expect(await within(sheet).findByText("From Bathroom refresh, version 2")).toBeInTheDocument();
    expect(within(sheet).getByText("1 before · 1 after photos go on the report.")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("checkbox", { name: /Demo old tile/ }));
    await user.click(within(sheet).getByRole("button", { name: "Mark complete and send to Review" }));
    expect(within(sheet).getAllByText(/why some scope items/).length).toBeGreaterThan(0);
    await user.type(within(sheet).getByLabelText("Notes for the office"), "Subfloor fix moved to Monday.");
    await user.click(within(sheet).getByRole("button", { name: "Mark complete and send to Review" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const report = await screen.findByRole("article", { name: "Completion report 1" });
    expect(within(report).getByText("1 of 2 done")).toBeInTheDocument();
    expect(within(report).getByText("Subfloor fix moved to Monday.")).toBeInTheDocument();
    const grid = within(report).getByRole("table", { name: "Before and after photos side by side" });
    expect(within(grid).getByRole("img", { name: "Old tile" })).toBeInTheDocument();
    expect(within(grid).getByRole("img", { name: "New tile" })).toBeInTheDocument();
    expect(screen.getAllByText("Review").length).toBeGreaterThan(0);
    expect(await screen.findByText(/marked the job complete/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark job complete" })).not.toBeInTheDocument();
  });
});

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { memoryCompletion, type JobScope } from "../../core/completion";
import type { JobReportDocument } from "../../core/jobReport";
import { memoryPhotos, type TicketPhoto } from "../../core/photos";
import { memoryTickets } from "../../core/tickets";

const downloads = vi.hoisted(() => [] as { doc: JobReportDocument; name: string }[]);
vi.mock("../../core/jobReport", async (orig) => {
  const real = await orig<typeof import("../../core/jobReport")>();
  return {
    ...real,
    loadReportImages: async () => new Map(),
    downloadJobReportPdf: async (doc: JobReportDocument, name: string) => {
      downloads.push({ doc, name });
    },
  };
});

const SCOPE: JobScope = {
  source: "Bathroom refresh, version 2",
  notes: "Retile the floor.",
  items: [
    { key: "labor:a", text: "Demo old tile", detail: "6 hr", source: "estimate" },
    { key: "upsell:u1", text: "Fix subfloor", detail: "2 hr", source: "upsell" },
  ],
};

const photo = (id: string, ticketId: string, tag: "before" | "after", caption: string, at: string): TicketPhoto => ({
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
  createdAt: at,
});

async function setup() {
  const tickets = memoryTickets();
  const t = (await tickets.backend.list()).find((x) => x.number === 1003)!;
  const photos = memoryPhotos([photo("b1", t.id, "before", "Old tile", "2026-12-01T10:00:00Z"), photo("a1", t.id, "after", "New tile", "2026-12-03T10:00:00Z")]).backend;
  const completion = memoryCompletion({ scope: () => SCOPE, photos: (id) => photos.list(id) }).backend;
  await completion.complete({ ticketId: t.id, done: ["labor:a"], notes: "Subfloor needs a second visit. Office only." });
  return { tickets, photos, completion };
}

describe("customer job report from the ticket", () => {
  beforeEach(() => {
    downloads.length = 0;
  });

  it("lets the office add a note, leave photos off and download the PDF", async () => {
    const user = userEvent.setup();
    const { tickets, photos, completion } = await setup();
    render(
      <MemoryRouter initialEntries={["/tickets/1003"]}>
        <App initialRole="admin" tickets={tickets.backend} photos={photos} completion={completion} />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole("button", { name: "Customer report (PDF)" }));
    const sheet = await screen.findByRole("dialog", { name: "Customer job report" });
    expect(within(sheet).getByText("2 of 2")).toBeInTheDocument();
    await user.type(within(sheet).getByLabelText(/Note to the customer/), "Keep off the floor for a day.");
    await user.click(within(sheet).getByRole("checkbox", { name: "Include before photo: Old tile" }));
    expect(within(sheet).getByText("1 of 2")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("checkbox", { name: /still to do/ }));
    await user.click(within(sheet).getByRole("button", { name: "Download PDF" }));

    expect(await within(sheet).findByRole("status")).toHaveTextContent(/Saved .*Job report 1003\.pdf/);
    expect(downloads).toHaveLength(1);
    const { doc } = downloads[0];
    expect(doc.note).toEqual(["Keep off the floor for a day."]);
    expect(doc.done.map((i) => i.text)).toEqual(["Demo old tile"]);
    expect(doc.notDone).toEqual([]);
    expect(doc.pairs.map(([b, a]) => [b?.id ?? null, a?.id ?? null])).toEqual([[null, "a1"]]);
    expect(JSON.stringify(doc)).not.toMatch(/Office only/);
  });

  it("isn't offered to techs", async () => {
    const { tickets, photos, completion } = await setup();
    render(
      <MemoryRouter initialEntries={["/tickets/1003"]}>
        <App initialRole="technician" tickets={tickets.backend} photos={photos} completion={completion} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("article", { name: "Completion report 1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Customer report (PDF)" })).not.toBeInTheDocument();
  });
});

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { CurrentUserProvider } from "../../core/currentUser";
import type { Role } from "../../core/modules";
import { memoryPhotos, PhotosProvider, type PreparedPhoto, type TicketPhoto } from "../../core/photos";
import { PhotoBoard } from "./TicketPhotos";

/** Stand-in for the canvas shrink (jsdom has no canvas): a 1600px photo of about 300 KB. */
const fakePrepare = async (file: File): Promise<PreparedPhoto> => {
  if (file.name.endsWith(".pdf")) throw new Error(`${file.name} isn't a picture.`);
  return {
    full: new Blob([new Uint8Array(300 * 1024)], { type: "image/jpeg" }),
    thumb: new Blob(["t"], { type: "image/jpeg" }),
    width: 1600,
    height: 1200,
    takenAt: "2026-11-28T14:00:00.000Z",
  };
};
const photoFile = (name = "IMG_0001.jpg") => new File(["raw"], name, { type: "image/jpeg" });

function renderBoard(opts: { role?: Role; userId?: string | null; seed?: TicketPhoto[] } = {}) {
  const photos = memoryPhotos(opts.seed);
  render(
    <CurrentUserProvider user={{ id: opts.userId ?? null, name: "Someone", role: opts.role ?? "technician" }}>
      <PhotosProvider backend={photos.backend}>
        <PhotoBoard ticketId="t3" prepare={fakePrepare} />
      </PhotosProvider>
    </CurrentUserProvider>,
  );
  return photos;
}

const group = (tag: "Before" | "After" | "Daily update") => screen.getByRole("region", { name: `${tag} photos` });

describe("daily update photos", () => {
  it("groups daily update photos under their day, numbered from the first day", async () => {
    const seed = (id: string, createdAt: string, takenAt: string | null = null): TicketPhoto => ({
      id, ticketId: "t3", tag: "progress", caption: id, url: "data:image/jpeg;base64,x", thumbUrl: "data:image/jpeg;base64,x",
      width: 10, height: 10, bytes: 10, takenAt, uploadedBy: null, createdAt,
    });
    renderBoard({
      role: "admin",
      seed: [
        // 10 PM in Delaware on Dec 8 is already Dec 9 in UTC.
        seed("framing done", "2026-12-09T03:00:00Z"),
        seed("decking half", "2026-12-09T21:00:00Z"),
        // Uploaded the next morning, but the file says it was taken the evening before.
        seed("railing up", "2026-12-10T13:00:00Z", "2026-12-09T22:30:00Z"),
      ],
    });
    const daily = await screen.findByRole("region", { name: "Daily update photos" });
    expect(within(daily).getAllByRole("heading", { level: 5 }).map((h) => h.textContent)).toEqual(["Day 1 · Tuesday, December 8, 2026", "Day 2 · Wednesday, December 9, 2026"]);
    expect(within(daily).getAllByRole("button", { name: /^Open/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Open daily update photo, day 1, 1: framing done",
      "Open daily update photo, day 2, 1: decking half",
      "Open daily update photo, day 2, 2: railing up",
    ]);
    expect(screen.getByLabelText("Add daily update photos")).toBeInTheDocument();
  });
});

describe("before and after photos", () => {
  it("adds several before photos from the camera or library and shows them under Before", async () => {
    const user = userEvent.setup();
    const photos = renderBoard();
    await screen.findByText("No before photos yet.");
    await user.upload(screen.getByLabelText("Add before photos"), [photoFile("a.jpg"), photoFile("b.jpg")]);
    await waitFor(() => expect(within(group("Before")).getAllByRole("button", { name: /Open before photo/ })).toHaveLength(2));
    expect(within(group("After")).getByText("No after photos yet.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Photo uploads" })).not.toBeInTheDocument();
    const stored = [...photos.store.values()];
    expect(stored.map((p) => [p.tag, p.ticketId, p.bytes])).toEqual([
      ["before", "t3", 300 * 1024],
      ["before", "t3", 300 * 1024],
    ]);
  });

  it("keeps a failed upload on screen with Try again, then uploads it", async () => {
    const user = userEvent.setup();
    const photos = renderBoard();
    await screen.findByText("No after photos yet.");
    photos.control.failNext = true;
    await user.upload(screen.getByLabelText("Add after photos"), photoFile());
    expect(await screen.findByRole("alert")).toHaveTextContent("Didn't upload: No signal");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(group("After")).getAllByRole("button", { name: /Open after photo/ })).toHaveLength(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says plainly when a file isn't a picture, and Dismiss clears it", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderBoard();
    await screen.findByText("No after photos yet.");
    await user.upload(screen.getByLabelText("Add after photos"), new File(["%PDF"], "quote.pdf", { type: "application/pdf" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("quote.pdf isn't a picture.");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("opens a photo big, moves it to After with a caption, and deletes it", async () => {
    const user = userEvent.setup();
    renderBoard({ role: "operations" });
    await screen.findByText("No before photos yet.");
    await user.upload(screen.getByLabelText("Add before photos"), photoFile());
    await user.click(await within(group("Before")).findByRole("button", { name: "Open before photo 1" }));
    const sheet = screen.getByRole("dialog", { name: "Before photo" });
    expect(within(sheet).getByText(/1600×1200 · 300 KB/)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "After" }));
    await user.type(within(sheet).getByLabelText("Caption"), "New vanity in");
    await user.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(await within(group("After")).findByRole("button", { name: "Open after photo 1: New vanity in" })).toBeInTheDocument();
    expect(within(group("Before")).getByText("No before photos yet.")).toBeInTheDocument();

    await user.click(within(group("After")).getByRole("button", { name: /Open after photo 1/ }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete photo" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(within(group("After")).getByText("No after photos yet.")).toBeInTheDocument();
  });

  it("lets a tech look at, but not change, a photo someone else took", async () => {
    const user = userEvent.setup();
    const seed: TicketPhoto = {
      id: "p-office",
      ticketId: "t3",
      tag: "before",
      caption: "Water damage behind the tub",
      url: "data:image/jpeg;base64,AA==",
      thumbUrl: "data:image/jpeg;base64,AA==",
      width: 1600,
      height: 1200,
      bytes: 200_000,
      takenAt: null,
      uploadedBy: "user-office",
      createdAt: "2026-11-27T12:00:00.000Z",
    };
    renderBoard({ role: "technician", userId: "user-rosa", seed: [seed] });
    await user.click(await screen.findByRole("button", { name: "Open before photo 1: Water damage behind the tub" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Water damage behind the tub")).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(within(sheet).queryByLabelText("Caption")).not.toBeInTheDocument();
  });

  const seeded = (id: string, uploadedBy: string, caption = ""): TicketPhoto => ({
    id, ticketId: "t3", tag: "before", caption, url: "data:image/jpeg;base64,AA==", thumbUrl: "data:image/jpeg;base64,AA==",
    width: 1600, height: 1200, bytes: 200_000, takenAt: null, uploadedBy, createdAt: "2026-11-27T12:00:00.000Z",
  });

  it("deletes a photo from the trash button on its thumbnail, after a confirm", async () => {
    const user = userEvent.setup();
    const photos = renderBoard({ role: "technician", userId: "user-rosa", seed: [seeded("p1", "user-rosa", "Old sink"), seeded("p2", "user-rosa")] });
    await user.click(await screen.findByRole("button", { name: "Delete before photo 1" }));
    const sheet = screen.getByRole("dialog", { name: "Delete this photo?" });
    expect(within(sheet).getByText(/\("Old sink"\) is deleted for good/)).toBeInTheDocument();

    // Keep it changes nothing.
    await user.click(within(sheet).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(photos.store.size).toBe(2);

    await user.click(within(group("Before")).getByRole("button", { name: "Delete before photo 1" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete photo" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(within(group("Before")).getAllByRole("button", { name: /Open before photo/ })).toHaveLength(1);
    expect([...photos.store.keys()]).toEqual(["p2"]);
  });

  it("shows the trash button only on photos the person may delete", async () => {
    const seed = [seeded("mine", "user-rosa"), seeded("office", "user-office")];
    renderBoard({ role: "technician", userId: "user-rosa", seed });
    await screen.findAllByRole("button", { name: /Open before photo/ });
    expect(within(group("Before")).getAllByRole("button", { name: /^Delete/ })).toHaveLength(1);
  });

  it("lets an admin delete anyone's photo", async () => {
    renderBoard({ role: "admin", userId: "user-joe", seed: [seeded("office", "user-office"), seeded("tech", "user-rosa")] });
    await screen.findAllByRole("button", { name: /Open before photo/ });
    expect(within(group("Before")).getAllByRole("button", { name: /^Delete/ })).toHaveLength(2);
  });

  it("shows the photos on the ticket screen", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/tickets/1003"]}>
        <App initialRole="operations" />
      </MemoryRouter>,
    );
    const section = (await screen.findByRole("heading", { name: "Photos" })).closest("section")!;
    expect(await within(section).findByText("No before photos yet.")).toBeInTheDocument();
    expect(within(section).getByLabelText("Add after photos")).toBeInTheDocument();
    await user.click(within(section).getByRole("button", { name: "Photos" }));
    expect(within(section).queryByLabelText("Add after photos")).not.toBeVisible();
  });
});

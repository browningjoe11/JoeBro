import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { addDays, CalendarProvider, memoryCalendar, startOfWeek, toDateKey, type CalendarBackend } from "../../core/calendar";
import { ContactsProvider, memoryContacts } from "../../core/contacts";
import { CrewsProvider, memoryCrews, type CrewsBackend } from "../../core/crews";
import { CurrentUserProvider } from "../../core/currentUser";
import { memoryPhotos, PhotosProvider } from "../../core/photos";
import { memoryPriceBook, PriceBookProvider } from "../../core/pricebook";
import { memoryUpsells, UpsellsProvider } from "../../core/upsells";
import { memoryTickets, TicketsProvider } from "../../core/tickets";
import { MyDay } from "./MyDay";

// The sample remodel crew has the bathroom job (#1003) on Wednesday and Thursday of this week.
const wednesday = addDays(startOfWeek(new Date()), 2);
const noSignal = () => Promise.reject(new TypeError("Failed to fetch"));

/** Rosa, a signed-in tech on the remodel crew. `offline` makes every server call fail, as with no signal. */
async function openAsRosa(date: Date, { offline = false } = {}) {
  const crews = memoryCrews();
  await crews.backend.updateTechnician("tech-4", { profileId: "user-rosa" });
  const contacts = memoryContacts().backend;
  const calendar: CalendarBackend = offline ? { ...memoryCalendar().backend, list: noSignal } : memoryCalendar().backend;
  const crewsBackend: CrewsBackend = offline ? { ...crews.backend, list: noSignal } : crews.backend;
  return render(
    <MemoryRouter initialEntries={[`/onsite?date=${toDateKey(date)}`]}>
      <CurrentUserProvider user={{ id: "user-rosa", name: "Rosa", role: "technician" }}>
        <TicketsProvider backend={memoryTickets({ contacts }).backend}>
          <ContactsProvider backend={contacts}>
            <CrewsProvider backend={crewsBackend}>
              <CalendarProvider backend={calendar}>
                <PhotosProvider backend={memoryPhotos().backend}>
                  <PriceBookProvider backend={memoryPriceBook().backend}>
                    <UpsellsProvider backend={memoryUpsells().backend}>
                      <MyDay />
                    </UpsellsProvider>
                  </PriceBookProvider>
                </PhotosProvider>
              </CalendarProvider>
            </CrewsProvider>
          </ContactsProvider>
        </TicketsProvider>
      </CurrentUserProvider>
    </MemoryRouter>,
  );
}

/** Opens the day with signal so it's saved on the phone, then closes the app. */
async function saveDay(date: Date) {
  await openAsRosa(date);
  await screen.findByRole("article", { name: "Bathroom refresh at rental" });
  await screen.findByText("Saved on this phone for when there's no signal.");
  cleanup();
}

afterEach(() => vi.restoreAllMocks());

describe("Offline My Day (L2d)", () => {
  it("shows every saved stop with no signal: scope, customer, phone, address, site and office notes", async () => {
    await saveDay(wednesday);
    await openAsRosa(wednesday, { offline: true });

    expect((await screen.findByText(/No signal\./)).closest("p")).toHaveTextContent(/last updated \d{1,2}:\d{2} (AM|PM) today/);
    const stop = screen.getByRole("article", { name: "Bathroom refresh at rental" });
    expect(within(stop).getByText("New vanity, toilet, LVP flooring and paint in the hall bathroom.")).toBeInTheDocument();
    expect(within(stop).getByText("Elaine Porter")).toBeInTheDocument();
    expect(within(stop).getByText("27 Delaware Ave, Rehoboth Beach, DE 19971")).toBeInTheDocument();
    expect(within(stop).getByText("Pencilled in, waiting on vanity delivery.")).toBeInTheDocument();
    expect(within(stop).getByRole("link", { name: "Call Elaine" })).toHaveAttribute("href", "tel:+13025550119");
    expect(within(stop).getByRole("link", { name: "Navigate" })).toBeInTheDocument();
    // The crew chip comes from what was remembered, since crews can't load.
    expect(screen.getByText("Remodel crew")).toBeInTheDocument();
  });

  it("keeps the saved copy read-only: nothing that needs the server", async () => {
    await saveDay(wednesday);
    await openAsRosa(wednesday, { offline: true });
    const stop = await screen.findByRole("article", { name: "Bathroom refresh at rental" });
    expect(within(stop).getByText("Photos, added work and Mark job complete need signal.")).toBeInTheDocument();
    expect(within(stop).queryByRole("button", { name: "Mark job complete" })).not.toBeInTheDocument();
    expect(within(stop).queryByRole("region", { name: "Photos" })).not.toBeInTheDocument();
    expect(within(stop).queryByRole("link", { name: /Open ticket/ })).not.toBeInTheDocument();
    expect(within(stop).getByText("Ticket #1003")).toBeInTheDocument();
  });

  it("goes straight to the saved copy when the phone says it's offline", async () => {
    await saveDay(wednesday);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await openAsRosa(wednesday);
    expect(await screen.findByText(/No signal\./)).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Bathroom refresh at rental" })).toBeInTheDocument();
  });

  it("says plainly when the day wasn't saved", async () => {
    await openAsRosa(wednesday, { offline: true });
    expect(await screen.findByText(/No signal, and .* isn't saved on this phone/)).toBeInTheDocument();
    expect(screen.queryByText(/No jobs booked/)).not.toBeInTheDocument();
  });

  it("saves tomorrow too when today is opened", async () => {
    // Book the remodel crew's job for today and tomorrow, then open today with signal.
    const today = new Date();
    const at = (d: Date, h: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).toISOString();
    const tomorrow = addDays(new Date(today.getFullYear(), today.getMonth(), today.getDate()), 1);
    const cal = memoryCalendar();
    await cal.backend.update("ev4", { start: at(tomorrow, 8), end: at(tomorrow, 12) });
    const crews = memoryCrews();
    await crews.backend.updateTechnician("tech-4", { profileId: "user-rosa" });
    const contacts = memoryContacts().backend;
    const tree = (calendar: CalendarBackend, date: Date) => (
      <MemoryRouter initialEntries={[`/onsite?date=${toDateKey(date)}`]}>
        <CurrentUserProvider user={{ id: "user-rosa", name: "Rosa", role: "technician" }}>
          <TicketsProvider backend={memoryTickets({ contacts }).backend}>
            <ContactsProvider backend={contacts}>
              <CrewsProvider backend={crews.backend}>
                <CalendarProvider backend={calendar}>
                  <MyDay />
                </CalendarProvider>
              </CrewsProvider>
            </ContactsProvider>
          </TicketsProvider>
        </CurrentUserProvider>
      </MemoryRouter>
    );
    render(tree(cal.backend, today));
    await screen.findByRole("heading", { level: 2 });
    // Wait for the background save of tomorrow.
    await vi.waitFor(() => expect(Object.keys(localStorage).some((k) => k.endsWith(`.${toDateKey(tomorrow)}`))).toBe(true));
    cleanup();

    render(tree({ ...cal.backend, list: noSignal }, tomorrow));
    expect(await screen.findByText(/No signal\./)).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Bathroom refresh at rental" })).toBeInTheDocument();
  });
});

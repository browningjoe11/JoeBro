import type { CalendarEvent } from "../calendar/types";
import { clearOfflineDays, localDayStore, ownerKey, savedWhen, type Stop } from "./offline";

const event: CalendarEvent = {
  id: "ev1", kind: "job", status: "confirmed", title: "Deck rebuild", start: "2026-12-11T13:00:00.000Z", end: "2026-12-11T17:00:00.000Z",
  ticketId: "t1", ticketLabel: "#1001 Deck rebuild", ticketNumber: 1001, site: "1 Main St, Dover", crewId: "crew-a", assignedTo: null, color: null, notes: "Gate code 4411", isExample: false,
};
const stop: Stop = {
  event, title: "Deck rebuild", customer: "Pat Doe", phone: "(302) 555-0100", address: "1 Main St, Dover, DE 19901", accessNotes: "Dog in yard",
  scope: "Tear off and rebuild 12x16 deck.", ticketNumber: 1001, ticketId: "t1", stage: "scheduled", trade: "Decks",
};
const crewA = { crewId: "crew-a", profileId: null };

beforeEach(() => localStorage.clear());

describe("saved My Day copies", () => {
  it("saves a day and reads it back, with when it was saved", () => {
    const store = localDayStore("u1");
    const now = new Date("2026-12-11T12:00:00.000Z");
    store.save(crewA, "2026-12-11", [stop], now);
    const saved = store.load(crewA, "2026-12-11");
    expect(saved?.stops).toEqual([stop]);
    expect(saved?.savedAt).toBe(now.toISOString());
  });

  it("keeps each login's and each crew's days apart", () => {
    localDayStore("u1").save(crewA, "2026-12-11", [stop]);
    expect(localDayStore("u2").load(crewA, "2026-12-11")).toBeNull();
    expect(localDayStore("u1").load({ crewId: "crew-b", profileId: null }, "2026-12-11")).toBeNull();
    expect(localDayStore("u1").load(crewA, "2026-12-12")).toBeNull();
    expect(ownerKey({ crewId: null, profileId: "u1" })).not.toBe(ownerKey({ crewId: "u1", profileId: null }));
  });

  it("drops days before today when saving", () => {
    const store = localDayStore("u1");
    store.save(crewA, "2026-12-09", [stop]);
    store.save(crewA, "2026-12-10", [stop]);
    store.save(crewA, "2026-12-11", [stop], new Date(), "2026-12-11");
    expect(store.load(crewA, "2026-12-09")).toBeNull();
    expect(store.load(crewA, "2026-12-10")).toBeNull();
    expect(store.load(crewA, "2026-12-11")).not.toBeNull();
  });

  it("remembers the last crew for the login", () => {
    const store = localDayStore("u1");
    expect(store.lastOwner()).toBeNull();
    store.rememberOwner({ crewId: "crew-a", crew: { id: "crew-a", name: "Deck crew", color: "teal" } });
    expect(localDayStore("u1").lastOwner()?.crew?.name).toBe("Deck crew");
  });

  it("ignores damaged entries and never throws when storage is full", () => {
    localStorage.setItem("joebros.myday.v1.u1.day.crew-a~-.2026-12-11", "{not json");
    expect(localDayStore("u1").load(crewA, "2026-12-11")).toBeNull();
    const full = { ...localStorage, length: 0, key: () => null, getItem: () => null, setItem: () => { throw new Error("QuotaExceeded"); }, removeItem: () => undefined, clear: () => undefined } as unknown as Storage;
    expect(localDayStore("u1", full).save(crewA, "2026-12-11", [stop])).toBeNull();
  });

  it("clears everything on sign-out, leaving other settings alone", () => {
    localDayStore("u1").save(crewA, "2026-12-11", [stop]);
    localDayStore("u1").rememberOwner({ crewId: "crew-a", crew: null });
    localStorage.setItem("joebros.theme", "dark");
    clearOfflineDays();
    expect(Object.keys(localStorage)).toEqual(["joebros.theme"]);
  });

  it("says when the copy was saved in plain words", () => {
    const now = new Date(2026, 11, 11, 15, 0);
    expect(savedWhen(new Date(2026, 11, 11, 7, 42).toISOString(), now)).toBe("7:42 AM today");
    expect(savedWhen(new Date(2026, 11, 10, 18, 5).toISOString(), now)).toBe("6:05 PM yesterday");
    expect(savedWhen(new Date(2026, 11, 8, 15, 10).toISOString(), now)).toBe("3:10 PM Tue, Dec 8");
  });
});

import type { CalendarEvent } from "../calendar";
import { DEFAULT_COMPANY } from "../settings/types";
import { fillNotice, noticeState, noticeStops, noticeValues, windowWords } from "./plan";
import { DEFAULT_DAY_NOTICE_TEMPLATE, type SentNotice } from "./types";

const day = new Date(2026, 11, 1); // Tuesday, December 1, 2026
const at = (h: number, m = 0) => new Date(2026, 11, 1, h, m).toISOString();
let n = 0;
function ev(p: Partial<CalendarEvent>): CalendarEvent {
  n++;
  return {
    id: `e${n}`,
    kind: "job",
    status: "tentative",
    title: `Job ${n}`,
    start: at(8),
    end: at(12),
    ticketId: `t${n}`,
    ticketLabel: "",
    ticketNumber: 1000 + n,
    site: "",
    crewId: "crew-a",
    assignedTo: null,
    color: null,
    notes: "",
    isExample: false,
    ...p,
  };
}

describe("which customers get a notice", () => {
  it("lists each ticket booked on the day once, in order of arrival, using the planned window", () => {
    const stops = noticeStops(
      [
        ev({ id: "late", ticketId: "t-late", start: at(13, 15), end: at(15), arrivalStart: at(13), arrivalEnd: at(16) }),
        ev({ id: "early", ticketId: "t-early", start: at(8, 30), end: at(12), arrivalStart: at(8), arrivalEnd: at(10), status: "confirmed" }),
        ev({ id: "early-2", ticketId: "t-early", start: at(9), end: at(12), crewId: "crew-b", status: "confirmed" }),
        ev({ id: "supplies", kind: "other", ticketId: "t-x" }),
        ev({ id: "no-ticket", ticketId: null }),
        ev({ id: "tomorrow", ticketId: "t-tom", start: new Date(2026, 11, 2, 8).toISOString(), end: new Date(2026, 11, 2, 12).toISOString() }),
      ],
      day,
    );
    expect(stops.map((s) => s.ticketId)).toEqual(["t-early", "t-late"]);
    expect(stops[0]).toMatchObject({ eventIds: ["early", "early-2"], estimated: false, tentative: false });
    expect(stops[0].start.toISOString()).toBe(at(8));
    expect(stops[1]).toMatchObject({ estimated: false, tentative: true });
  });

  it("works out a window from the start time when the day wasn't optimized", () => {
    const stops = noticeStops(
      [ev({ ticketId: "a", start: at(8, 15), end: at(10) }), ev({ ticketId: "b", start: at(10, 45), end: at(12) }), ev({ ticketId: "c", start: at(13, 30), end: at(15) }), ev({ ticketId: "d", start: at(9, 30), crewId: "crew-b" })],
      day,
    );
    const win = Object.fromEntries(stops.map((s) => [s.ticketId, [s.start.getHours(), s.end.getHours(), s.estimated]]));
    // Crew A: stops 1-2 get 2 hours, stop 3 gets 3. Crew B's first stop gets 2.
    expect(win).toEqual({ a: [8, 10, true], b: [10, 12, true], c: [13, 16, true], d: [9, 11, true] });
  });
});

describe("notice wording", () => {
  it("reads as written for the customer, their day and window", () => {
    const [stop] = noticeStops([ev({ start: at(11, 20), arrivalStart: at(11), arrivalEnd: at(13) })], day);
    const values = noticeValues({
      stop,
      ticket: { customer: "Dana Whitfield", site: "118 Fox Hall Dr, Dover", title: "Deck rebuild" },
      day,
      crewName: "Crew A",
      sender: { name: "Joe Browning" },
      company: { ...DEFAULT_COMPANY, phone: "(302) 555-0100" },
    });
    const m = fillNotice(DEFAULT_DAY_NOTICE_TEMPLATE, values);
    expect(m.subject).toBe("Your Joebros Contracting Services crew arrives Tuesday, December 1, between 11 AM and 1 PM");
    expect(m.body).toMatch(/^Hi Dana,/);
    expect(m.body).toContain("your Deck rebuild at 118 Fox Hall Dr, Dover on Tuesday, December 1.");
    expect(m.body).toContain("We expect to arrive between 11 AM and 1 PM.");
    expect(m.body).toContain("call us at (302) 555-0100");
    expect(m.body).toMatch(/Thank you,\nJoe\nJoebros Contracting Services$/);
    expect(m.blank).toEqual([]);
  });

  it("flags blanks and unknown fields", () => {
    const [stop] = noticeStops([ev({})], day);
    const values = noticeValues({ stop, ticket: { customer: "Tom", site: "", title: "Fence" }, day, crewName: "", sender: { name: "Joe" }, company: DEFAULT_COMPANY });
    const m = fillNotice({ subject: "Hi {{customer_first_name}}", body: "{{property}} {{company_phone}} {{total}}" }, values);
    expect(m.blank.sort()).toEqual(["company_phone", "property"]);
    expect(m.unknown).toEqual(["total"]);
  });

  it("says windows in words", () => {
    expect(windowWords(new Date(2026, 11, 1, 8), new Date(2026, 11, 1, 10))).toBe("between 8 and 10 AM");
    expect(windowWords(new Date(2026, 11, 1, 11), new Date(2026, 11, 1, 14))).toBe("between 11 AM and 2 PM");
  });
});

describe("already told", () => {
  const sent = (p: Partial<SentNotice>): SentNotice => ({
    id: "s",
    eventId: "e",
    ticketId: "t1",
    noticeDate: "2026-12-01",
    arrivalStart: at(8),
    arrivalEnd: at(10),
    to: "a@b.co",
    subject: "s",
    method: "sent",
    sentBy: null,
    sentAt: "2026-11-30T20:00:00Z",
    ...p,
  });
  it("knows the latest notice and whether the window has changed since", () => {
    const stop = { ticketId: "t1", start: new Date(at(8)), end: new Date(at(10)) };
    expect(noticeState(stop, [])).toEqual({ last: null, changed: false });
    expect(noticeState(stop, [sent({})]).changed).toBe(false);
    const moved = noticeState(stop, [sent({ id: "old" }), sent({ id: "new", arrivalStart: at(9), arrivalEnd: at(11), sentAt: "2026-11-30T21:00:00Z" })]);
    expect(moved.last?.id).toBe("new");
    expect(moved.changed).toBe(true);
  });
});

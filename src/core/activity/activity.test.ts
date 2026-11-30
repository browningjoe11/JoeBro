import type { TicketEvent } from "../tickets/types";
import {
  activityTime,
  activityType,
  actorsIn,
  checkContactLog,
  contactVerb,
  countByType,
  dayRange,
  daysBefore,
  filterActivity,
  isFiltered,
  localDay,
  NO_FILTER,
  SYSTEM_ACTOR,
} from ".";

const ev = (id: string, kind: TicketEvent["kind"], createdAt: string, actorId: string | null = "u1", data: Record<string, unknown> = {}): TicketEvent => ({
  id,
  kind,
  fromStage: null,
  toStage: null,
  data,
  actorId,
  createdAt,
});

// Noon UTC keeps these on the same local day in any US time zone.
const EVENTS = [
  ev("a", "note", "2026-11-28T17:00:00.000Z", "u1", { text: "hi" }),
  ev("b", "stage_changed", "2026-11-29T17:00:00.000Z", "u2"),
  ev("c", "contact", "2026-11-30T17:00:00.000Z", "u2", { method: "call", direction: "outgoing", summary: "x", at: "2026-11-27T17:00:00.000Z" }),
  ev("d", "signed", "2026-11-30T18:00:00.000Z", null),
  ev("e", "invoice", "2026-11-30T19:00:00.000Z", "u1", { action: "emailed" }),
  ev("f", "invoice", "2026-11-30T19:30:00.000Z", "u1", { action: "payment" }),
];

describe("activity types", () => {
  it("puts each kind of entry in a group people recognize", () => {
    expect(EVENTS.map(activityType)).toEqual(["notes", "stage", "contact", "estimate", "email", "billing"]);
    expect(activityType(ev("x", "booking", "", null))).toBe("schedule");
    expect(activityType(ev("x", "photo", "", null))).toBe("onsite");
    expect(activityType(ev("x", "contact_changed", "", null))).toBe("customer");
  });

  it("counts entries per group", () => {
    expect(countByType(EVENTS)).toEqual({ notes: 1, stage: 1, contact: 1, estimate: 1, email: 1, billing: 1 });
  });
});

describe("filtering", () => {
  it("returns everything, newest first by when it happened, with no filter", () => {
    expect(isFiltered(NO_FILTER)).toBe(false);
    // The logged call happened on the 27th, so it sorts last.
    expect(filterActivity(EVENTS, NO_FILTER).map((e) => e.id)).toEqual(["f", "e", "d", "b", "a", "c"]);
  });

  it("filters by person, or by entries nobody signed in made", () => {
    expect(filterActivity(EVENTS, { ...NO_FILTER, actor: "u2" }).map((e) => e.id)).toEqual(["b", "c"]);
    expect(filterActivity(EVENTS, { ...NO_FILTER, actor: SYSTEM_ACTOR }).map((e) => e.id)).toEqual(["d"]);
  });

  it("filters by type", () => {
    expect(filterActivity(EVENTS, { ...NO_FILTER, type: "email" }).map((e) => e.id)).toEqual(["e"]);
  });

  it("filters by an inclusive date range, using a logged contact's own time", () => {
    expect(filterActivity(EVENTS, { ...NO_FILTER, from: "2026-11-29", to: "2026-11-29" }).map((e) => e.id)).toEqual(["b"]);
    expect(filterActivity(EVENTS, { ...NO_FILTER, to: "2026-11-27" }).map((e) => e.id)).toEqual(["c"]);
    expect(filterActivity(EVENTS, { actor: "u1", type: "", from: "2026-11-30", to: "" }).map((e) => e.id)).toEqual(["f", "e"]);
  });

  it("lists the people in the entries", () => {
    expect(actorsIn(EVENTS)).toEqual({ ids: ["u1", "u2"], hasSystem: true });
  });
});

describe("logged contacts", () => {
  const now = new Date("2026-11-30T20:00:00Z");
  it("needs a method, a direction and a summary", () => {
    expect(checkContactLog({ method: "call", direction: "incoming", summary: "Asked about dates" }, now)).toEqual({});
    expect(checkContactLog({ summary: "  " }, now)).toEqual({
      method: "Pick how you were in touch.",
      direction: "Say who reached out.",
      summary: "Write a line about what was said.",
    });
    expect(checkContactLog({ method: "call", direction: "incoming", summary: "x".repeat(2001) }, now).summary).toMatch(/under 2000/);
  });

  it("refuses a time in the future or one that can't be read", () => {
    expect(checkContactLog({ method: "text", direction: "outgoing", summary: "x", at: "2026-12-01T20:00:00Z" }, now).at).toMatch(/future/);
    expect(checkContactLog({ method: "text", direction: "outgoing", summary: "x", at: "soon" }, now).at).toMatch(/doesn't look right/);
    expect(checkContactLog({ method: "text", direction: "outgoing", summary: "x", at: "2026-11-30T09:00:00Z" }, now)).toEqual({});
  });

  it("describes the contact in plain words and uses its own time", () => {
    expect(contactVerb({ method: "call", direction: "outgoing" })).toBe("called the customer");
    expect(contactVerb({ method: "text", direction: "incoming" })).toBe("got a text from the customer");
    expect(activityTime(EVENTS[2])).toBe("2026-11-27T17:00:00.000Z");
    expect(activityTime(EVENTS[0])).toBe(EVENTS[0].createdAt);
  });
});

describe("dates", () => {
  it("works in local days", () => {
    const { start, end } = dayRange("2026-11-24", "2026-11-30");
    expect(new Date(end).getTime() - new Date(start).getTime()).toBe(7 * 24 * 3600_000);
    expect(localDay(start)).toBe("2026-11-24");
    expect(daysBefore("2026-12-02", 6)).toBe("2026-11-26");
    expect(localDay("nope")).toBe("");
  });
});

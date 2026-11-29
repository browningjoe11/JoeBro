import type { CalendarEvent } from "../calendar/types";
import { fillTemplate, pickTemplate, visitDateText, visitMergeValues } from "../email/compose";
import { DEFAULT_TEMPLATE, DEFAULT_VISIT_TEMPLATE } from "../email/memoryEmail";
import { VISIT_MERGE_FIELDS } from "../email/types";
import { icsText, toBase64, visitIcs } from "./ics";
import { checkVisit, defaultVisitDraft, lengthLabel, movesToSiteVisit, ticketVisits, upcoming, visitEvent, visitTimes } from "./visits";

const ev = (id: string, start: string, end: string, kind: CalendarEvent["kind"] = "site_visit", ticketId: string | null = "t4") =>
  ({ id, kind, start, end, ticketId }) as CalendarEvent;

describe("booking a site visit", () => {
  it("turns the day, time and length into start and end", () => {
    const t = visitTimes({ date: "2026-12-02", time: "09:30", minutes: 90 })!;
    expect(t.start).toEqual(new Date(2026, 11, 2, 9, 30));
    expect(t.end).toEqual(new Date(2026, 11, 2, 11, 0));
    expect(visitTimes({ date: "", time: "09:00", minutes: 60 })).toBeNull();
    expect(visitTimes({ date: "2026-12-02", time: "", minutes: 60 })).toBeNull();
  });

  it("refuses a missing or past time", () => {
    const now = new Date(2026, 11, 2, 12, 0);
    expect(checkVisit({ ...defaultVisitDraft(now), date: "" }, now)).toMatch(/Pick a date/);
    expect(checkVisit({ date: "2026-12-02", time: "09:00", minutes: 60, assignedTo: "", notes: "" }, now)).toMatch(/already passed/);
    expect(checkVisit({ date: "2026-12-03", time: "09:00", minutes: 60, assignedTo: "", notes: "" }, now)).toBeNull();
  });

  it("starts the form on the next weekday at 9", () => {
    expect(defaultVisitDraft(new Date(2026, 11, 4, 15)).date).toBe("2026-12-07"); // Friday → Monday
    expect(defaultVisitDraft(new Date(2026, 11, 1, 15)).date).toBe("2026-12-02");
    expect(defaultVisitDraft(new Date(2026, 11, 1), "u1")).toMatchObject({ time: "09:00", minutes: 60, assignedTo: "u1" });
  });

  it("books a confirmed site_visit linked to the ticket", () => {
    const e = visitEvent({ date: "2026-12-02", time: "09:00", minutes: 60, assignedTo: "u1", notes: " Gate code 1234 " }, { id: "t4", customer: "Tom Kowalski" });
    expect(e).toMatchObject({ kind: "site_visit", status: "confirmed", title: "Site visit: Tom Kowalski", ticketId: "t4", assignedTo: "u1", notes: "Gate code 1234", crewId: null });
    expect(new Date(e.end).getTime() - new Date(e.start).getTime()).toBe(60 * 60_000);
  });

  it("moves only a lead on to Site visit", () => {
    expect(movesToSiteVisit("lead")).toBe(true);
    expect(movesToSiteVisit("site_visit")).toBe(false);
    expect(movesToSiteVisit("estimating")).toBe(false);
  });

  it("lists the ticket's visits soonest first, and the ones still ahead", () => {
    const list = ticketVisits(
      [ev("b", "2026-12-05T14:00:00Z", "2026-12-05T15:00:00Z"), ev("j", "2026-12-01T14:00:00Z", "2026-12-01T15:00:00Z", "job"), ev("a", "2026-12-01T14:00:00Z", "2026-12-01T15:00:00Z"), ev("o", "2026-12-01T10:00:00Z", "2026-12-01T11:00:00Z", "site_visit", "t9")],
      "t4",
    );
    expect(list.map((e) => e.id)).toEqual(["a", "b"]);
    expect(upcoming(list, new Date("2026-12-03T00:00:00Z")).map((e) => e.id)).toEqual(["b"]);
  });

  it("labels lengths in plain words", () => {
    expect(lengthLabel(30)).toBe("30 minutes");
    expect(lengthLabel(60)).toBe("1 hour");
    expect(lengthLabel(120)).toBe("2 hours");
    expect(lengthLabel(90)).toBe("1 h 30 min");
  });
});

describe("site visit confirmation wording", () => {
  const values = visitMergeValues({
    ticket: { customer: "Tom Kowalski", site: "77 Elm St, Milford", title: "Fence repair" },
    visit: { start: new Date(2026, 11, 2, 9, 0).toISOString(), end: new Date(2026, 11, 2, 10, 0).toISOString(), visitorName: "" },
    sender: { name: "Joe Browning" },
    company: { name: "Joebros Contracting Services", phone: "(302) 555-0100" },
    now: new Date(2026, 10, 29),
  });

  it("fills the default template with the customer, the address, the day and the time", () => {
    const body = fillTemplate(DEFAULT_VISIT_TEMPLATE.body, values, VISIT_MERGE_FIELDS);
    expect(body.blank).toEqual([]);
    expect(body.unknown).toEqual([]);
    expect(body.text).toMatch(/^Hi Tom,/);
    expect(body.text).toContain("visit to 77 Elm St, Milford on Wednesday, December 2, 9:00 AM to 10:00 AM.");
    expect(body.text).toContain("Joe Browning will come by");
    expect(body.text).toContain("(302) 555-0100");
    expect(fillTemplate(DEFAULT_VISIT_TEMPLATE.subject, values, VISIT_MERGE_FIELDS).text).toBe("Your site visit with Joebros Contracting Services on Wednesday, December 2");
  });

  it("flags estimate-only fields as unknown in a visit template", () => {
    expect(fillTemplate("Total {{total}}", values, VISIT_MERGE_FIELDS).unknown).toEqual(["total"]);
  });

  it("adds the year only when it isn't this year", () => {
    expect(visitDateText(new Date(2027, 0, 5), new Date(2026, 11, 1))).toBe("Tuesday, January 5, 2027");
  });

  it("picks templates by kind", () => {
    expect(pickTemplate([DEFAULT_TEMPLATE, DEFAULT_VISIT_TEMPLATE], "Fencing", "site_visit")?.id).toBe(DEFAULT_VISIT_TEMPLATE.id);
    expect(pickTemplate([DEFAULT_VISIT_TEMPLATE, DEFAULT_TEMPLATE], "Fencing")?.id).toBe(DEFAULT_TEMPLATE.id);
  });
});

describe("calendar invite", () => {
  const ics = visitIcs({
    uid: "ev-1",
    start: new Date("2026-12-02T14:00:00Z"),
    end: new Date("2026-12-02T15:00:00Z"),
    summary: "Site visit: Joebros, Contracting",
    location: "77 Elm St, Milford",
    description: "Fence repair\nCall (302) 555-0100",
    stamp: new Date("2026-11-29T07:00:00Z"),
  });

  it("is a valid single-event calendar in UTC", () => {
    const lines = ics.split("\r\n");
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("DTSTART:20261202T140000Z");
    expect(lines).toContain("DTEND:20261202T150000Z");
    expect(lines).toContain("UID:ev-1@joebros-site-visit");
    expect(lines).toContain("SUMMARY:Site visit: Joebros\\, Contracting");
    expect(lines).toContain("DESCRIPTION:Fence repair\\nCall (302) 555-0100");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("folds long lines and escapes text", () => {
    const long = visitIcs({ uid: "x", start: new Date(0), end: new Date(3600_000), summary: "a".repeat(200), location: "", description: "" });
    for (const line of long.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(icsText("a;b,c\\d")).toBe("a\;b\\,c\\\\d");
  });

  it("encodes to base64 safely", () => {
    expect(atob(toBase64("Site visit"))).toBe("Site visit");
    expect(toBase64("é")).toBe("w6k=");
  });
});

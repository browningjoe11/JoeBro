import type { CompletionReport } from "../completion/types";
import type { TicketPhoto } from "../photos/types";
import { DEFAULT_COMPANY } from "../settings";
import { buildJobReport, jobReportFileName, reportPhotos } from "./document";
import { jobReportPdf, loadReportImages } from "./pdf";

const REPORT: CompletionReport = {
  id: "r1",
  ticketId: "t1",
  number: 1,
  source: "Bathroom refresh, version 2",
  scope: [
    { key: "labor:a", text: "Demo old tile", detail: "6 hr", source: "estimate", done: true },
    { key: "materials:m", text: "Porcelain tile", detail: "42.5 sq ft", source: "estimate", done: true },
    { key: "upsell:u1", text: "Fix subfloor", detail: "2 hr", source: "upsell", done: false },
  ],
  scopeNotes: "Retile the floor.\nSwap the vanity.",
  notes: "Customer's dog bit the helper. Office only!",
  photos: [
    { id: "b1", tag: "before" },
    { id: "a1", tag: "after" },
    { id: "a2", tag: "after" },
    { id: "gone", tag: "before" },
  ],
  completedBy: "u-tech",
  completedAt: "2026-12-03T20:00:00Z",
};

// A 1x1 PNG.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const photo = (id: string, tag: "before" | "after", caption: string, at: string): TicketPhoto => ({
  id,
  ticketId: "t1",
  tag,
  caption,
  url: PNG,
  thumbUrl: PNG,
  width: 1,
  height: 1,
  bytes: 1,
  takenAt: null,
  uploadedBy: null,
  createdAt: at,
});
const PHOTOS = [
  photo("a2", "after", "Vanity in", "2026-12-03T19:00:00Z"),
  photo("b1", "before", "Old floor", "2026-12-01T10:00:00Z"),
  photo("a1", "after", "New floor", "2026-12-03T18:00:00Z"),
  photo("later", "after", "Taken after the report", "2026-12-05T10:00:00Z"),
];
const TICKET = { number: 1003, title: "Bathroom refresh", customer: "Pat Example", site: "118 Fox Hall Dr, Dover", phone: "302-555-0100", email: "pat@example.com" };
const company = { ...DEFAULT_COMPANY, name: "Joebros Contracting Services" };

const daily = (id: string, caption: string, at: string): TicketPhoto => ({ ...photo(id, "after", caption, at), tag: "progress" });
const DAILY = [daily("d1", "Framing done", "2026-12-01T21:00:00Z"), daily("d2", "Decking half down", "2026-12-02T21:00:00Z"), daily("d3", "Stairs framed", "2026-12-02T22:00:00Z")];
const WITH_DAILY: CompletionReport = { ...REPORT, photos: [...REPORT.photos, ...DAILY.map((p) => ({ id: p.id, tag: p.tag }))] };

describe("daily update photos on the job report", () => {
  it("prints them by day, numbered from the first day, and keeps them out of the before and after pairs", async () => {
    const doc = buildJobReport({ report: WITH_DAILY, photos: [...PHOTOS, ...DAILY], ticket: TICKET, company, technician: "", options: { leaveOut: ["d3"] } });
    expect(doc.pairs.flat().some((p) => p?.tag === "progress")).toBe(false);
    expect(doc.days.map((d) => [d.title, d.photos.map((p) => p.id)])).toEqual([
      ["Day 1 · Tuesday, December 1, 2026", ["d1"]],
      ["Day 2 · Wednesday, December 2, 2026", ["d2"]],
    ]);
    const images = await loadReportImages(doc, async (url) => ({ data: url, width: 400, height: 300 }));
    expect(images.has("d2")).toBe(true);
    const text = new TextDecoder("latin1").decode(await (await jobReportPdf(doc, { images })).arrayBuffer());
    for (const s of ["Daily progress", "Day 1 · Tuesday, December 1, 2026", "Framing done", "Decking half down"]) expect(text).toContain(`(${s}) Tj`);
  });
});

describe("customer job report", () => {
  it("lists the work done, what's left and the scope, with no prices or office notes", () => {
    const doc = buildJobReport({ report: REPORT, photos: PHOTOS, ticket: TICKET, company, technician: "Sam Tech" });
    expect(doc.done.map((i) => [i.text, i.detail, i.addedOnsite])).toEqual([
      ["Demo old tile", "6 hr", false],
      ["Porcelain tile", "42.5 sq ft", false],
    ]);
    expect(doc.notDone).toEqual([{ text: "Fix subfloor", detail: "2 hr", addedOnsite: true }]);
    expect(doc.scope).toEqual(["Retile the floor.", "Swap the vanity."]);
    expect(doc.facts.map((f) => f.label)).toEqual(["Customer", "Job site", "Job", "Completed", "Technician"]);
    expect(doc.facts.find((f) => f.label === "Completed")?.value).toBe("December 3, 2026");
    expect(JSON.stringify(doc)).not.toMatch(/dog bit|Office only/);
  });

  it("pairs the report's photos before and after in the order taken, and leaves out the ones the office unticks", () => {
    expect(reportPhotos(REPORT, PHOTOS).map((p) => p.id)).toEqual(["b1", "a1", "a2"]);
    const doc = buildJobReport({ report: REPORT, photos: PHOTOS, ticket: TICKET, company, technician: "" });
    expect(doc.pairs.map(([b, a]) => [b?.id ?? null, a?.id ?? null])).toEqual([
      ["b1", "a1"],
      [null, "a2"],
    ]);
    expect(doc.facts.some((f) => f.label === "Technician")).toBe(false);
    const fewer = buildJobReport({ report: REPORT, photos: PHOTOS, ticket: TICKET, company, technician: "", options: { leaveOut: ["a1"], showNotDone: false, note: "Keep off the floor for 24 hours.\n\nWarranty: 1 year." } });
    expect(fewer.pairs.map(([b, a]) => [b?.id ?? null, a?.id ?? null])).toEqual([["b1", "a2"]]);
    expect(fewer.notDone).toEqual([]);
    expect(fewer.note).toEqual(["Keep off the floor for 24 hours.", "Warranty: 1 year."]);
  });

  it("names the file after the job and ticket", () => {
    const doc = buildJobReport({ report: { ...REPORT, number: 2 }, photos: [], ticket: { ...TICKET, title: "Bath: floor/vanity" }, company, technician: "" });
    expect(jobReportFileName(doc)).toBe("Bath floor vanity - Job report 1003-2.pdf");
  });

  it("makes a real PDF with the letterhead, the work list, the note and the photos", async () => {
    const doc = buildJobReport({ report: REPORT, photos: PHOTOS, ticket: TICKET, company, technician: "Sam Tech", options: { note: "Keep off the floor for 24 hours." } });
    const images = await loadReportImages(doc, async (url) => ({ data: url, width: 400, height: 300 }));
    expect([...images.keys()]).toEqual(["b1", "a1", "a2"]);
    const blob = await jobReportPdf(doc, { images });
    const text = new TextDecoder("latin1").decode(await blob.arrayBuffer());
    expect(text.startsWith("%PDF-")).toBe(true);
    for (const s of ["JOB REPORT", "Ticket 1003", "Joebros Contracting Services", "Bathroom refresh", "Sam Tech", "Work completed", "Demo old tile", "Still to do", "Fix subfloor (added onsite)", "Keep off the floor for 24 hours.", "BEFORE", "AFTER", "Old floor", "Vanity in", "No before photo"]) {
      expect(text).toContain(`(${s.replace(/[()]/g, "\\$&")}) Tj`);
    }
    expect(text).toContain("/Subtype /Image");
    expect(text).not.toContain("dog bit");
  });

  it("still makes the PDF when photos can't be loaded", async () => {
    const doc = buildJobReport({ report: REPORT, photos: PHOTOS, ticket: TICKET, company, technician: "" });
    const blob = await jobReportPdf(doc, { images: new Map() });
    const text = new TextDecoder("latin1").decode(await blob.arrayBuffer());
    expect(text).toContain("(Photo couldn't be loaded) Tj");
  });
});

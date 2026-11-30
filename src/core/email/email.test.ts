import { buildEstimateDocument, calculateEstimate, EMPTY_LINES, type EstimateInput } from "../estimate";
import { DEFAULT_COMPANY } from "../settings/types";
import { DEFAULT_INVOICE_TEMPLATE, DEFAULT_REMINDER_TEMPLATE, DEFAULT_TEMPLATE, memoryEmail } from "./memoryEmail";
import { daysPastDue, dueStatus, fillTemplate, firstNameOf, invoiceMergeValues, reminderMergeValues, mergeValues, pickTemplate, renderEmailHtml, renderEmailText, SAMPLE_VALUES } from "./compose";
import { DEFAULT_INVOICE_BODY, DEFAULT_REMINDER_BODY, EmailNotReadyError, INVOICE_MERGE_FIELDS, REMINDER_MERGE_FIELDS, mergeFieldsFor, type EmailTemplate } from "./types";

const company = { ...DEFAULT_COMPANY, phone: "(302) 555-0100" };
const deckLines: EstimateInput = { ...EMPTY_LINES, labor: [{ id: "l1", name: "Carpenter", unit: "hr", quantity: 32, rate: 85 }] };
const roofLines: EstimateInput = { ...EMPTY_LINES, adders: [{ id: "a1", name: "Tear-off and reroof", unit: "job", quantity: 1, price: 14250 }] };

function emailFor(customer: string, site: string, title: string, notes: string, lines: EstimateInput) {
  const doc = buildEstimateDocument({
    title,
    lines,
    notes,
    version: 1,
    date: "2026-11-28T15:00:00Z",
    ticket: { number: 1001, customer, site },
    company,
    detail: "summary",
  });
  const values = mergeValues({ doc, ticket: { customer, site, scope: "" }, sender: { name: "Joe Browning" }, company, signingLink: "https://joebro-8dc.pages.dev/sign/abc123" });
  return { subject: fillTemplate(DEFAULT_TEMPLATE.subject, values).text, body: fillTemplate(DEFAULT_TEMPLATE.body, values) };
}

describe("estimate email wording", () => {
  it("reads as written for each customer and their job", () => {
    const deck = emailFor("Dana Whitfield", "42 NW Front St, Milford", "Deck rebuild", "Tear out the old deck and build a new composite deck.", deckLines);
    const roof = emailFor("Marcus Reyes", "9 Pilottown Rd, Lewes", "Roof replacement", "Strip the old shingles and install architectural shingles.", roofLines);

    expect(deck.subject).toBe("Your Deck rebuild estimate from Joebros Contracting Services");
    expect(deck.body.text).toMatch(/^Hi Dana,/);
    expect(deck.body.text).toContain("42 NW Front St, Milford");
    expect(deck.body.text).toContain("Tear out the old deck and build a new composite deck.");
    expect(deck.body.text).toContain(`$${(32 * 85).toLocaleString("en-US")}.00`);
    expect(deck.body.text).toContain("December 28, 2026");
    expect(deck.body.text).toMatch(/Thank you,\nJoe$/);
    expect(deck.body.blank).toEqual([]);
    expect(deck.body.text).toContain("review and sign the estimate online here: https://joebro-8dc.pages.dev/sign/abc123");

    expect(roof.body.text).toMatch(/^Hi Marcus,/);
    expect(roof.body.text).toContain("9 Pilottown Rd, Lewes");
    expect(roof.body.text).toContain("Strip the old shingles");
    expect(roof.body.text).toContain("$14,250.00");
    expect(roof.body.text).not.toContain("Dana");
    expect(roof.body.text).not.toContain("deck");
  });

  it("uses the ticket's scope, then the estimate name, when the estimate has no customer notes", () => {
    const doc = buildEstimateDocument({ title: "Fence repair", lines: EMPTY_LINES, notes: "", version: 1, date: "2026-11-28T15:00:00Z", ticket: null, company, detail: "summary" }, calculateEstimate(EMPTY_LINES));
    const base = { doc, sender: { name: "Joe" }, company };
    expect(mergeValues({ ...base, ticket: { customer: "Tom", site: "", scope: "Replace 3 posts" } }).scope).toBe("Replace 3 posts");
    expect(mergeValues({ ...base, ticket: { customer: "Tom", site: "", scope: " " } }).scope).toBe("Fence repair");
  });

  it("lists blank and unknown fields instead of hiding them", () => {
    const r = fillTemplate("Call {{company_phone}} or {{nickname}}", { ...SAMPLE_VALUES, company_phone: "" });
    expect(r.text).toBe("Call  or {{nickname}}");
    expect(r.blank).toEqual(["company_phone"]);
    expect(r.unknown).toEqual(["nickname"]);
  });

  it("finds first names, couples included", () => {
    expect(firstNameOf("Dana Whitfield")).toBe("Dana");
    expect(firstNameOf("Dana & Lee Whitfield")).toBe("Dana & Lee");
    expect(firstNameOf("Cher")).toBe("Cher");
    expect(firstNameOf("  ")).toBe("");
  });

  it("picks the trade's template, else the main one", () => {
    const roofing: EmailTemplate = { ...DEFAULT_TEMPLATE, id: "r", name: "Roofing", trade: "Roofing", isDefault: false };
    const off: EmailTemplate = { ...roofing, id: "d", trade: "Decks", active: false };
    expect(pickTemplate([DEFAULT_TEMPLATE, roofing, off], "roofing")?.id).toBe("r");
    expect(pickTemplate([DEFAULT_TEMPLATE, roofing, off], "Decks")?.id).toBe(DEFAULT_TEMPLATE.id);
    expect(pickTemplate([DEFAULT_TEMPLATE, roofing], "")?.id).toBe(DEFAULT_TEMPLATE.id);
  });

  it("makes safe HTML and a plain text version with the signature", () => {
    const html = renderEmailHtml("Hi <Dana>,\n\nLine one\nline two", "<table>sig</table>");
    expect(html).toContain("Hi &lt;Dana&gt;,");
    expect(html).toContain("Line one<br>line two");
    expect(html).toContain("<table>sig</table>");
    expect(html).not.toMatch(/var\(--/);
    expect(renderEmailText("Hi Dana,\n\n\nThanks", "Joe")).toBe("Hi Dana,\n\nThanks\n\n-- \nJoe\n");
  });
});

describe("memoryEmail", () => {
  it("doesn't send until the service is ready, but logs a manual send", async () => {
    const { backend, sent } = memoryEmail();
    expect((await backend.status()).ready).toBe(false);
    const req = { ticketId: "t1", estimateId: "e1", version: 1, total: 10, to: "a@b.co", subject: "s", body: "b" };
    await expect(backend.sendEstimate({ ...req, copyMe: false, html: "", text: "", replyTo: null, fromName: "", senderEmail: null, pdf: null }, null)).rejects.toBeInstanceOf(EmailNotReadyError);
    await backend.logManual(req, null);
    expect(sent.map((s) => s.method)).toEqual(["manual"]);
  });

  it("keeps one main template and one per trade", async () => {
    const { backend } = memoryEmail();
    const roof = await backend.saveTemplate({ kind: "estimate", name: "Roofing", trade: "Roofing", subject: "s", body: "b", isDefault: false, active: true });
    await expect(backend.saveTemplate({ kind: "estimate", name: "Roof 2", trade: "roofing", subject: "s", body: "b", isDefault: false, active: true })).rejects.toThrow(/already a template/);
    await backend.saveTemplate({ ...roof, trade: null, isDefault: true });
    expect((await backend.templates()).filter((t) => t.isDefault && t.kind === "estimate").map((t) => t.id)).toEqual([roof.id]);
  });
});

describe("invoice emails (I2)", () => {
  const base = {
    invoice: { number: 1004, title: "Bathroom refresh", notes: "", total: 1500, balance: 1000, dueOn: "2027-01-05" },
    ticket: { customer: "Pat & Sam Lee", site: "9 Elm St, Milford", scope: "Retile the shower." },
    sender: { name: "Joe Browning" },
    company: { name: "Joebros Contracting Services", phone: "" },
  };

  it("fills the amount due, due date and work done for this customer", () => {
    const v = invoiceMergeValues(base);
    expect(v).toMatchObject({ customer_first_name: "Pat & Sam", invoice_number: "1004", invoice_total: "$1,500.00", amount_due: "$1,000.00", due_date: "January 5, 2027", work_done: "Retile the shower." });
    const filled = fillTemplate(DEFAULT_INVOICE_BODY, v, INVOICE_MERGE_FIELDS);
    expect(filled.text).toContain("The amount due is $1,000.00, due by January 5, 2027.");
    expect(filled.blank).toEqual(["company_phone"]);
    expect(filled.unknown).toEqual([]);
  });

  it("uses the invoice's own notes for the work done, one line each", () => {
    expect(invoiceMergeValues({ ...base, invoice: { ...base.invoice, notes: " Retiled the shower.\n\nNew vanity. " } }).work_done).toBe("Retiled the shower.\nNew vanity.");
    expect(pickTemplate([DEFAULT_TEMPLATE, DEFAULT_INVOICE_TEMPLATE], null, "invoice")?.id).toBe("tpl-invoice");
    expect(mergeFieldsFor("invoice")).toBe(INVOICE_MERGE_FIELDS);
  });
});

describe("payment reminders (I3)", () => {
  const source = {
    invoice: { number: 1004, title: "Bathroom refresh", notes: "", total: 1500, balance: 1000, dueOn: "2026-12-13" },
    ticket: { customer: "Pat Lee", site: "9 Elm St, Milford", scope: "Retile the shower." },
    sender: { name: "Joe Browning" },
    company: { name: "Joebros Contracting Services", phone: "(302) 555-0100" },
  };

  it("says how late it is, kindly", () => {
    expect(daysPastDue("2026-12-13", "2026-12-25")).toBe(12);
    expect(daysPastDue("2027-03-01", "2027-02-27")).toBe(-2);
    expect(dueStatus("2026-12-13", "2026-12-25")).toBe("was due on December 13, 2026, 12 days ago");
    expect(dueStatus("2026-12-13", "2026-12-14")).toBe("was due on December 13, 2026, 1 day ago");
    expect(dueStatus("2026-12-13", "2026-12-13")).toBe("is due today");
    expect(dueStatus("2026-12-13", "2026-12-01")).toBe("is due on December 13, 2026");
  });

  it("fills the reminder template with the balance and days past due", () => {
    const v = reminderMergeValues({ ...source, today: "2026-12-25" });
    expect(v).toMatchObject({ amount_due: "$1,000.00", days_past_due: "12", due_status: "was due on December 13, 2026, 12 days ago" });
    expect(reminderMergeValues({ ...source, today: "2026-12-01" }).days_past_due).toBe("0");
    const filled = fillTemplate(DEFAULT_REMINDER_BODY, v, REMINDER_MERGE_FIELDS);
    expect(filled.text).toContain("friendly reminder that invoice 1004 was due on December 13, 2026, 12 days ago, and there is a balance of $1,000.00 left on it.");
    expect(filled.blank).toEqual([]);
    expect(filled.unknown).toEqual([]);
    expect(mergeFieldsFor("invoice_reminder")).toBe(REMINDER_MERGE_FIELDS);
    expect(pickTemplate([DEFAULT_INVOICE_TEMPLATE, DEFAULT_REMINDER_TEMPLATE], null, "invoice_reminder")?.id).toBe("tpl-invoice-reminder");
  });

  it("logs reminders with days past due and refuses one with nothing owed", async () => {
    const { backend, invoiceMails } = memoryEmail();
    const req = { kind: "reminder" as const, invoiceId: "i1", ticketId: "t1", invoiceNumber: 1004, amountDue: 1000, dueOn: "2000-01-01", to: "pat@example.com", subject: "Reminder", body: "Hi" };
    const row = await backend.logInvoiceManual(req, null);
    expect(row).toMatchObject({ kind: "reminder", method: "manual" });
    expect(row.daysPastDue).toBeGreaterThan(9000);
    await expect(backend.logInvoiceManual({ ...req, amountDue: 0 }, null)).rejects.toThrow(/paid in full/);
    expect((await backend.logInvoiceManual({ ...req, kind: "invoice", amountDue: 0 }, null)).daysPastDue).toBeNull();
    expect(invoiceMails).toHaveLength(2);
  });
});

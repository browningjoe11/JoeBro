import { calculateEstimate, toCents, type EstimateInput } from "../estimate/math";
import { DEFAULT_COMPANY } from "../settings/types";
import { memoryUpsells } from "../upsells";
import type { TicketUpsell } from "../upsells/types";
import {
  addDaysIso,
  balanceOf,
  buildInvoiceDocument,
  buildInvoiceLines,
  checkPayment,
  createInvoiceFor,
  daysBetween,
  invoiceMath,
  invoiceState,
  jobPaidState,
  memoryInvoices,
  overdueInvoices,
  type Invoice,
} from ".";
import { documentSumCents } from "../estimate/document";
import { invoiceVariant } from "./pdf";

const ESTIMATE: EstimateInput = {
  labor: [{ id: "l1", name: "Carpenter", unit: "hr", quantity: 10, rate: 75 }],
  materials: [{ id: "m1", name: "Deck board", unit: "ea", quantity: 7, unitCost: 33.33, markupPct: 20 }],
  adders: [{ id: "a1", name: "Permit", unit: "job", quantity: 1, price: 150 }],
  multipliers: [{ id: "x1", name: "Repeat customer discount", factor: 0.95, appliesTo: "total" }],
  tax: { ratePct: 6, taxable: { labor: false, materials: true, adders: false } },
  rounding: { increment: 5, direction: "nearest" },
};

const upsell = (over: Partial<TicketUpsell>): TicketUpsell => ({
  id: "u1",
  ticketId: "t1",
  priceItemId: null,
  section: "materials",
  line: { id: "x", name: "Extra joist", unit: "ea", quantity: 3, unitCost: 21.17, markupPct: 25 },
  name: "Extra joist",
  unit: "ea",
  quantity: 3,
  amount: 79.39,
  note: "",
  status: "approved",
  approvalId: "ap1",
  addedBy: null,
  createdAt: "2026-11-29T10:00:00Z",
  ...over,
});

const invoiceOf = (lines = buildInvoiceLines(ESTIMATE, [upsell({}), upsell({ id: "u2", section: "labor", line: { id: "y", name: "Extra hour", unit: "hr", quantity: 1.5, rate: 75 } })])): Invoice => ({
  id: "i1",
  number: 1001,
  ticketId: "t1",
  estimateId: "e1",
  estimateVersion: 2,
  title: "Deck rebuild",
  lines,
  upsellIds: ["u1", "u2"],
  notes: "New deck.\nOld one hauled away.",
  issuedOn: "2026-11-29",
  dueOn: "2026-12-13",
  total: invoiceMath(lines).total,
  part: null,
  status: "open",
  voidReason: "",
  createdBy: null,
  createdAt: "2026-11-29T12:00:00Z",
  paid: 0,
});

describe("invoice lines and math", () => {
  it("adds approved onsite work, taxed like the estimate, on top of the estimate total", () => {
    const lines = buildInvoiceLines(ESTIMATE, [upsell({}), upsell({ id: "u3", status: "declined" })]);
    expect(lines.onsite.materials).toHaveLength(1);
    expect(lines.onsite.multipliers).toEqual([]);
    expect(lines.onsite.tax).toEqual(ESTIMATE.tax);
    const m = invoiceMath(lines);
    expect(m.estimate.total).toBe(calculateEstimate(ESTIMATE).total);
    // 3 × 21.17 × 1.25 = 79.39 (to the cent), plus 6% tax on materials = 4.76
    expect(m.onsite.preTax).toBe(79.39);
    expect(m.onsite.tax).toBe(4.76);
    expect(m.total).toBe((toCents(m.estimate.total) + toCents(84.15)) / 100);
    expect(m.issueCount).toBe(0);
  });

  it("matches the approved upsell amounts when there's no tax", () => {
    const noTax = { ...ESTIMATE, tax: undefined };
    const m = invoiceMath(buildInvoiceLines(noTax, [upsell({})]));
    expect(m.onsite.total).toBe(79.39);
  });
});

describe("the invoice document", () => {
  it.each(["itemized", "summary"] as const)("adds up exactly to the total (%s)", (detail) => {
    const inv = invoiceOf();
    const doc = buildInvoiceDocument({ invoice: inv, payments: [], ticket: { number: 1001, customer: "Dana Whitfield", site: "118 Fox Hall Dr, Dover" }, company: DEFAULT_COMPANY, detail });
    expect(documentSumCents(doc)).toBe(toCents(doc.total));
    expect(doc.total).toBe(inv.total);
    expect(doc.basis).toBe("Estimate 1001-2");
    expect(doc.terms[0]).toMatch(/Payment is due/);
    if (detail === "itemized") {
      expect(doc.sections.map((s) => s.title)).toEqual(["Labor", "Materials", "Additional items", "Approved onsite work"]);
      expect(doc.totals.some((t) => t.kind === "subtotal")).toBe(false);
    } else {
      expect(doc.totals.map((t) => t.label)).toContain("Approved onsite work");
    }
    expect(doc.totals.filter((t) => t.kind === "tax")).toHaveLength(1);
  });

  it("shows payments, the balance and the due date, and drops them when void", () => {
    const inv = { ...invoiceOf(), paid: 100 };
    const doc = buildInvoiceDocument({
      invoice: inv,
      payments: [{ id: "p1", invoiceId: "i1", amount: 100, paidOn: "2026-12-01", method: "check", reference: "1042", note: "", recordedBy: null, createdAt: "" }],
      ticket: null,
      company: DEFAULT_COMPANY,
      detail: "summary",
    });
    expect(doc.balance).toBe((toCents(inv.total) - 10000) / 100);
    expect(doc.payments[0].label).toBe("Payment, check 1042");
    expect(doc.dueOn).toBe("2026-12-13T12:00:00");
    const variant = invoiceVariant(doc);
    expect(variant.heading).toBe("INVOICE");
    expect(variant.signature).toBe(false);
    expect(variant.after.at(-1)).toMatchObject({ label: "Balance due", strong: true });

    const gone = buildInvoiceDocument({ invoice: { ...inv, status: "void", voidReason: "Wrong total" }, payments: [], ticket: null, company: DEFAULT_COMPANY, detail: "summary" });
    expect(gone.isVoid).toBe(true);
    expect(gone.balance).toBe(0);
    expect(invoiceVariant(gone).stamp).toMatch(/VOID/);
  });
});

describe("rules", () => {
  it("works out balance and state", () => {
    const inv = { total: 500, paid: 0, status: "open" as const, dueOn: "2026-12-13" };
    expect(invoiceState(inv, "2026-12-01")).toBe("open");
    expect(invoiceState(inv, "2026-12-14")).toBe("overdue");
    expect(invoiceState({ ...inv, paid: 200 }, "2026-12-01")).toBe("partly_paid");
    expect(invoiceState({ ...inv, paid: 500 }, "2027-01-01")).toBe("paid");
    expect(invoiceState({ ...inv, status: "void" })).toBe("void");
    expect(balanceOf({ total: 0.3, paid: 0.1, status: "open" })).toBe(0.2);
  });

  it("lists overdue invoices with money owed, latest first (I3)", () => {
    const base = { total: 500, paid: 0, status: "open" as const, dueOn: "2026-12-13" };
    const list = [
      { ...base, id: "a", number: 1001 },
      { ...base, id: "b", number: 1002, dueOn: "2026-12-01", paid: 200 },
      { ...base, id: "c", number: 1003, paid: 500 },
      { ...base, id: "d", number: 1004, status: "void" as const },
      { ...base, id: "e", number: 1005, dueOn: "2026-12-20" },
    ] as unknown as Invoice[];
    expect(overdueInvoices(list, "2026-12-15").map((o) => [o.invoice.number, o.daysLate, o.balance])).toEqual([
      [1002, 14, 300],
      [1001, 2, 500],
    ]);
    expect(overdueInvoices(list, "2026-12-13")).toHaveLength(1);
  });

  it("checks payments and dates", () => {
    const p = { amount: 100, paidOn: "2026-12-01", method: "check" as const, reference: "", note: "" };
    expect(checkPayment(p, 100)).toBeNull();
    expect(checkPayment({ ...p, amount: 100.01 }, 100)).toMatch(/more than the balance of \$100\.00/);
    expect(checkPayment({ ...p, amount: 0 }, 100)).toMatch(/amount/);
    expect(checkPayment({ ...p, amount: 1.234 }, 100)).toMatch(/cents/);
    expect(addDaysIso("2026-12-25", 14)).toBe("2027-01-08");
    expect(daysBetween("2026-12-25", "2027-01-08")).toBe(14);
  });
});

describe("createInvoiceFor", () => {
  it("bills the estimate plus approved upsells, due the company's days out", async () => {
    const ups = memoryUpsells();
    const added = await ups.backend.add("t1", { priceItemId: null, section: "adders", line: { id: "z", name: "Extra haul", unit: "load", quantity: 1, price: 225 } });
    await ups.backend.approve({ ticketId: "t1", ids: [added.id], signerName: "Dana Whitfield", signature: "data:image/png;base64,AAAA", device: "test" });
    const logged: unknown[] = [];
    const inv = memoryInvoices({
      basis: async () => ({ estimateId: "e1", version: 2, title: "Deck rebuild", notes: "New deck.", lines: ESTIMATE }),
      stageOf: async () => "invoicing",
      onLogged: (_t, d) => logged.push(d),
    });
    const made = await createInvoiceFor("t1", { invoices: inv.backend, upsells: ups.backend, dueDays: 14, actorId: null, today: "2026-11-29" });
    expect(made).toMatchObject({ number: 1001, estimateVersion: 2, dueOn: "2026-12-13", upsellIds: [added.id], notes: "New deck." });
    expect(made.total).toBe((toCents(calculateEstimate(ESTIMATE).total) + 22500) / 100);
    expect(logged).toEqual([expect.objectContaining({ action: "created", number: 1001 })]);

    await expect(createInvoiceFor("t2", { invoices: memoryInvoices({ basis: async () => null }).backend, upsells: ups.backend, dueDays: 14, actorId: null })).rejects.toThrow(/no estimate/);
    await expect(
      createInvoiceFor("t1", { invoices: memoryInvoices({ basis: inv.backend.basis, stageOf: async () => "review" }).backend, upsells: ups.backend, dueDays: 14, actorId: null }),
    ).rejects.toThrow(/Only a ticket in Invoicing/);
  });
});

describe("jobPaidState (I5)", () => {
  const inv = (over: Partial<Invoice>): Invoice =>
    ({ id: "i", number: 1, ticketId: "t", estimateId: null, estimateVersion: null, title: "Job", lines: { estimate: {}, onsite: {} }, upsellIds: [], notes: "", issuedOn: "2026-12-01", dueOn: "2026-12-15", total: 1000, part: null, status: "open", voidReason: "", createdBy: null, createdAt: "", paid: 0, ...over }) as Invoice;
  const part = (index: number, count = 3) => ({ key: `p${index}`, index, count, label: `Part ${index}`, milestone: "signed" as const, terms: "", jobTotal: 1000 });

  it("needs something billed and nothing owing", () => {
    expect(jobPaidState([])).toMatchObject({ paid: false, why: "Nothing has been billed yet." });
    expect(jobPaidState([inv({ paid: 400 })])).toMatchObject({ paid: false, owing: 600 });
    expect(jobPaidState([inv({ paid: 1000 })])).toMatchObject({ paid: true, owing: 0, why: null });
    // A void invoice doesn't count either way.
    expect(jobPaidState([inv({ paid: 1000 }), inv({ id: "v", status: "void", paid: 0 })]).paid).toBe(true);
  });

  it("waits for every part of a schedule", () => {
    const p1 = inv({ id: "a", total: 300, paid: 300, part: part(1) });
    const p2 = inv({ id: "b", total: 400, paid: 400, part: part(2) });
    expect(jobPaidState([p1, p2])).toMatchObject({ paid: false, partsUnbilled: 1 });
    expect(jobPaidState([p1, p2, inv({ id: "c", total: 300, paid: 300, part: part(3) })]).paid).toBe(true);
  });
});

import { calculateEstimate, toCents, type EstimateInput } from "../estimate/math";
import { documentSumCents, scheduleRows } from "../estimate/document";
import { checkSchedule, milestoneReached, normalizeSchedule, planSchedule, type SchedulePart } from "../estimate/schedule";
import { normalizeLines } from "../estimate/store";
import { DEFAULT_COMPANY } from "../settings/types";
import type { Stage } from "../tickets/stages";
import { memoryUpsells } from "../upsells";
import { buildInvoiceDocument, createInvoiceFor, createPartInvoice, memoryInvoices, scheduleStatus, type Invoice } from ".";
import { invoiceVariant } from "./pdf";

const THREE: SchedulePart[] = [
  { id: "p1", label: "Deposit", milestone: "signed", kind: "percent", value: 30 },
  { id: "p2", label: "At start", milestone: "start", kind: "percent", value: 40 },
  { id: "p3", label: "On completion", milestone: "completion", kind: "percent", value: 30 },
];

// An awkward total: $1,234.57 doesn't split into 30/40/30 in whole cents.
const ESTIMATE: EstimateInput = {
  labor: [{ id: "l1", name: "Carpenter", unit: "hr", quantity: 10, rate: 75 }],
  materials: [{ id: "m1", name: "Deck board", unit: "ea", quantity: 7, unitCost: 33.33, markupPct: 20 }],
  adders: [{ id: "a1", name: "Permit", unit: "job", quantity: 1, price: 204.6 }],
  multipliers: [],
  tax: { ratePct: 0, taxable: { labor: false, materials: false, adders: false } },
  rounding: { increment: 0.01, direction: "nearest" },
  schedule: THREE,
};

describe("planSchedule", () => {
  it("splits by percent and leaves the rest to the last part, to the cent", () => {
    const total = calculateEstimate(ESTIMATE).total;
    expect(total).toBe(1234.57);
    const plan = planSchedule(THREE, total);
    expect(plan.map((p) => p.amount)).toEqual([370.37, 493.83, 370.37]);
    expect(plan.reduce((c, p) => c + toCents(p.amount), 0)).toBe(toCents(total));
  });

  it("puts onsite work in the last part and keeps amounts already billed", () => {
    const plan = planSchedule(THREE, 1000, 1225, new Map([["p1", 250]]));
    expect(plan.map((p) => p.amount)).toEqual([250, 400, 575]);
  });

  it("mixes fixed amounts and percents", () => {
    const parts: SchedulePart[] = [
      { id: "a", label: "Deposit", milestone: "signed", kind: "amount", value: 500 },
      { id: "b", label: "Rest", milestone: "completion", kind: "percent", value: 0 },
    ];
    expect(planSchedule(parts, 1800).map((p) => p.amount)).toEqual([500, 1300]);
  });
});

describe("checkSchedule", () => {
  it("accepts a normal schedule and none at all", () => {
    expect(checkSchedule(THREE, 1000)).toBeNull();
    expect(checkSchedule([], 1000)).toBeNull();
  });
  it("says why a schedule can't work", () => {
    expect(checkSchedule([{ ...THREE[0], value: 70 }, { ...THREE[1], value: 40 }, THREE[2]], 1000)).toMatch(/nothing is left/);
    expect(checkSchedule([{ ...THREE[0], label: " " }, THREE[2]], 1000)).toMatch(/Name part 1/);
    expect(checkSchedule([{ ...THREE[1] }, { ...THREE[0], milestone: "signed" }, THREE[2]], 1000)).toMatch(/order/);
    expect(checkSchedule([{ ...THREE[0], value: Number.NaN }, THREE[2]], 1000)).toMatch(/Enter a percent/);
    expect(checkSchedule([{ ...THREE[0], kind: "amount", value: 1000 }, THREE[2]], 1000)).toMatch(/nothing is left/);
  });
});

describe("saving the schedule with the lines", () => {
  it("survives a save and load, with the last part always on completion", () => {
    const back = normalizeLines(JSON.parse(JSON.stringify({ ...ESTIMATE, schedule: [THREE[0], { ...THREE[2], milestone: "start" }] })));
    expect(back.schedule?.map((p) => [p.id, p.milestone])).toEqual([
      ["p1", "signed"],
      ["p3", "completion"],
    ]);
    expect(normalizeLines({ labor: [] }).schedule).toBeUndefined();
    expect(normalizeSchedule([THREE[0]])).toEqual([]);
  });

  it("prints on the customer's estimate", () => {
    expect(scheduleRows(ESTIMATE, 1234.57)).toEqual([
      { label: "Deposit (30%)", note: "on signing", amount: 370.37 },
      { label: "At start (40%)", note: "at start", amount: 493.83 },
      { label: "On completion (the rest)", note: "on completion", amount: 370.37 },
    ]);
  });
});

describe("milestones", () => {
  it("follow the ticket stages", () => {
    expect(milestoneReached("signed", "scheduling")).toBe(true);
    expect(milestoneReached("signed", "estimate_sent")).toBe(false);
    expect(milestoneReached("start", "scheduled")).toBe(false);
    expect(milestoneReached("start", "onsite")).toBe(true);
    expect(milestoneReached("completion", "review")).toBe(false);
    expect(milestoneReached("completion", "invoicing")).toBe(true);
  });
});

describe("billing a three-part schedule", () => {
  async function setup() {
    let stage: Stage = "signed";
    const ups = memoryUpsells();
    const inv = memoryInvoices({
      basis: async () => ({ estimateId: "e1", version: 1, title: "Deck rebuild", notes: "New deck.", lines: ESTIMATE }),
      stageOf: async () => stage,
    });
    const deps = () => ({ invoices: inv.backend, upsells: ups.backend, stage, dueDays: 14, actorId: null, today: "2026-12-01" });
    return { ups, inv, deps, setStage: (s: Stage) => (stage = s) };
  }

  it("produces three invoices that add up exactly to the job total, onsite work included", async () => {
    const { ups, inv, deps, setStage } = await setup();

    // Signed: only the deposit is due.
    await expect(createPartInvoice("t1", "p2", deps())).rejects.toThrow(/isn't due yet/);
    const deposit = await createPartInvoice("t1", "p1", deps());
    expect(deposit).toMatchObject({ number: 1001, total: 370.37, title: "Deck rebuild (Deposit)", part: { key: "p1", index: 1, count: 3, label: "Deposit", milestone: "signed", terms: "30%" } });
    await expect(createPartInvoice("t1", "p1", deps())).rejects.toThrow(/already has invoice 1001/);
    await inv.backend.addPayment(deposit.id, { amount: 370.37, paidOn: "2026-12-02", method: "check", reference: "1201", note: "" }, null);

    // Onsite: the start payment, and the customer approves extra work.
    setStage("onsite");
    const start = await createPartInvoice("t1", "p2", deps());
    expect(start.total).toBe(493.83);
    const added = await ups.backend.add("t1", { priceItemId: null, section: "adders", line: { id: "z", name: "Extra haul", unit: "load", quantity: 1, price: 225 } });
    await ups.backend.approve({ ticketId: "t1", ids: [added.id], signerName: "Dana", signature: "data:image/png;base64,AAAA", device: "test" });
    await expect(createPartInvoice("t1", "p3", deps())).rejects.toThrow(/isn't due yet/);

    // Invoicing: the rest, with the onsite work.
    setStage("invoicing");
    await expect(createInvoiceFor("t1", deps())).rejects.toThrow(/part by part/);
    const rest = await createPartInvoice("t1", "p3", deps());
    expect(rest.total).toBe(370.37 + 225);

    const all = await inv.backend.list({ ticketId: "t1" });
    const jobTotal = (toCents(calculateEstimate(ESTIMATE).total) + 22500) / 100;
    expect(all).toHaveLength(3);
    expect(all.reduce((c, i) => c + toCents(i.total), 0)).toBe(toCents(jobTotal));

    const status = scheduleStatus({ estimate: rest.lines.estimate, onsite: rest.lines.onsite, invoices: all, stage: "invoicing" });
    expect(status).toMatchObject({ jobTotal, billed: jobTotal, paid: 370.37, leftToPay: (toCents(jobTotal) - 37037) / 100 });
    expect(status?.parts.map((p) => p.state)).toEqual(["billed", "billed", "billed"]);
  });

  it("waits for the earlier parts before billing the rest", async () => {
    const { deps, setStage } = await setup();
    setStage("invoicing");
    await expect(createPartInvoice("t1", "p3", deps())).rejects.toThrow(/earlier parts first/);
    await createPartInvoice("t1", "p1", deps());
    await createPartInvoice("t1", "p2", deps());
    await expect(createPartInvoice("t1", "p3", deps())).resolves.toMatchObject({ total: 370.37 });
  });

  it("shows the schedule and running balance on the part invoice, rows still adding up", async () => {
    const { inv, deps, setStage } = await setup();
    setStage("onsite");
    const deposit = await createPartInvoice("t1", "p1", deps());
    await inv.backend.addPayment(deposit.id, { amount: 370.37, paidOn: "2026-12-02", method: "check", reference: "", note: "" }, null);
    const start = await createPartInvoice("t1", "p2", deps());
    const siblings = await inv.backend.list({ ticketId: "t1" });
    const doc = buildInvoiceDocument({ invoice: siblings.find((i) => i.id === start.id) as Invoice, payments: [], ticket: { number: 1003, customer: "Dana", site: "1 Main St" }, company: DEFAULT_COMPANY, detail: "itemized", siblings });
    expect(documentSumCents(doc)).toBe(toCents(doc.total));
    expect(doc).toMatchObject({ totalLabel: "Job total", total: 1234.57, amount: 493.83, balance: 493.83, partName: "At start (part 2 of 3)", scopeLabel: "Scope of work" });
    expect(doc.paymentSchedule).toEqual([
      { label: "Deposit (30%)", note: "invoice 1001, paid", amount: 370.37, current: false },
      { label: "At start (40%)", note: "this invoice", amount: 493.83, current: true },
      { label: "On completion (the rest)", note: "on completion", amount: 370.37, current: false },
    ]);
    const v = invoiceVariant(doc);
    expect(v.meta).toContain("At start (part 2 of 3)");
    expect(v.after.find((a) => a.strong && a.label.startsWith("This invoice"))?.amount).toBe("$493.83");
    expect(v.after[v.after.length - 1]).toEqual({ label: "Balance due", amount: "$493.83", strong: true });
  });
});

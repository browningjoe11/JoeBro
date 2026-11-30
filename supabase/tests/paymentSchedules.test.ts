// @vitest-environment node
// Checks I4: partial invoices from a payment schedule (milestones, one open invoice per part, whole or parts, frozen part, timeline).
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(__dirname, "..");
const read = (p: string) => readFileSync(join(dir, p), "utf8");

const USERS = {
  admin: "10000000-0000-4000-8000-000000000001",
  sales: "10000000-0000-4000-8000-000000000002",
  operations: "10000000-0000-4000-8000-000000000003",
  technician: "10000000-0000-4000-8000-000000000004",
  reviewer: "10000000-0000-4000-8000-000000000005",
  newcomer: "10000000-0000-4000-8000-000000000006",
} as const;
type Who = keyof typeof USERS;

const BATH = "00000000-0000-4000-c000-000000000003";
const OTHER = "00000000-0000-4000-c000-000000000001";
const LINES = (price: number) => JSON.stringify({ labor: [], materials: [], adders: [{ id: "a1", name: "Retile", unit: "job", quantity: 1, price }], multipliers: [] });
let estimateId = "";

let db: PGlite;

async function setStage(stage: string) {
  await db.exec("set session_replication_role = replica");
  await db.query("update tickets set stage = $2 where id = $1", [BATH, stage]);
  await db.exec("set session_replication_role = default");
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(read("tests/supabase-shim.sql"));
  for (const file of readdirSync(join(dir, "migrations")).sort()) await db.exec(read(join("migrations", file)));
  await db.exec(read("seed.sql"));
  for (const [who, id] of Object.entries(USERS)) {
    await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${who}@example.com`]);
  }
  for (const role of ["sales", "operations", "technician", "reviewer"] as const) {
    await db.query("update profiles set role = $1, active = true where id = $2", [role, USERS[role]]);
  }
  // Straight to Signed for the test; the stage rules are tested elsewhere.
  await setStage("signed");
  const est = await db.query<{ id: string }>("insert into estimates (ticket_id, title, lines, notes, total) values ($1, 'Bathroom refresh', $2, 'Draft scope', 900) returning id", [BATH, LINES(900)]);
  estimateId = est.rows[0].id;
  await db.query("insert into estimate_versions (estimate_id, title, lines, notes, total) values ($1, 'Bathroom refresh', $2, 'Retile the shower.', 1000)", [estimateId, LINES(1000)]);
}, 30_000);

afterAll(async () => {
  await db.close();
});

async function as<R>(who: Who, fn: (tx: Transaction) => Promise<R>): Promise<R> {
  let result!: R;
  let failure: unknown;
  await db
    .transaction(async (tx) => {
      await tx.exec("set local role authenticated");
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS[who]]);
      try {
        result = await fn(tx);
      } catch (e) {
        failure = e;
      }
      await tx.rollback();
    })
    .catch(() => {});
  if (failure) throw failure;
  return result;
}

/** Runs a statement that should fail, without spoiling the rest of the transaction. */
async function refused(tx: Transaction, fn: () => Promise<unknown>): Promise<void> {
  await tx.exec("savepoint try_it");
  try {
    await fn();
  } catch (e) {
    await tx.exec("rollback to savepoint try_it");
    throw e;
  }
  await tx.exec("release savepoint try_it");
}

const INVOICE_LINES = JSON.stringify({ estimate: JSON.parse(LINES(1000)), onsite: { labor: [], materials: [], adders: [], multipliers: [] } });
const PART = (key: string, index: number, milestone: string, label: string) => JSON.stringify({ key, index, count: 3, label, milestone, terms: "30%", job_total: 1000 });
const makePart = (tx: Transaction, part: string | null, total: number) =>
  tx
    .query<{ id: string; number: number }>(
      "insert into invoices (ticket_id, estimate_id, estimate_version, title, lines, due_on, total, part, created_by) values ($1, $2, 1, 'Bathroom refresh', $3, current_date + 14, $4, $5, $6) returning id, number",
      [BATH, estimateId, INVOICE_LINES, total, part, USERS.reviewer],
    )
    .then((r) => r.rows[0]);

describe("part invoices", () => {
  it("bills each part once its milestone is reached, and three parts add up to the job", async () => {
    await setStage("signed");
    await as("reviewer", async (tx) => {
      await makePart(tx, PART("p1", 1, "signed", "Deposit"), 300);
      await expect(refused(tx, () => makePart(tx, PART("p2", 2, "start", "At start"), 400))).rejects.toThrow(/hasn't reached its milestone/);
      await expect(refused(tx, () => makePart(tx, PART("p3", 3, "completion", "On completion"), 300))).rejects.toThrow(/hasn't reached its milestone/);
      await expect(refused(tx, () => makePart(tx, PART("p1", 1, "signed", "Deposit"), 300))).rejects.toThrow(/already has an open invoice/);
    });
  });

  it("allows the start part from Onsite and the rest from Invoicing", async () => {
    await setStage("onsite");
    await as("reviewer", async (tx) => {
      await makePart(tx, PART("p1", 1, "signed", "Deposit"), 300);
      await makePart(tx, PART("p2", 2, "start", "At start"), 400);
      await expect(refused(tx, () => makePart(tx, PART("p3", 3, "completion", "On completion"), 300))).rejects.toThrow(/milestone/);
    });
    await setStage("invoicing");
    await as("reviewer", async (tx) => {
      await makePart(tx, PART("p1", 1, "signed", "Deposit"), 300);
      await makePart(tx, PART("p2", 2, "start", "At start"), 400);
      await makePart(tx, PART("p3", 3, "completion", "On completion"), 300);
      const sum = await tx.query<{ total: string }>("select sum(total)::text as total from invoices where ticket_id = $1 and status = 'open'", [BATH]);
      expect(Number(sum.rows[0].total)).toBe(1000);
      const ev = await tx.query<{ part: string }>("select data ->> 'part' as part from ticket_events where ticket_id = $1 and kind = 'invoice' and data ->> 'action' = 'created' order by created_at", [BATH]);
      expect(ev.rows.map((r) => r.part)).toEqual(["Deposit", "At start", "On completion"]);
    });
  });

  it("never mixes a whole-job invoice with part invoices", async () => {
    await setStage("invoicing");
    await as("reviewer", async (tx) => {
      await makePart(tx, PART("p1", 1, "signed", "Deposit"), 300);
      await expect(refused(tx, () => makePart(tx, null, 1000))).rejects.toThrow(/billed by parts/);
    });
    await as("reviewer", async (tx) => {
      await makePart(tx, null, 1000);
      await expect(refused(tx, () => makePart(tx, PART("p1", 1, "signed", "Deposit"), 300))).rejects.toThrow(/whole amount/);
    });
  });

  it("keeps the part frozen, and a voided part can be billed again", async () => {
    await setStage("signed");
    await as("reviewer", async (tx) => {
      const inv = await makePart(tx, PART("p1", 1, "signed", "Deposit"), 300);
      await expect(refused(tx, () => tx.query("update invoices set part = $2 where id = $1", [inv.id, PART("p1", 1, "signed", "Down payment")]))).rejects.toThrow(/can't change/);
      await tx.query("update invoices set status = 'void', void_reason = 'Wrong amount' where id = $1", [inv.id]);
      await makePart(tx, PART("p1", 1, "signed", "Deposit"), 250);
    });
  });

  it("refuses a badly shaped part", async () => {
    await setStage("signed");
    await as("reviewer", async (tx) => {
      await expect(refused(tx, () => makePart(tx, JSON.stringify({ key: "p1", index: 1, count: 3, label: "", milestone: "signed" }), 300))).rejects.toThrow(/invoices_part_shape/);
      await expect(refused(tx, () => makePart(tx, JSON.stringify({ key: "p1", index: 1, count: 3, label: "Deposit", milestone: "whenever" }), 300))).rejects.toThrow(/invoices_part_shape|milestone/);
    });
  });
});

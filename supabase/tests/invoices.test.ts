// @vitest-environment node
// Checks I1: invoices for Invoicing tickets, frozen lines, numbering, hand-recorded payments, timeline events and who can do what.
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
  // Straight to Invoicing for the test; the stage rules are tested elsewhere.
  await db.exec("set session_replication_role = replica");
  await db.query("update tickets set stage = 'invoicing' where id = $1", [BATH]);
  await db.exec("set session_replication_role = default");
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
const makeInvoice = (tx: Transaction, who: Who, ticket = BATH) =>
  tx
    .query<{ id: string; number: number }>(
      "insert into invoices (ticket_id, estimate_id, estimate_version, title, lines, due_on, total, created_by) values ($1, $2, 1, 'Bathroom refresh', $3, current_date + 14, 1000, $4) returning id, number",
      [ticket, estimateId, INVOICE_LINES, USERS[who]],
    )
    .then((r) => r.rows[0]);
const pay = (tx: Transaction, who: Who, invoice: string, amount: number) =>
  tx.query("insert into invoice_payments (invoice_id, amount, method, reference, recorded_by) values ($1, $2, 'check', '1042', $3)", [invoice, amount, USERS[who]]);
const become = (tx: Transaction, who: Who) => tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS[who]]);
const events = (tx: Transaction) =>
  tx.query<{ action: string }>("select data ->> 'action' as action from ticket_events where ticket_id = $1 and kind = 'invoice' order by created_at, id", [BATH]).then((r) => r.rows.map((x) => x.action));

describe("invoice_basis", () => {
  it("bills the newest saved version until one is signed", async () => {
    await as("reviewer", async (tx) => {
      const r = await tx.query<{ b: { version: number; title: string; notes: string; lines: { adders: { price: number }[] } } }>("select invoice_basis($1) as b", [BATH]);
      expect(r.rows[0].b).toMatchObject({ version: 1, title: "Bathroom refresh", notes: "Retile the shower." });
      expect(r.rows[0].b.lines.adders[0].price).toBe(1000);
      const none = await tx.query<{ b: unknown }>("select invoice_basis($1) as b", [OTHER]);
      expect(none.rows[0].b).toBeNull();
    });
    await as("technician", async (tx) => {
      await expect(tx.query("select invoice_basis($1)", [BATH])).rejects.toThrow(/can't open/);
    });
  });
});

describe("invoices", () => {
  it("numbers invoices, freezes their lines, takes payments up to the balance and logs it all on the timeline", async () => {
    await as("reviewer", async (tx) => {
      const inv = await makeInvoice(tx, "reviewer");
      expect(inv.number).toBeGreaterThanOrEqual(1001);
      await expect(refused(tx, () => tx.query("update invoices set total = 1 where id = $1", [inv.id]))).rejects.toThrow(/can't change/);
      await tx.query("update invoices set due_on = current_date + 30, notes = 'Thanks!' where id = $1", [inv.id]);

      await pay(tx, "reviewer", inv.id, 400);
      await expect(refused(tx, () => pay(tx, "reviewer", inv.id, 600.01))).rejects.toThrow(/more than the balance of \$600.00/);
      await expect(refused(tx, () => tx.query("update invoices set status = 'void', void_reason = 'Oops' where id = $1", [inv.id]))).rejects.toThrow(/Remove the payments/);
      await pay(tx, "reviewer", inv.id, 600);
      await tx.query("delete from invoice_payments where invoice_id = $1 and amount = 600", [inv.id]);
      await tx.query("delete from invoice_payments where invoice_id = $1", [inv.id]);

      await expect(refused(tx, () => tx.query("update invoices set status = 'void' where id = $1", [inv.id]))).rejects.toThrow(/invoices_void_reason/);
      await tx.query("update invoices set status = 'void', void_reason = 'Wrong total' where id = $1", [inv.id]);
      await expect(refused(tx, () => tx.query("update invoices set due_on = current_date + 60 where id = $1", [inv.id]))).rejects.toThrow(/void/);
      await expect(refused(tx, () => pay(tx, "reviewer", inv.id, 10))).rejects.toThrow(/void/);
      const next = await makeInvoice(tx, "reviewer");
      expect(next.number).toBe(inv.number + 1);

      // One transaction, so the events share a time; compare as a set.
      expect((await events(tx)).sort()).toEqual(["created", "created", "due_changed", "payment", "payment", "payment_removed", "payment_removed", "voided"]);
      const last = await tx.query<{ data: { balance: string | number } }>(
        "select data from ticket_events where ticket_id = $1 and kind = 'invoice' and data ->> 'action' = 'payment' and (data ->> 'amount')::numeric = 400",
        [BATH],
      );
      expect(Number(last.rows[0].data.balance)).toBe(600);
    });
  });

  it("only bills tickets in Invoicing", async () => {
    await as("admin", async (tx) => {
      await expect(refused(tx, () => makeInvoice(tx, "admin", OTHER))).rejects.toThrow(/Only a ticket in Invoicing/);
    });
  });

  it("lets admin and reviewers bill, the office read, and keeps prices from techs", async () => {
    await as("admin", async (tx) => {
      const inv = await makeInvoice(tx, "admin");
      await pay(tx, "admin", inv.id, 100);
      for (const who of ["sales", "operations"] as const) {
        await become(tx, who);
        const seen = await tx.query("select id from invoices");
        expect(seen.rows).toHaveLength(1);
        expect((await tx.query("select id from invoice_payments")).rows).toHaveLength(1);
        await expect(refused(tx, () => makeInvoice(tx, who))).rejects.toThrow(/row-level security/);
        const changed = await tx.query("update invoices set notes = 'x' where id = $1", [inv.id]);
        expect(changed.affectedRows ?? 0).toBe(0);
        await expect(refused(tx, () => pay(tx, who, inv.id, 1))).rejects.toThrow(/row-level security/);
      }
      await become(tx, "technician");
      expect((await tx.query("select id from invoices")).rows).toHaveLength(0);
      expect((await tx.query("select id from invoice_payments")).rows).toHaveLength(0);
      await become(tx, "admin");
      await expect(refused(tx, () => tx.query("delete from invoices where id = $1", [inv.id]))).rejects.toThrow(/permission denied/);
    });
  });
});

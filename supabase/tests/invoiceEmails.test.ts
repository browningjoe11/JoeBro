// @vitest-environment node
// Checks I2: the invoice email template and the invoice email log (billing roles, open invoices only, never changed, on the timeline).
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
const makeInvoice = (tx: Transaction, who: Who) =>
  tx
    .query<{ id: string; number: number }>(
      "insert into invoices (ticket_id, estimate_id, estimate_version, title, lines, due_on, total, created_by) values ($1, $2, 1, 'Bathroom refresh', $3, current_date + 14, 1000, $4) returning id, number",
      [BATH, estimateId, INVOICE_LINES, USERS[who]],
    )
    .then((r) => r.rows[0]);
const become = (tx: Transaction, who: Who) => tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS[who]]);
const logEmail = (tx: Transaction, who: Who, inv: { id: string; number: number }, opts: { ticket?: string; number?: number; method?: string } = {}) =>
  tx.query(
    "insert into invoice_emails (invoice_id, ticket_id, invoice_number, amount_due, due_on, to_email, subject, body, method, sent_by) values ($1, $2, $3, 1000, current_date + 14, 'pat@example.com', 'Invoice', 'Hi Pat', $4, $5)",
    [inv.id, opts.ticket ?? BATH, opts.number ?? inv.number, opts.method ?? "sent", USERS[who]],
  );

describe("invoice template", () => {
  it("adds a main invoice template with the amount due, due date, work done and a thank-you", async () => {
    const r = await db.query<{ body: string; subject: string }>("select body, subject from email_templates where kind = 'invoice' and is_default");
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].subject).toMatch(/\{\{invoice_number\}\}/);
    expect(r.rows[0].body).toMatch(/\{\{customer_first_name\}\}.*Thank you for choosing.*\{\{work_done\}\}.*\{\{amount_due\}\}.*\{\{due_date\}\}/s);
  });
});

describe("invoice_emails", () => {
  it("lets admins and reviewers log an email for an open invoice and puts it on the timeline", async () => {
    for (const who of ["admin", "reviewer"] as const) {
      await as(who, async (tx) => {
        const inv = await makeInvoice(tx, who);
        await logEmail(tx, who, inv, { method: "manual" });
        expect((await tx.query("select id from invoice_emails")).rows).toHaveLength(1);
        const ev = await tx.query<{ data: { action: string; number: number; to: string; method: string; amount_due: number | string } }>(
          "select data from ticket_events where ticket_id = $1 and kind = 'invoice' and data ->> 'action' = 'emailed'",
          [BATH],
        );
        expect(ev.rows).toHaveLength(1);
        expect(ev.rows[0].data).toMatchObject({ action: "emailed", number: inv.number, to: "pat@example.com", method: "manual" });
        expect(Number(ev.rows[0].data.amount_due)).toBe(1000);
      });
    }
  });

  it("refuses other roles, someone else's name, a mismatched ticket or number, and void invoices", async () => {
    await as("admin", async (tx) => {
      const inv = await makeInvoice(tx, "admin");
      for (const who of ["sales", "operations", "technician"] as const) {
        await become(tx, who);
        await expect(refused(tx, () => logEmail(tx, who, inv))).rejects.toThrow(/row-level security/);
      }
      await become(tx, "admin");
      await expect(refused(tx, () => logEmail(tx, "reviewer", inv))).rejects.toThrow(/row-level security/);
      await expect(refused(tx, () => logEmail(tx, "admin", inv, { ticket: OTHER }))).rejects.toThrow(/row-level security/);
      await expect(refused(tx, () => logEmail(tx, "admin", inv, { number: inv.number + 50 }))).rejects.toThrow(/row-level security/);
      await tx.query("update invoices set status = 'void', void_reason = 'Wrong total' where id = $1", [inv.id]);
      await expect(refused(tx, () => logEmail(tx, "admin", inv))).rejects.toThrow(/row-level security/);
    });
  });

  it("lets the office read the log, hides it from techs, and never changes it", async () => {
    await as("admin", async (tx) => {
      const inv = await makeInvoice(tx, "admin");
      await logEmail(tx, "admin", inv);
      for (const who of ["sales", "operations", "reviewer"] as const) {
        await become(tx, who);
        expect((await tx.query("select id from invoice_emails")).rows).toHaveLength(1);
      }
      await become(tx, "technician");
      expect((await tx.query("select id from invoice_emails")).rows).toHaveLength(0);
      await become(tx, "admin");
      await expect(refused(tx, () => tx.query("update invoice_emails set subject = 'x'"))).rejects.toThrow(/permission denied/);
      await expect(refused(tx, () => tx.query("delete from invoice_emails"))).rejects.toThrow(/permission denied/);
      await expect(
        refused(tx, () => tx.query("insert into invoice_emails (invoice_id, ticket_id, invoice_number, amount_due, due_on, to_email, subject, body, sent_by) values ($1, $2, $3, 1, current_date, 'nope', 's', 'b', $4)", [inv.id, BATH, inv.number, USERS.admin])),
      ).rejects.toThrow(/invoice_emails_to_shape/);
    });
  });
});

// I3: payment reminders share the log, with kind 'reminder' and days past due worked out from the due date.
describe("payment reminders (I3)", () => {
  const remind = (tx: Transaction, inv: { id: string; number: number }, dueOn: string, amount = 1000) =>
    tx.query<{ days_past_due: number }>(
      "insert into invoice_emails (invoice_id, ticket_id, invoice_number, amount_due, due_on, to_email, subject, body, method, sent_by, kind, days_past_due) values ($1, $2, $3, $4, $5::date, 'pat@example.com', 'Reminder', 'Hi Pat', 'manual', $6, 'reminder', 999) returning days_past_due",
      [inv.id, BATH, inv.number, amount, dueOn, USERS.admin],
    );

  it("adds a main reminder template with the balance and due status", async () => {
    const r = await db.query<{ body: string }>("select body from email_templates where kind = 'invoice_reminder' and is_default");
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].body).toMatch(/friendly reminder.*\{\{due_status\}\}.*\{\{amount_due\}\}/s);
  });

  it("works out the days past due itself and logs a 'reminded' timeline entry", async () => {
    await as("admin", async (tx) => {
      const inv = await makeInvoice(tx, "admin");
      const today = (await tx.query<{ d: string }>("select ((now() at time zone 'America/New_York')::date)::text as d")).rows[0].d;
      const ago = (n: number) => tx.query<{ d: string }>("select ($1::date - $2::int)::text as d", [today, n]).then((r) => r.rows[0].d);
      expect((await remind(tx, inv, await ago(12))).rows[0].days_past_due).toBe(12);
      expect((await remind(tx, inv, await ago(-3))).rows[0].days_past_due).toBe(0);
      const ev = await tx.query<{ data: { action: string; days_past_due: number } }>(
        "select data from ticket_events where ticket_id = $1 and kind = 'invoice' and data ->> 'action' = 'reminded' order by created_at",
        [BATH],
      );
      expect(ev.rows.map((r) => r.data.days_past_due).sort((a, b) => a - b)).toEqual([0, 12]);
      // The invoice email itself keeps no days past due.
      await logEmail(tx, "admin", inv);
      expect((await tx.query("select days_past_due from invoice_emails where kind = 'invoice'")).rows).toEqual([{ days_past_due: null }]);
    });
  });

  it("refuses a reminder with nothing owed, and other roles", async () => {
    await as("admin", async (tx) => {
      const inv = await makeInvoice(tx, "admin");
      await expect(refused(tx, () => remind(tx, inv, "2026-01-01", 0))).rejects.toThrow(/invoice_emails_reminder_balance/);
      await become(tx, "sales");
      await expect(refused(tx, () => remind(tx, inv, "2026-01-01"))).rejects.toThrow(/row-level security/);
    });
  });
});

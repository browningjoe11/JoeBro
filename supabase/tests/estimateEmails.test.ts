// @vitest-environment node
// Checks the S6 tables: email templates (admins edit, everyone reads) and the estimate email log (sales and admins, never changed, on the timeline).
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
} as const;
type Who = keyof typeof USERS;

const DECK = "00000000-0000-4000-c000-000000000001";
const OTHER = "00000000-0000-4000-c000-000000000002";
let estimateId: string;
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(read("tests/supabase-shim.sql"));
  for (const file of readdirSync(join(dir, "migrations")).sort()) await db.exec(read(join("migrations", file)));
  await db.exec(read("seed.sql"));
  for (const [who, id] of Object.entries(USERS)) {
    await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${who}@example.com`]);
  }
  for (const role of ["sales", "operations", "technician"] as const) {
    await db.query("update profiles set role = $1, active = true where id = $2", [role, USERS[role]]);
  }
  const r = await db.query<{ id: string }>("insert into estimates (ticket_id, title, total) values ($1, 'Deck rebuild', 1200) returning id", [DECK]);
  estimateId = r.rows[0].id;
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

const changed = (tx: Transaction, sql: string, params: unknown[] = []) => tx.query(sql, params).then((r) => r.affectedRows ?? 0);
const logEmail = (tx: Transaction, who: Who, ticket = DECK, method = "sent") =>
  tx.query(
    "insert into estimate_emails (ticket_id, estimate_id, version, to_email, subject, body, total, method, sent_by) values ($1, $2, 1, 'dana@example.com', 'Your estimate', 'Hi Dana', 1200, $3, $4)",
    [ticket, estimateId, method, USERS[who]],
  );

describe("email templates", () => {
  it("starts with one main estimate template that uses the customer's details", async () => {
    const r = await db.query<{ body: string; is_default: boolean }>("select body, is_default from email_templates where kind = 'estimate'");
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].is_default).toBe(true);
    expect(r.rows[0].body).toMatch(/\{\{customer_first_name\}\}.*\{\{property\}\}.*\{\{scope\}\}.*\{\{total\}\}/s);
  });

  it("allows one main template, and one live template per trade", async () => {
    await expect(db.query("insert into email_templates (name, subject, body, is_default) values ('B', 's', 'b', true)")).rejects.toThrow(/email_templates_one_default/);
    await expect(db.query("insert into email_templates (name, subject, body, is_default, trade) values ('B', 's', 'b', true, 'Roofing')")).rejects.toThrow(/email_templates_default_live/);
    await db.query("insert into email_templates (name, subject, body, trade) values ('Roofing', 's', 'b', 'Roofing')");
    await expect(db.query("insert into email_templates (name, subject, body, trade) values ('Roofing 2', 's', 'b', 'roofing')")).rejects.toThrow(/email_templates_one_per_trade/);
    await expect(db.query("insert into email_templates (name, subject, body) values (' ', 's', 'b')")).rejects.toThrow(/email_templates_name_present/);
    await db.query("delete from email_templates where trade = 'Roofing'");
  });

  it("everyone reads templates; only admins add or change them", async () => {
    for (const who of ["admin", "sales", "operations", "technician"] as const) {
      await as(who, async (tx) => expect((await tx.query("select id from email_templates where kind = 'estimate'")).rows.length, who).toBe(1));
    }
    await as("admin", async (tx) => {
      expect(await changed(tx, "update email_templates set subject = 'New subject' where kind = 'estimate'")).toBe(1);
      expect(await changed(tx, "insert into email_templates (name, subject, body, trade) values ('Decks', 's', 'b', 'Decks')")).toBe(1);
    });
    await as("sales", async (tx) => {
      expect(await changed(tx, "update email_templates set subject = 'x'")).toBe(0);
      await expect(tx.query("insert into email_templates (name, subject, body) values ('x', 's', 'b')")).rejects.toThrow(/row-level security/);
    });
    await as("admin", async (tx) => expect(tx.query("delete from email_templates")).rejects.toThrow(/permission denied/));
  });
});

describe("estimate email log", () => {
  it("sales and admins log emails, which show on the ticket's timeline", async () => {
    await as("sales", async (tx) => {
      await logEmail(tx, "sales");
      const ev = await tx.query<{ kind: string; actor_id: string; data: Record<string, unknown> }>(
        "select kind, actor_id, data from ticket_events where ticket_id = $1 and kind = 'email'",
        [DECK],
      );
      expect(ev.rows).toHaveLength(1);
      expect(ev.rows[0].actor_id).toBe(USERS.sales);
      expect(ev.rows[0].data).toMatchObject({ to: "dana@example.com", estimate: "Deck rebuild", version: 1, method: "sent" });
      expect((await tx.query("select id from estimate_emails")).rows).toHaveLength(1);
    });
    await as("admin", async (tx) => expect((await logEmail(tx, "admin", DECK, "manual")).affectedRows).toBe(1));
  });

  it("refuses other roles, someone else's name, and an estimate from another ticket", async () => {
    for (const who of ["operations", "technician"] as const) {
      await as(who, async (tx) => {
        await expect(logEmail(tx, who), who).rejects.toThrow(/row-level security/);
      });
    }
    await as("sales", async (tx) => expect(logEmail(tx, "admin")).rejects.toThrow(/row-level security/));
    await as("sales", async (tx) => expect(logEmail(tx, "sales", OTHER)).rejects.toThrow(/row-level security/));
  });

  it("is never changed or deleted, and keeps addresses tidy", async () => {
    await db.query(
      "insert into estimate_emails (ticket_id, estimate_id, version, to_email, subject, body, total) values ($1, $2, 1, 'dana@example.com', 's', 'b', 1)",
      [DECK, estimateId],
    );
    await as("admin", (tx) => expect(tx.query("update estimate_emails set subject = 'x'")).rejects.toThrow(/permission denied/));
    await as("admin", (tx) => expect(tx.query("delete from estimate_emails")).rejects.toThrow(/permission denied/));
    await expect(
      db.query("insert into estimate_emails (ticket_id, estimate_id, version, to_email, subject, body, total) values ($1, $2, 1, 'not an email', 's', 'b', 1)", [DECK, estimateId]),
    ).rejects.toThrow(/estimate_emails_to_shape/);
    await as("operations", async (tx) => expect((await tx.query("select id from estimate_emails")).rows).toHaveLength(0));
  });
});

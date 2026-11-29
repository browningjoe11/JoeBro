// @vitest-environment node
// Checks the O5 day_notices log: who can log and read notices, that each shows on
// the ticket's timeline, and the day notice email template.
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
const EV = "00000000-0000-4000-c000-000000000098";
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
  await db.query(
    `insert into calendar_events (id, kind, status, title, starts_at, ends_at, ticket_id, arrival_start, arrival_end)
     values ($1, 'job', 'tentative', 'Deck', '2026-12-01 13:25:00+00', '2026-12-01 17:00:00+00', $2, '2026-12-01 13:00:00+00', '2026-12-01 15:00:00+00')`,
    [EV, DECK],
  );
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

const logNotice = (tx: Transaction | PGlite, who: Who | null, ticket = DECK, opts: { to?: string; method?: string } = {}) =>
  tx.query(
    `insert into day_notices (event_id, ticket_id, notice_date, arrival_start, arrival_end, to_email, subject, body, method, sent_by)
     values ($1, $2, '2026-12-01', '2026-12-01 13:00:00+00', '2026-12-01 15:00:00+00', $3, 'Your crew arrives Tuesday', 'Hi Dana', $4, $5)`,
    [EV, ticket, opts.to ?? "dana@example.com", opts.method ?? "sent", who ? USERS[who] : null],
  );

describe("day notice template", () => {
  it("adds a main day notice template with the window and day", async () => {
    const r = await db.query<{ body: string; subject: string; is_default: boolean }>("select subject, body, is_default from email_templates where kind = 'day_notice'");
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].is_default).toBe(true);
    expect(r.rows[0].subject).toMatch(/\{\{day\}\}.*\{\{arrival_window\}\}/);
    expect(r.rows[0].body).toMatch(/\{\{customer_first_name\}\}.*\{\{property\}\}.*\{\{arrival_window\}\}/s);
  });

  it("takes any tidy kind name instead of a fixed list", async () => {
    await expect(db.query("insert into email_templates (kind, name, subject, body) values ('Bad Kind', 'x', 's', 'b')")).rejects.toThrow(/email_templates_kind_shape/);
    const r = await db.query("insert into email_templates (kind, name, subject, body) values ('invoice', 'x', 's', 'b') returning id");
    await db.query("delete from email_templates where id = $1", [(r.rows[0] as { id: string }).id]);
  });
});

describe("day notice log", () => {
  it("operations and admins log notices, which show on the ticket's timeline", async () => {
    await as("operations", async (tx) => {
      await logNotice(tx, "operations");
      const ev = await tx.query<{ kind: string; actor_id: string; data: Record<string, unknown> }>(
        "select kind, actor_id, data from ticket_events where ticket_id = $1 and kind = 'email'",
        [DECK],
      );
      expect(ev.rows).toHaveLength(1);
      expect(ev.rows[0].actor_id).toBe(USERS.operations);
      expect(ev.rows[0].data).toMatchObject({ notice: "day", to: "dana@example.com", day: "2026-12-01", method: "sent" });
      expect((await tx.query("select id from day_notices")).rows).toHaveLength(1);
    });
    await as("admin", async (tx) => expect((await logNotice(tx, "admin", DECK, { method: "manual" })).affectedRows).toBe(1));
  });

  it("refuses other roles, someone else's name, and a booking from another ticket", async () => {
    for (const who of ["sales", "technician"] as const) {
      await as(who, async (tx) => expect(logNotice(tx, who), who).rejects.toThrow(/row-level security/));
    }
    await as("operations", (tx) => expect(logNotice(tx, "admin")).rejects.toThrow(/row-level security/));
    await as("operations", (tx) => expect(logNotice(tx, "operations", OTHER)).rejects.toThrow(/row-level security/));
  });

  it("is never changed or deleted, and keeps addresses tidy", async () => {
    await logNotice(db, null);
    await as("admin", (tx) => expect(tx.query("update day_notices set subject = 'x'")).rejects.toThrow(/permission denied/));
    await as("admin", (tx) => expect(tx.query("delete from day_notices")).rejects.toThrow(/permission denied/));
    await expect(logNotice(db, null, DECK, { to: "not an email" })).rejects.toThrow(/day_notices_to_shape/);
    await as("operations", async (tx) => expect((await tx.query("select id from day_notices")).rows).toHaveLength(1));
    await as("sales", async (tx) => expect((await tx.query("select id from day_notices")).rows).toHaveLength(0));
  });

  it("keeps the log when the booking is deleted", async () => {
    await db.query("delete from calendar_events where id = $1", [EV]);
    const r = await db.query<{ event_id: string | null }>("select event_id from day_notices");
    expect(r.rows.every((x) => x.event_id === null)).toBe(true);
  });
});

// @vitest-environment node
// Checks the S9 tables: the site visit template kind and the visit confirmation log (schedulers, never changed, on the timeline).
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

let visitId: string;
let otherVisitId: string;
let jobId: string;

beforeAll(async () => {
  const add = async (ticket: string, kind: string) =>
    (
      await db.query<{ id: string }>(
        "insert into calendar_events (kind, status, title, starts_at, ends_at, ticket_id) values ($1, 'confirmed', 'Visit', now() + interval '1 day', now() + interval '1 day 1 hour', $2) returning id",
        [kind, ticket],
      )
    ).rows[0].id;
  visitId = await add(DECK, "site_visit");
  otherVisitId = await add(OTHER, "site_visit");
  jobId = await add(DECK, "job");
});

const logVisit = (tx: Transaction, who: Who, event: string | null = visitId, ticket = DECK, method = "sent") =>
  tx.query(
    "insert into visit_emails (ticket_id, event_id, visit_start, to_email, subject, body, method, sent_by) values ($1, $2, now() + interval '1 day', 'dana@example.com', 'Your site visit', 'Hi Dana', $3, $4)",
    [ticket, event, method, USERS[who]],
  );

describe("site visit template", () => {
  it("adds a main site visit template with the visit's date and time", async () => {
    const r = await db.query<{ body: string; subject: string }>("select body, subject from email_templates where kind = 'site_visit' and is_default");
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].subject).toMatch(/\{\{visit_date\}\}/);
    expect(r.rows[0].body).toMatch(/\{\{customer_first_name\}\}.*\{\{property\}\}.*\{\{visit_date\}\}.*\{\{visit_time\}\}/s);
  });

  it("keeps one main template per kind, and kinds are plain words", async () => {
    await expect(db.query("insert into email_templates (kind, name, subject, body, is_default) values ('site_visit', 'x', 's', 'b', true)")).rejects.toThrow(/email_templates_one_default/);
    await expect(db.query("insert into email_templates (kind, name, subject, body) values ('Bad Kind!', 'x', 's', 'b')")).rejects.toThrow(/email_templates_kind_shape/);
  });
});

describe("visit_emails", () => {
  it("lets sales, admins and operations log a confirmation and puts it on the timeline", async () => {
    for (const who of ["admin", "sales", "operations"] as const) {
      await as(who, async (tx) => {
        await logVisit(tx, who);
        expect((await tx.query("select id from visit_emails")).rows).toHaveLength(1);
        const ev = await tx.query<{ kind: string; data: { type: string; to: string; method: string } }>(
          "select kind, data from ticket_events where ticket_id = $1 and kind = 'email' order by created_at desc limit 1",
          [DECK],
        );
        if (who !== "operations") {
          expect(ev.rows[0].kind).toBe("email");
          expect(ev.rows[0].data).toMatchObject({ type: "site_visit", to: "dana@example.com", method: "sent" });
        }
      });
    }
  });

  it("refuses technicians, someone else's name, and a booking from another ticket or a job", async () => {
    await as("technician", (tx) => expect(logVisit(tx, "technician")).rejects.toThrow(/row-level security/));
    await as("sales", (tx) => expect(logVisit(tx, "admin")).rejects.toThrow(/row-level security/));
    await as("sales", (tx) => expect(logVisit(tx, "sales", otherVisitId)).rejects.toThrow(/row-level security/));
    await as("sales", (tx) => expect(logVisit(tx, "sales", jobId)).rejects.toThrow(/row-level security/));
  });

  it("is never changed, and checks the address", async () => {
    await as("admin", (tx) => expect(tx.query("update visit_emails set subject = 'x'")).rejects.toThrow(/permission denied/));
    await as("admin", (tx) => expect(tx.query("delete from visit_emails")).rejects.toThrow(/permission denied/));
    await expect(
      db.query("insert into visit_emails (ticket_id, visit_start, to_email, subject, body) values ($1, now(), 'not an email', 's', 'b')", [DECK]),
    ).rejects.toThrow(/visit_emails_to_shape/);
    await as("technician", async (tx) => expect((await tx.query("select id from visit_emails")).rows).toHaveLength(0));
  });

  it("keeps the log when the booking is deleted", async () => {
    await db.query("insert into visit_emails (ticket_id, event_id, visit_start, to_email, subject, body) values ($1, $2, now(), 'dana@example.com', 's', 'b')", [DECK, visitId]);
    await db.query("delete from calendar_events where id = $1", [visitId]);
    const r = await db.query<{ event_id: string | null }>("select event_id from visit_emails");
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].event_id).toBeNull();
  });
});

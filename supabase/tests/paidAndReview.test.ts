// @vitest-environment node
// Checks I5: the last payment closes the job (whole or by parts), removing one reopens it, Mark paid needs nothing owing, and the review request log.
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

const pay = (tx: Transaction, invoiceId: string, amount: number) =>
  tx.query("insert into invoice_payments (invoice_id, amount, method, recorded_by) values ($1, $2, 'check', $3) returning id", [invoiceId, amount, USERS.reviewer]).then((r) => (r.rows[0] as { id: string }).id);
const stageOf = (tx: Transaction) => tx.query<{ stage: string }>("select stage from tickets where id = $1", [BATH]).then((r) => r.rows[0].stage);

describe("paying a job", () => {
  it("closes the ticket when the last payment brings the balance to zero", async () => {
    await setStage("invoicing");
    await as("reviewer", async (tx) => {
      const inv = await makePart(tx, null, 1000);
      await pay(tx, inv.id, 400);
      expect(await stageOf(tx)).toBe("invoicing");
      await pay(tx, inv.id, 600);
      expect(await stageOf(tx)).toBe("paid");
      const ev = await tx.query<{ kind: string; action: string | null; to_stage: string | null }>(
        "select kind, data ->> 'action' as action, to_stage from ticket_events where ticket_id = $1 and kind in ('invoice', 'stage_changed') order by created_at, id",
        [BATH],
      );
      expect(ev.rows.filter((r) => r.action === "payment")).toHaveLength(2);
      expect(ev.rows.some((r) => r.kind === "stage_changed" && r.to_stage === "paid")).toBe(true);
    });
  });

  it("reopens billing when a payment is removed from a paid job", async () => {
    await setStage("invoicing");
    await as("reviewer", async (tx) => {
      const inv = await makePart(tx, null, 1000);
      const id = await pay(tx, inv.id, 1000);
      expect(await stageOf(tx)).toBe("paid");
      await tx.query("delete from invoice_payments where id = $1", [id]);
      expect(await stageOf(tx)).toBe("invoicing");
    });
  });

  it("waits for every part of a schedule to be billed and paid", async () => {
    await setStage("invoicing");
    await as("reviewer", async (tx) => {
      const p1 = await makePart(tx, PART("p1", 1, "signed", "Deposit"), 300);
      const p2 = await makePart(tx, PART("p2", 2, "start", "At start"), 400);
      await pay(tx, p1.id, 300);
      await pay(tx, p2.id, 400);
      expect(await stageOf(tx)).toBe("invoicing");
      const p3 = await makePart(tx, PART("p3", 3, "completion", "On completion"), 300);
      await pay(tx, p3.id, 100);
      expect(await stageOf(tx)).toBe("invoicing");
      await pay(tx, p3.id, 200);
      expect(await stageOf(tx)).toBe("paid");
    });
  });

  it("refuses Mark paid by hand while an invoice has money owing", async () => {
    await setStage("invoicing");
    await as("reviewer", async (tx) => {
      const inv = await makePart(tx, null, 1000);
      await pay(tx, inv.id, 250);
      await expect(refused(tx, () => tx.query("update tickets set stage = 'paid' where id = $1", [BATH]))).rejects.toThrow(/still has \$750\.00 owing/);
    });
    // With nothing billed (an old job, say) it can still be closed by hand.
    await as("reviewer", async (tx) => {
      await tx.query("update tickets set stage = 'paid' where id = $1", [BATH]);
      expect(await stageOf(tx)).toBe("paid");
    });
  });
});

describe("review requests", () => {
  const log = (tx: Transaction, who: Who, extra: Record<string, unknown> = {}) =>
    tx.query("insert into review_requests (ticket_id, to_email, subject, body, auto, sent_by) values ($1, $2, $3, $4, $5, $6)", [
      BATH,
      extra.to ?? "dana@example.com",
      "Thank you from Joebros",
      "Would you leave us a review?",
      extra.auto ?? true,
      USERS[who],
    ]);

  it("logs a request for a paid job and puts it on the timeline", async () => {
    await setStage("paid");
    await as("reviewer", async (tx) => {
      await log(tx, "reviewer");
      const ev = await tx.query<{ type: string; auto: string; to: string }>(
        "select data ->> 'type' as type, data ->> 'auto' as auto, data ->> 'to' as to from ticket_events where ticket_id = $1 and kind = 'email' order by created_at desc limit 1",
        [BATH],
      );
      expect(ev.rows[0]).toEqual({ type: "review_request", auto: "true", to: "dana@example.com" });
      await expect(refused(tx, () => log(tx, "reviewer", { to: "not an email" }))).rejects.toThrow(/review_requests_to_shape/);
    });
  });

  it("only for paid jobs, only by billing roles, and techs can't read it", async () => {
    await setStage("invoicing");
    await as("reviewer", async (tx) => {
      await expect(refused(tx, () => log(tx, "reviewer"))).rejects.toThrow(/row-level security/);
    });
    await setStage("paid");
    await as("sales", async (tx) => {
      await expect(refused(tx, () => log(tx, "sales"))).rejects.toThrow(/row-level security/);
    });
    await db.query("insert into review_requests (ticket_id, to_email, subject, body, sent_by) values ($1, 'dana@example.com', 'Thanks', 'Body', $2)", [BATH, USERS.admin]);
    expect((await as("sales", (tx) => tx.query("select id from review_requests"))).rows.length).toBeGreaterThan(0);
    expect((await as("technician", (tx) => tx.query("select id from review_requests"))).rows).toHaveLength(0);
  });

  it("keeps the review link and the auto switch in company settings", async () => {
    await as("admin", async (tx) => {
      await tx.query("update company_settings set google_review_url = 'https://g.page/r/abc123/review', review_request_auto = false");
      await expect(refused(tx, () => tx.query("update company_settings set google_review_url = 'not a link'"))).rejects.toThrow(/company_settings_google_review_url/);
    });
    const t = await db.query<{ kind: string }>("select kind from email_templates where kind = 'review_request' and is_default");
    expect(t.rows).toHaveLength(1);
  });
});

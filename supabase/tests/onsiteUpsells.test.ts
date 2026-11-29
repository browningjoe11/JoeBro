// @vitest-environment node
// Checks M2's onsite upsells: who adds them, that only the customer's signed approval approves them,
// that approved work is locked, and that the approval adds to the ticket's value and timeline.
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

const ROSA = "00000000-0000-4000-f100-000000000004"; // remodel crew, booked on the bathroom job
const BATH = "00000000-0000-4000-c000-000000000003";
const OTHER = "00000000-0000-4000-c000-000000000001";
const CARPENTER = "00000000-0000-4000-e000-000000000001";
const SIGNATURE = "data:image/png;base64," + "iVBORw0KGgo".repeat(40);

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
  await db.query("update technicians set profile_id = $1 where id = $2", [USERS.technician, ROSA]);
  await db.query("update tickets set stage = 'scheduled', estimated_value = 1000 where id = $1", [BATH]);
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

const add = (tx: Transaction, ticket: string, name = "Replace rotted subfloor", amount = 150, qty = 2) =>
  tx
    .query<{ id: string }>(
      `insert into ticket_upsells (ticket_id, price_item_id, section, line, name, unit, quantity, amount)
       values ($1, $2, 'labor', $3, $4, 'hr', $5, $6) returning id`,
      [ticket, CARPENTER, JSON.stringify({ id: "l1", name, unit: "hr", quantity: qty, rate: 75 }), name, qty, amount],
    )
    .then((r) => r.rows[0].id);
const approve = (tx: Transaction, ticket: string, ids: string[], name = "Pat Lee", sig = SIGNATURE) =>
  tx.query<{ r: { total: number; fingerprint: string } }>("select approve_upsells($1, $2, $3, $4, 'iPhone Safari') as r", [ticket, ids, name, sig]).then((r) => r.rows[0].r);
const ticket = (tx: Transaction, id = BATH) =>
  tx.query<{ estimated_value: string; upsell_total: string }>("select estimated_value, upsell_total from tickets where id = $1", [id]).then((r) => r.rows[0]);

describe("adding upsells", () => {
  it("lets a tech add work on their crew's job, but not on other jobs", async () => {
    await as("technician", async (tx) => {
      expect(await add(tx, BATH)).toBeTruthy();
      await expect(refused(tx, () => add(tx, OTHER))).rejects.toThrow(/row-level security/);
    });
  });

  it("lets the tech pick from the price book", async () => {
    const n = await as("technician", (tx) => tx.query("select id from price_items").then((r) => r.rows.length));
    expect(n).toBeGreaterThan(0);
  });

  it("keeps a newcomer out", async () => {
    await as("newcomer", async (tx) => {
      await expect(refused(tx, () => add(tx, BATH))).rejects.toThrow(/row-level security/);
    });
  });

  it("starts every upsell as proposed and refuses to approve one directly", async () => {
    await as("admin", async (tx) => {
      await expect(refused(tx, () => 
        tx.query(
          "insert into ticket_upsells (ticket_id, section, line, name, quantity, amount, status) values ($1, 'adders', '{}', 'Haul away', 1, 50, 'approved')",
          [BATH],
        ),
      )).rejects.toThrow(/start as proposed/);
      const id = await add(tx, BATH);
      await expect(refused(tx, () => tx.query("update ticket_upsells set status = 'approved' where id = $1", [id]))).rejects.toThrow();
      // Proposed work can still change or go.
      expect((await tx.query("update ticket_upsells set quantity = 3, amount = 225 where id = $1", [id])).affectedRows).toBe(1);
      expect((await tx.query("update ticket_upsells set status = 'declined' where id = $1", [id])).affectedRows).toBe(1);
      expect((await tx.query("delete from ticket_upsells where id = $1", [id])).affectedRows).toBe(1);
    });
  });

  it("checks the numbers", async () => {
    await as("admin", async (tx) => {
      await expect(refused(tx, () => add(tx, BATH, "x", -1))).rejects.toThrow(/ticket_upsells_amount_range/);
      await expect(refused(tx, () => add(tx, BATH, "x", 10, 0))).rejects.toThrow(/ticket_upsells_quantity_positive/);
    });
  });
});

describe("the customer's approval", () => {
  it("approves the work with a signature, adds it to the ticket and the timeline, and locks it", async () => {
    await as("technician", async (tx) => {
      const a = await add(tx, BATH, "Replace rotted subfloor", 150);
      const b = await add(tx, BATH, "New shutoff valve", 85.5, 1);
      const r = await approve(tx, BATH, [a, b], "  Pat   Lee ");
      expect(Number(r.total)).toBe(235.5);
      expect(r.fingerprint).toMatch(/^[0-9a-f]{64}$/);

      expect(await ticket(tx)).toEqual({ estimated_value: "1235.50", upsell_total: "235.50" });
      const rec = await tx.query<{ signer_name: string; items: unknown[]; taken_by: string; total: string }>("select signer_name, items, taken_by, total from upsell_approvals");
      expect(rec.rows[0]).toMatchObject({ signer_name: "Pat Lee", taken_by: USERS.technician, total: "235.50" });
      expect(rec.rows[0].items).toHaveLength(2);

      const ev = await tx.query<{ kind: string; data: { signer: string; total: number } }>("select kind, data from ticket_events where ticket_id = $1 and kind = 'upsell'", [BATH]);
      expect(ev.rows).toHaveLength(1);
      expect(ev.rows[0].data).toMatchObject({ signer: "Pat Lee", total: 235.5 });

      const st = await tx.query<{ status: string }>("select status from ticket_upsells where id = any($1)", [[a, b]]);
      expect(st.rows.map((x) => x.status)).toEqual(["approved", "approved"]);
      await expect(refused(tx, () => tx.query("update ticket_upsells set amount = 1 where id = $1", [a]))).rejects.toThrow(/can't be changed/);
      await expect(refused(tx, () => tx.query("delete from ticket_upsells where id = $1", [a]))).rejects.toThrow(/can't be removed/);
      await expect(refused(tx, () => tx.query("update upsell_approvals set total = 1"))).rejects.toThrow(/permission denied/);
      // The same work can't be approved twice.
      await expect(refused(tx, () => approve(tx, BATH, [a]))).rejects.toThrow(/already approved/);
    });
  });

  it("needs a name and a drawn signature", async () => {
    await as("technician", async (tx) => {
      const a = await add(tx, BATH);
      await expect(refused(tx, () => approve(tx, BATH, [a], "P"))).rejects.toThrow(/full name/);
      await expect(refused(tx, () => approve(tx, BATH, [a], "Pat Lee", "data:image/png;base64,xx"))).rejects.toThrow(/signature/);
      await expect(refused(tx, () => approve(tx, BATH, []))).rejects.toThrow(/Pick the work/);
    });
  });

  it("only approves work on that ticket, while the job is scheduled or onsite", async () => {
    await as("admin", async (tx) => {
      const a = await add(tx, BATH);
      await expect(refused(tx, () => approve(tx, OTHER, [a]))).rejects.toThrow();
      await tx.query("update tickets set stage = 'onsite' where id = $1", [BATH]);
      await tx.query("update tickets set stage = 'review' where id = $1", [BATH]);
      await expect(refused(tx, () => approve(tx, BATH, [a]))).rejects.toThrow(/scheduled or onsite/);
    });
  });

  it("won't let a tech approve on a job that isn't theirs", async () => {
    const id = await as("admin", async (tx) => {
      await tx.query("update tickets set stage = 'signed' where id = $1", [OTHER]);
      return add(tx, OTHER);
    });
    expect(id).toBeTruthy();
    await as("technician", async (tx) => {
      await expect(refused(tx, () => approve(tx, OTHER, [id]))).rejects.toThrow(/can't add work/);
    });
  });

  it("keeps approved upsells on top when a new estimate version is saved", async () => {
    await as("admin", async (tx) => {
      const a = await add(tx, BATH, "Extra outlet", 200, 1);
      await approve(tx, BATH, [a]);
      const est = await tx.query<{ id: string }>("insert into estimates (ticket_id, title, total) values ($1, 'Bath', 5000) returning id", [BATH]);
      await tx.query("insert into estimate_versions (estimate_id, version, title, lines, total) values ($1, 0, 'Bath', '{}'::jsonb, 5000)", [est.rows[0].id]);
      expect(await ticket(tx)).toEqual({ estimated_value: "5200.00", upsell_total: "200.00" });
    });
  });

  it("lets everyone who sees the ticket see its upsells and approvals", async () => {
    await db.transaction(async (tx) => {
      await tx.exec("set local role authenticated");
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS.technician]);
      const a = await add(tx, BATH);
      await approve(tx, BATH, [a]);
      for (const who of ["admin", "operations", "sales", "reviewer", "technician"] as const) {
        await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS[who]]);
        expect((await tx.query("select 1 from upsell_approvals")).rows, who).toHaveLength(1);
        expect((await tx.query("select 1 from ticket_upsells")).rows, who).toHaveLength(1);
      }
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS.newcomer]);
      expect((await tx.query("select 1 from upsell_approvals")).rows).toHaveLength(0);
      await tx.rollback();
    });
  });

  it("removes upsells and approvals with the ticket", async () => {
    await db.transaction(async (tx) => {
      await tx.exec("set local role authenticated");
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS.admin]);
      const a = await add(tx, BATH);
      await approve(tx, BATH, [a]);
      await tx.exec("reset role");
      await tx.query("delete from tickets where id = $1", [BATH]);
      expect((await tx.query("select 1 from ticket_upsells")).rows).toHaveLength(0);
      expect((await tx.query("select 1 from upsell_approvals")).rows).toHaveLength(0);
      await tx.rollback();
    });
  });
});

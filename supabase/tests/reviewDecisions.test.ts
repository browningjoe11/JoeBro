// @vitest-environment node
// Checks R1: review_job approves (Review -> Invoicing) or sends back (Review -> Onsite) with notes the tech can read.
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

const complete = (tx: Transaction, notes = "Done.") =>
  tx.query("select complete_job($1, $2, $3)", [BATH, [], notes]);
const review = (tx: Transaction, decision: string, notes = "", checked: string[] = []) =>
  tx.query("select review_job($1, $2, $3, $4)", [BATH, decision, notes, checked]);
const stage = (tx: Transaction) => tx.query<{ stage: string }>("select stage from tickets where id = $1", [BATH]).then((r) => r.rows[0].stage);
const become = (tx: Transaction, who: Who) => tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS[who]]);

describe("review_job", () => {
  it("sends a job back with notes the tech reads, then approves the redo for invoicing", async () => {
    await as("technician", async (tx) => {
      await complete(tx);
      expect(await stage(tx)).toBe("review");
      await expect(refused(tx, () => review(tx, "approved"))).rejects.toThrow(/role can't/);

      await become(tx, "reviewer");
      await expect(refused(tx, () => review(tx, "sent_back", "  "))).rejects.toThrow(/what to fix/);
      await review(tx, "sent_back", "Caulk the tub edge.", ["adders:add1"]);
      expect(await stage(tx)).toBe("onsite");

      await become(tx, "technician");
      const seen = await tx.query<{ decision: string; notes: string; checked: string[] }>("select decision, notes, checked from review_decisions where ticket_id = $1", [BATH]);
      expect(seen.rows).toEqual([{ decision: "sent_back", notes: "Caulk the tub edge.", checked: ["adders:add1"] }]);
      await complete(tx, "Caulked.");
      expect(await stage(tx)).toBe("review");

      await become(tx, "reviewer");
      await review(tx, "approved");
      expect(await stage(tx)).toBe("invoicing");
      await expect(refused(tx, () => review(tx, "approved"))).rejects.toThrow(/Only a job in Review/);
      const ev = await tx.query<{ n: number }>("select count(*)::int as n from ticket_events where ticket_id = $1 and kind = 'reviewed'", [BATH]);
      expect(ev.rows[0].n).toBe(2);
    });
  });

  it("can't be written directly", async () => {
    await as("admin", async (tx) => {
      await expect(refused(tx, () => tx.query("insert into review_decisions (ticket_id, decision) values ($1, 'approved')", [BATH]))).rejects.toThrow(/permission denied/);
    });
  });
});

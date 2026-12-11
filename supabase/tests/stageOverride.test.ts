// @vitest-environment node
// Checks the direct status change: any active user who can see a ticket can put it in any stage with admin_set_stage, and the normal rules still hold outside it.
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


const stageOf = (tx: Transaction) => tx.query<{ stage: string }>("select stage from tickets where id = $1", [BATH]).then((r) => r.rows[0].stage);
const override = (tx: Transaction, target: string, reason: string | null = null) =>
  tx.query("select admin_set_stage($1, $2::ticket_stage, $3)", [BATH, target, reason]);

describe("direct status change", () => {
  it("lets an admin jump to any stage and logs it with the reason", async () => {
    await setStage("lead");
    await as("admin", async (tx) => {
      await override(tx, "scheduled", "Booked by phone before the app");
      expect(await stageOf(tx)).toBe("scheduled");
      const ev = await tx.query<{ from_stage: string; to_stage: string; actor_id: string; data: { override?: boolean; reason?: string } }>(
        "select from_stage, to_stage, actor_id, data from ticket_events where ticket_id = $1 and kind = 'stage_changed' order by created_at desc, id desc limit 1",
        [BATH],
      );
      expect(ev.rows[0]).toMatchObject({ from_stage: "lead", to_stage: "scheduled", actor_id: USERS.admin, data: { override: true, reason: "Booked by phone before the app" } });
    });
  });

  it("skips the completion report and nothing-owing checks", async () => {
    await setStage("onsite");
    await as("admin", async (tx) => {
      await override(tx, "review");
      expect(await stageOf(tx)).toBe("review");
      await override(tx, "invoicing");
      await tx.query(
        "insert into invoices (ticket_id, estimate_id, estimate_version, title, lines, due_on, total, created_by) values ($1, $2, 1, 'Bathroom refresh', $3, current_date + 14, 1000, $4)",
        [BATH, estimateId, JSON.stringify({ estimate: JSON.parse(LINES(1000)), onsite: { labor: [], materials: [], adders: [], multipliers: [] } }), USERS.admin],
      );
      await override(tx, "paid");
      expect(await stageOf(tx)).toBe("paid");
      const ev = await tx.query<{ data: Record<string, unknown> }>(
        "select data from ticket_events where ticket_id = $1 and kind = 'stage_changed' and to_stage = 'review'",
        [BATH],
      );
      expect(ev.rows[0].data).toEqual({ override: true });
    });
  });

  it("uses the reason as the lost reason and clears it on the way back", async () => {
    await setStage("estimate_sent");
    await as("admin", async (tx) => {
      await expect(refused(tx, () => override(tx, "lost"))).rejects.toThrow(/Say why/);
      await override(tx, "lost", "Went with another contractor");
      const lost = await tx.query<{ stage: string; lost_reason: string }>("select stage, lost_reason from tickets where id = $1", [BATH]);
      expect(lost.rows[0]).toEqual({ stage: "lost", lost_reason: "Went with another contractor" });
      await override(tx, "scheduling");
      const back = await tx.query<{ stage: string; lost_reason: string | null }>("select stage, lost_reason from tickets where id = $1", [BATH]);
      expect(back.rows[0]).toEqual({ stage: "scheduling", lost_reason: null });
    });
  });

  it("refuses a move to the stage the ticket is already in", async () => {
    await setStage("signed");
    await as("admin", async (tx) => {
      await expect(override(tx, "signed")).rejects.toThrow(/already/);
    });
  });

  it("lets every active role change a ticket it can see", async () => {
    await setStage("onsite");
    for (const who of ["sales", "operations", "reviewer"] as const) {
      await as(who, async (tx) => {
        await override(tx, "review");
        expect(await stageOf(tx)).toBe("review");
      });
    }
  });

  it("refuses inactive accounts and tickets the person can't see", async () => {
    await setStage("onsite");
    await as("newcomer", async (tx) => {
      await expect(override(tx, "review")).rejects.toThrow(/active account/);
    });
    // The bathroom job isn't assigned to or booked for the tech's crew.
    await as("technician", async (tx) => {
      await expect(override(tx, "review")).rejects.toThrow(/no longer exists/);
    });
  });

  it("leaves the normal move rules in place for plain updates, even for admins", async () => {
    await setStage("lead");
    await as("admin", async (tx) => {
      await expect(tx.query("update tickets set stage = 'paid' where id = $1", [BATH])).rejects.toThrow(/cannot move from lead to paid/);
    });
    await as("admin", async (tx) => {
      await override(tx, "onsite");
      // The switch is off again once admin_set_stage returns.
      await expect(tx.query("update tickets set stage = 'review' where id = $1", [BATH])).rejects.toThrow(/completion report/);
    });
  });

  it("walks Signed -> Materials -> Scheduling with the normal moves", async () => {
    await setStage("signed");
    for (const who of ["sales", "operations"] as const) {
      await as(who, async (tx) => {
        await tx.query("update tickets set stage = 'materials' where id = $1", [BATH]);
        expect(await stageOf(tx)).toBe("materials");
        if (who === "operations") {
          await tx.query("update tickets set stage = 'scheduling' where id = $1", [BATH]);
          expect(await stageOf(tx)).toBe("scheduling");
        }
      });
    }
  });
});

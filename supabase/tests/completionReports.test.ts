// @vitest-environment node
// Checks M4's completion reports: the scope checklist comes from the estimate and approved upsells
// (no prices), only complete_job writes a report, it moves the job to Review, and Onsite -> Review needs one.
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

const LINES = {
  labor: [{ id: "lab1", name: "Demo old tile", unit: "hr", quantity: 6, rate: 75 }],
  materials: [{ id: "mat1", name: "Porcelain tile", unit: "sq ft", quantity: 42.5, unitCost: 4, markupPct: 30 }],
  adders: [{ id: "add1", name: "Haul away", unit: "job", quantity: 1, price: 150 }],
  multipliers: [],
};
type Scope = { source: string; notes: string; items: { key: string; text: string; detail: string; source: string }[] };
const scope = (tx: Transaction, id = BATH) => tx.query<{ s: Scope }>("select job_scope($1) as s", [id]).then((r) => r.rows[0].s);
const complete = (tx: Transaction, done: string[], notes = "", id = BATH) =>
  tx.query<{ r: { id: string; number: number } }>("select complete_job($1, $2, $3) as r", [id, done, notes]).then((r) => r.rows[0].r);
const stage = (tx: Transaction, id = BATH) => tx.query<{ stage: string }>("select stage from tickets where id = $1", [id]).then((r) => r.rows[0].stage);

beforeAll(async () => {
  await db.query("insert into estimates (ticket_id, title, lines, notes) values ($1, 'Bathroom refresh', $2, 'Retile the floor.')", [BATH, JSON.stringify(LINES)]);
});

describe("the scope checklist", () => {
  it("lists the estimate lines with quantities and no prices, readable by the crew's tech", async () => {
    const s = await as("technician", (tx) => scope(tx));
    expect(s.source).toBe("Bathroom refresh, draft");
    expect(s.notes).toBe("Retile the floor.");
    expect(s.items.map((i) => [i.key, i.text, i.detail])).toEqual([
      ["labor:lab1", "Demo old tile", "6 hr"],
      ["materials:mat1", "Porcelain tile", "42.5 sq ft"],
      ["adders:add1", "Haul away", "1 job"],
    ]);
    expect(JSON.stringify(s)).not.toMatch(/rate|unitCost|price|75/);
  });

  it("adds approved upsells and keeps other people out", async () => {
    await as("technician", async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `insert into ticket_upsells (ticket_id, section, line, name, unit, quantity, amount) values ($1, 'labor', '{}', 'Fix subfloor', 'hr', 2, 150) returning id`,
        [BATH],
      );
      await tx.query("select approve_upsells($1, $2, 'Pat Lee', $3, 'test')", [BATH, [rows[0].id], SIGNATURE]);
      const s = await scope(tx);
      expect(s.items.at(-1)).toMatchObject({ key: `upsell:${rows[0].id}`, text: "Fix subfloor", detail: "2 hr", source: "upsell" });
      await expect(refused(tx, () => scope(tx, OTHER))).rejects.toThrow(/can't open/);
    });
    await as("newcomer", async (tx) => {
      await expect(refused(tx, () => scope(tx))).rejects.toThrow(/can't open/);
    });
  });
});

describe("completing a job", () => {
  it("writes the report, snapshots photos and moves a scheduled job through Onsite to Review", async () => {
    await as("technician", async (tx) => {
      await tx.query("insert into ticket_photos (ticket_id, tag, path, thumb_path) values ($1, 'before', $2, $3), ($1, 'after', $4, $5)", [
        BATH, `${BATH}/a.jpg`, `${BATH}/a-t.jpg`, `${BATH}/b.jpg`, `${BATH}/b-t.jpg`,
      ]);
      const r = await complete(tx, ["labor:lab1", "materials:mat1", "adders:add1"], "All done, swept up.");
      expect(r.number).toBe(1);
      expect(await stage(tx)).toBe("review");
      const { rows } = await tx.query<{ scope: { key: string; done: boolean }[]; photos: unknown[]; notes: string; source: string; completed_by: string }>(
        "select scope, photos, notes, source, completed_by from completion_reports where id = $1",
        [r.id],
      );
      expect(rows[0].scope.map((i) => i.done)).toEqual([true, true, true]);
      expect(rows[0].photos).toHaveLength(2);
      expect(rows[0].notes).toBe("All done, swept up.");
      expect(rows[0].completed_by).toBe(USERS.technician);
      const ev = await tx.query<{ data: { done: number; total: number; before: number; after: number } }>(
        "select data from ticket_events where ticket_id = $1 and kind = 'completed'",
        [BATH],
      );
      expect(ev.rows[0].data).toMatchObject({ done: 3, total: 3, before: 1, after: 1 });
    });
  });

  it("needs notes when items are left undone, and refuses keys that aren't in the scope", async () => {
    await as("technician", async (tx) => {
      await expect(refused(tx, () => complete(tx, ["labor:lab1"]))).rejects.toThrow(/why some scope items/);
      await expect(refused(tx, () => complete(tx, ["labor:nope"], "x"))).rejects.toThrow(/scope changed/);
      const r = await complete(tx, ["labor:lab1"], "Tile on back order.");
      const { rows } = await tx.query<{ scope: { done: boolean }[] }>("select scope from completion_reports where id = $1", [r.id]);
      expect(rows[0].scope.map((i) => i.done)).toEqual([true, false, false]);
    });
  });

  it("numbers a second report after a send-back", async () => {
    await as("admin", async (tx) => {
      await complete(tx, [], "Done.");
      await tx.query("update tickets set stage = 'onsite' where id = $1", [BATH]);
      expect((await complete(tx, [], "Fixed the grout.")).number).toBe(2);
    });
  });

  it("refuses roles and stages that can't complete, and direct writes", async () => {
    await as("sales", async (tx) => {
      await expect(refused(tx, () => complete(tx, [], "x"))).rejects.toThrow();
    });
    await as("admin", async (tx) => {
      await expect(refused(tx, () => complete(tx, [], "x", OTHER))).rejects.toThrow(/scheduled or onsite/);
      await expect(refused(tx, () => tx.query("insert into completion_reports (ticket_id, number, scope) values ($1, 9, '[]')", [BATH]))).rejects.toThrow(/permission denied/);
    });
  });

  it("won't move Onsite to Review without a report", async () => {
    await as("admin", async (tx) => {
      await tx.query("update tickets set stage = 'onsite' where id = $1", [BATH]);
      await expect(refused(tx, () => tx.query("update tickets set stage = 'review' where id = $1", [BATH]))).rejects.toThrow(/completion report/);
    });
  });
});

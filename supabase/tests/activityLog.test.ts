// @vitest-environment node
// Checks L3: logged customer contacts, and the timeline entries for estimate versions, calendar bookings and photos.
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
} as const;
type Who = keyof typeof USERS;

const DECK = "00000000-0000-4000-c000-000000000001";
const BATH = "00000000-0000-4000-c000-000000000003";

const STORAGE = `
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id), name text, owner uuid default auth.uid());
  alter table storage.objects enable row level security;
  grant usage on schema storage to authenticated;
  grant select, insert, update, delete on storage.objects to authenticated;
`;

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(read("tests/supabase-shim.sql"));
  await db.exec(STORAGE);
  for (const file of readdirSync(join(dir, "migrations")).sort()) await db.exec(read(join("migrations", file)));
  await db.exec(read("seed.sql"));
  for (const [who, id] of Object.entries(USERS)) {
    await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${who}@example.com`]);
  }
  for (const role of ["sales", "operations", "technician", "reviewer"] as const) {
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

type Ev = { kind: string; actor_id: string | null; data: Record<string, unknown> };
const latest = (tx: Transaction, ticket: string, kind: string) =>
  tx.query<Ev>("select kind, actor_id, data from ticket_events where ticket_id = $1 and kind = $2 order by created_at desc, id", [ticket, kind]).then((r) => r.rows);

const logContact = (tx: Transaction, who: Who, ticket: string, data: Record<string, unknown>) =>
  tx.query("insert into ticket_events (ticket_id, actor_id, kind, data) values ($1, $2, 'contact', $3)", [ticket, USERS[who], JSON.stringify(data)]);

describe("logging a customer contact", () => {
  it("records how, which way, what was said and who logged it", async () => {
    const rows = await as("sales", async (tx) => {
      await logContact(tx, "sales", DECK, { method: "call", direction: "outgoing", summary: "Left a voicemail about the estimate.", at: "2026-11-30T14:00:00Z" });
      return latest(tx, DECK, "contact");
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_id).toBe(USERS.sales);
    expect(rows[0].data).toMatchObject({ method: "call", direction: "outgoing", at: "2026-11-30T14:00:00Z" });
  });

  it("refuses a contact with no summary or an unknown method", async () => {
    await expect(as("sales", (tx) => logContact(tx, "sales", DECK, { method: "call", direction: "outgoing", summary: "  " }))).rejects.toThrow(/ticket_events_contact_shape/);
    await expect(as("sales", (tx) => logContact(tx, "sales", DECK, { method: "fax", direction: "outgoing", summary: "Sent" }))).rejects.toThrow(/ticket_events_contact_shape/);
  });

  it("only lets people log as themselves, on tickets they can see", async () => {
    await expect(as("sales", (tx) => logContact(tx, "admin", DECK, { method: "text", direction: "incoming", summary: "Hi" }))).rejects.toThrow(/row-level security/);
    // The technician isn't booked on the deck job, so can't see it.
    await expect(as("technician", (tx) => logContact(tx, "technician", DECK, { method: "text", direction: "incoming", summary: "Hi" }))).rejects.toThrow(/row-level security/);
  });

  it("still keeps every other kind of entry out of app inserts", async () => {
    await expect(
      as("admin", (tx) => tx.query("insert into ticket_events (ticket_id, actor_id, kind, data) values ($1, $2, 'booking', '{}')", [DECK, USERS.admin])),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("automatic entries", () => {
  it("logs a saved estimate version with who saved it", async () => {
    const rows = await as("sales", async (tx) => {
      const est = await tx.query<{ id: string }>(
        "insert into estimates (ticket_id, title, lines, total) values ($1, 'Deck rebuild', '{\"labor\":[],\"materials\":[],\"adders\":[],\"multipliers\":[]}', 0) returning id",
        [DECK],
      );
      await tx.query("insert into estimate_versions (estimate_id, title, lines, total, label, created_by) values ($1, 'Deck rebuild', '{}', 12480, 'Composite boards', $2)", [
        est.rows[0].id,
        USERS.sales,
      ]);
      return latest(tx, DECK, "estimate");
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_id).toBe(USERS.sales);
    expect(rows[0].data).toMatchObject({ action: "version_saved", estimate: "Deck rebuild", version: 1, total: 12480, label: "Composite boards" });
  });

  it("logs bookings made, moved, confirmed and removed, but not route optimizing", async () => {
    const actions = await as("operations", async (tx) => {
      const ev = await tx.query<{ id: string }>(
        "insert into calendar_events (kind, status, title, starts_at, ends_at, ticket_id) values ('job', 'tentative', 'Deck rebuild', '2026-12-07 13:00Z', '2026-12-07 21:00Z', $1) returning id",
        [DECK],
      );
      const id = ev.rows[0].id;
      await tx.query("update calendar_events set starts_at = '2026-12-08 13:00Z', ends_at = '2026-12-08 21:00Z' where id = $1", [id]);
      await tx.query("update calendar_events set starts_at = '2026-12-08 14:00Z', ends_at = '2026-12-08 22:00Z', route_order = 1 where id = $1", [id]);
      await tx.query("update calendar_events set notes = 'Bring the long ladder' where id = $1", [id]);
      await tx.query("update calendar_events set status = 'confirmed' where id = $1", [id]);
      await tx.query("delete from calendar_events where id = $1", [id]);
      const rows = await latest(tx, DECK, "booking");
      expect(rows.every((r) => r.actor_id === USERS.operations)).toBe(true);
      const moved = rows.find((r) => r.data.action === "moved");
      expect(moved?.data).toMatchObject({ event_kind: "job", title: "Deck rebuild" });
      expect(moved?.data.from_start).toBeTruthy();
      return rows.map((r) => r.data.action).sort();
    });
    expect(actions).toEqual(["booked", "confirmed", "moved", "removed"]);
  });

  it("logs photos added and removed", async () => {
    const PHOTO = "20000000-0000-4000-8000-0000000000bb";
    const rows = await as("admin", async (tx) => {
      await tx.query("insert into ticket_photos (id, ticket_id, tag, caption, path, thumb_path) values ($1, $2, 'before', 'Old vanity', $3, $4)", [
        PHOTO,
        BATH,
        `${BATH}/${PHOTO}.jpg`,
        `${BATH}/${PHOTO}-thumb.jpg`,
      ]);
      await tx.query("delete from ticket_photos where id = $1", [PHOTO]);
      return latest(tx, BATH, "photo");
    });
    expect(rows.map((r) => r.data.action).sort()).toEqual(["added", "removed"]);
    expect(rows[0].data).toMatchObject({ tag: "before", caption: "Old vanity" });
    expect(rows.every((r) => r.actor_id === USERS.admin)).toBe(true);
  });

  it("still lets an admin delete a ticket that has bookings and photos", async () => {
    const left = await as("admin", async (tx) => {
      const PHOTO = "20000000-0000-4000-8000-0000000000cc";
      await tx.query("insert into ticket_photos (id, ticket_id, tag, path, thumb_path) values ($1, $2, 'after', $3, $4)", [PHOTO, BATH, `${BATH}/${PHOTO}.jpg`, `${BATH}/${PHOTO}-t.jpg`]);
      await tx.query(
        "insert into calendar_events (kind, title, starts_at, ends_at, ticket_id) values ('job', 'Bath', '2026-12-09 13:00Z', '2026-12-09 21:00Z', $1)",
        [BATH],
      );
      await tx.query("delete from tickets where id = $1", [BATH]);
      return tx.query<{ n: number }>("select count(*)::int as n from ticket_events where ticket_id = $1", [BATH]).then((r) => r.rows[0].n);
    });
    expect(left).toBe(0);
  });
});

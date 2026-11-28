// @vitest-environment node
// Checks the O4 route columns on calendar_events and the rule that a booking
// moved by hand out of its arrival window (or to another crew) loses its route.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(__dirname, "..");
const read = (p: string) => readFileSync(join(dir, p), "utf8");
const EV = "00000000-0000-4000-c000-000000000099";
const CREW = "00000000-0000-4000-f000-000000000003";
const OTHER_CREW = "00000000-0000-4000-f000-000000000001";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(read("tests/supabase-shim.sql"));
  for (const file of readdirSync(join(dir, "migrations")).sort()) await db.exec(read(join("migrations", file)));
  await db.exec(read("seed.sql"));
  await db.query(
    `insert into calendar_events (id, kind, status, title, starts_at, ends_at, crew_id, route_order, drive_minutes, arrival_start, arrival_end)
     values ($1, 'job', 'tentative', 'Deck', '2026-12-01 13:25:00+00', '2026-12-01 17:00:00+00', $2, 1, 25, '2026-12-01 13:00:00+00', '2026-12-01 15:00:00+00')`,
    [EV, CREW],
  );
}, 30_000);

afterAll(async () => {
  await db.close();
});

type Route = { route_order: number | null; drive_minutes: number | null; window: boolean };
async function route(): Promise<Route> {
  const { rows } = await db.query<Route>("select route_order, drive_minutes, arrival_start is not null as window from calendar_events where id = $1", [EV]);
  return rows[0];
}

describe("booking route details", () => {
  it("keeps the route when the booking moves inside its window or is otherwise edited", async () => {
    await db.query("update calendar_events set notes = 'Bring the saw' where id = $1", [EV]);
    expect(await route()).toEqual({ route_order: 1, drive_minutes: 25, window: true });
    await db.query("update calendar_events set starts_at = '2026-12-01 14:00:00+00' where id = $1", [EV]);
    expect(await route()).toEqual({ route_order: 1, drive_minutes: 25, window: true });
  });

  it("clears the route when the booking is moved out of its window", async () => {
    await db.query("update calendar_events set starts_at = '2026-12-02 13:00:00+00', ends_at = '2026-12-02 17:00:00+00' where id = $1", [EV]);
    expect(await route()).toEqual({ route_order: null, drive_minutes: null, window: false });
  });

  it("keeps a new route sent with the new time, and clears it when the crew changes", async () => {
    await db.query(
      "update calendar_events set starts_at = '2026-12-02 15:10:00+00', route_order = 2, drive_minutes = 40, arrival_start = '2026-12-02 15:00:00+00', arrival_end = '2026-12-02 18:00:00+00' where id = $1",
      [EV],
    );
    expect(await route()).toEqual({ route_order: 2, drive_minutes: 40, window: true });
    await db.query("update calendar_events set crew_id = $2 where id = $1", [EV, OTHER_CREW]);
    expect(await route()).toEqual({ route_order: null, drive_minutes: null, window: false });
  });

  it("rejects a window that ends before it starts or a stop number below 1", async () => {
    await expect(
      db.query(
        "insert into calendar_events (kind, status, title, starts_at, ends_at, arrival_start, arrival_end) values ('job', 'tentative', 'Bad', '2026-12-02 15:00:00+00', '2026-12-02 16:00:00+00', '2026-12-02 15:00:00+00', '2026-12-02 14:00:00+00')",
      ),
    ).rejects.toThrow(/calendar_events_arrival_window_valid/);
    await expect(db.query("update calendar_events set route_order = 0 where id = $1", [EV])).rejects.toThrow(/calendar_events_route_order_positive/);
  });
});

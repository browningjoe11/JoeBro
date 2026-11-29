// @vitest-environment node
// Checks mail_accounts (each login's connected Gmail): people manage only their own, admins see who
// is connected but nobody reads the token directly, and the two lookup functions hand it only to
// the edge functions' callers it belongs to.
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
type Who = keyof typeof USERS | "anon";

const DECK = "00000000-0000-4000-c000-000000000001";
const SIGNATURE = "data:image/png;base64," + "iVBORw0KGgo".repeat(40);
const CIPHER = "v1:AAAAAAAAAAAAAAAA:c2VjcmV0LWNpcGhlcg==";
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
  await db.query("insert into estimate_versions (estimate_id, title, lines, total) values ($1, 'Deck rebuild', '{}'::jsonb, 1200)", [estimateId]);
  // Sales has connected a Gmail.
  await db.query("insert into mail_accounts (profile_id, email, token_cipher, scopes) values ($1, 'sales@gmail.com', $2, 'gmail.send')", [USERS.sales, CIPHER]);
}, 30_000);

afterAll(async () => {
  await db.close();
});

async function as<R>(who: Who, fn: (tx: Transaction) => Promise<R>, keep = false): Promise<R> {
  let result!: R;
  let failure: unknown;
  await db
    .transaction(async (tx) => {
      if (who === "anon") {
        await tx.exec("set local role anon");
      } else {
        await tx.exec("set local role authenticated");
        await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [USERS[who]]);
      }
      try {
        result = await fn(tx);
      } catch (e) {
        failure = e;
      }
      if (!keep || failure) await tx.rollback();
    })
    .catch(() => {});
  if (failure) throw failure;
  return result;
}

describe("mail_accounts", () => {
  it("people read their own row, admins see everyone's, without the token", async () => {
    const mine = await as("sales", async (tx) => (await tx.query("select profile_id, email, last_error from mail_accounts")).rows);
    expect(mine).toEqual([{ profile_id: USERS.sales, email: "sales@gmail.com", last_error: null }]);
    expect(await as("operations", async (tx) => (await tx.query("select profile_id from mail_accounts")).rows)).toEqual([]);
    expect(await as("admin", async (tx) => (await tx.query("select email from mail_accounts")).rows)).toEqual([{ email: "sales@gmail.com" }]);
    // Nobody reads the token column, not even the owner.
    await as("sales", (tx) => expect(tx.query("select token_cipher from mail_accounts")).rejects.toThrow(/permission denied/));
    await as("admin", (tx) => expect(tx.query("select token_cipher from mail_accounts")).rejects.toThrow(/permission denied/));
    await as("anon", (tx) => expect(tx.query("select email from mail_accounts")).rejects.toThrow(/permission denied/));
  });

  it("people connect and remove only their own mailbox", async () => {
    await as("operations", async (tx) => {
      await tx.query("insert into mail_accounts (profile_id, email, token_cipher) values ($1, 'ops@gmail.com', $2)", [USERS.operations, CIPHER]);
      expect((await tx.query("select email from mail_accounts")).rows).toEqual([{ email: "ops@gmail.com" }]);
    });
    await as("operations", (tx) => expect(tx.query("insert into mail_accounts (profile_id, email, token_cipher) values ($1, 'x@gmail.com', $2)", [USERS.admin, CIPHER])).rejects.toThrow(/row-level security/));
    await as("operations", async (tx) => {
      await tx.query("delete from mail_accounts where profile_id = $1", [USERS.sales]);
      await tx.query("update mail_accounts set email = 'stolen@gmail.com' where profile_id = $1", [USERS.sales]);
    });
    expect((await db.query("select email from mail_accounts where profile_id = $1", [USERS.sales])).rows).toEqual([{ email: "sales@gmail.com" }]);
    // Admins can remove anyone's (e.g. when someone leaves).
    await as("admin", async (tx) => {
      await tx.query("delete from mail_accounts where profile_id = $1", [USERS.sales]);
      expect((await tx.query("select count(*)::int as n from mail_accounts")).rows[0]).toEqual({ n: 0 });
    });
  });

  it("refuses a token that isn't encrypted", async () => {
    await as("operations", (tx) =>
      expect(tx.query("insert into mail_accounts (profile_id, email, token_cipher) values ($1, 'ops@gmail.com', '1//plain-refresh-token')", [USERS.operations])).rejects.toThrow(/cipher_shape/),
    );
  });

  it("my_mail_account() gives the caller only their own mailbox", async () => {
    const box = await as("sales", async (tx) => (await tx.query<{ m: unknown }>("select my_mail_account() as m")).rows[0].m);
    expect(box).toEqual({ email: "sales@gmail.com", tokenCipher: CIPHER, provider: "google" });
    expect(await as("admin", async (tx) => (await tx.query<{ m: unknown }>("select my_mail_account() as m")).rows[0].m)).toBeNull();
    await as("anon", (tx) => expect(tx.query("select my_mail_account()")).rejects.toThrow(/permission denied/));
  });

  it("signing_sender_mailbox() answers only for a link signed in the last 15 minutes", async () => {
    const token = await as(
      "sales",
      async (tx) =>
        (
          await tx.query<{ token: string }>(
            `insert into signing_requests (ticket_id, estimate_id, version, document, total, customer_email, created_by)
             values ($1, $2, 1, '{"title":"Deck rebuild","number":"1001-1"}'::jsonb, 1200, 'dana@example.com', $3) returning token`,
            [DECK, estimateId, USERS.sales],
          )
        ).rows[0].token,
      true,
    );
    const lookup = () => as("anon", async (tx) => (await tx.query<{ m: unknown }>("select signing_sender_mailbox($1) as m", [token])).rows[0].m);
    expect(await lookup()).toBeNull(); // not signed yet
    await as("anon", (tx) => tx.query("select sign_estimate($1, 'Dana Whitfield', $2, 'Test browser')", [token, SIGNATURE]), true);
    expect(await lookup()).toEqual({ email: "sales@gmail.com", tokenCipher: CIPHER, provider: "google" });
    expect(await as("anon", async (tx) => (await tx.query<{ m: unknown }>("select signing_sender_mailbox('short') as m")).rows[0].m)).toBeNull();
    await db.query("update signing_requests set signed_at = now() - interval '20 minutes' where token = $1", [token]);
    expect(await lookup()).toBeNull();
  });
});

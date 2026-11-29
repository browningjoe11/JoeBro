// @vitest-environment node
// Checks the S7 signing tables and functions: sales make a link, the customer signs with no login,
// the ticket moves to Operations, and the signed record and PDF are locked.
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

const DECK = "00000000-0000-4000-c000-000000000001"; // Estimate sent
const SIGNATURE = "data:image/png;base64," + "iVBORw0KGgo".repeat(40);
const PDF = Buffer.from("%PDF-1.4\n" + "x".repeat(400) + "\n%%EOF").toString("base64");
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
        await tx.query("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" })]);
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

const makeLink = (tx: Transaction, who: keyof typeof USERS, version = 1) =>
  tx.query<{ token: string; document_hash: string; status: string }>(
    `insert into signing_requests (ticket_id, estimate_id, version, document, total, customer_email, created_by)
     values ($1, $2, $3, '{"title":"Deck rebuild","number":"1001-1"}'::jsonb, 1200, 'dana@example.com', $4) returning token, document_hash, status`,
    [DECK, estimateId, version, USERS[who]],
  );
const sign = (tx: Transaction, token: string, name = "Dana Whitfield", sig = SIGNATURE) =>
  tx.query<{ r: Record<string, unknown> }>("select sign_estimate($1, $2, $3, 'Test browser') as r", [token, name, sig]).then((x) => x.rows[0].r);

describe("signing links", () => {
  it("sales and admins make links for a saved version; other roles and the public can't", async () => {
    await as("sales", async (tx) => {
      const r = await makeLink(tx, "sales");
      expect(r.rows[0].token).toMatch(/^[0-9a-f]{64}$/);
      expect(r.rows[0].document_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(r.rows[0].status).toBe("open");
    });
    await as("sales", (tx) => expect(makeLink(tx, "sales", 7)).rejects.toThrow(/row-level security/));
    await as("operations", (tx) => expect(makeLink(tx, "operations")).rejects.toThrow(/row-level security/));
    await as("anon", (tx) => expect(tx.query("select * from signing_requests")).rejects.toThrow(/permission denied/));
  });

  it("a new link replaces the open one for the same estimate", async () => {
    await as("admin", async (tx) => {
      await makeLink(tx, "admin");
      await makeLink(tx, "admin");
      const r = await tx.query<{ status: string }>("select status from signing_requests order by created_at, status");
      expect(r.rows.map((x) => x.status).sort()).toEqual(["open", "void"]);
    });
  });
});

describe("signing", () => {
  let token: string;
  beforeAll(async () => {
    token = await as("sales", async (tx) => (await makeLink(tx, "sales")).rows[0].token, true);
  });

  it("shows the customer the document with only the link, and nothing for a wrong link", async () => {
    await as("anon", async (tx) => {
      const r = await tx.query<{ r: Record<string, unknown> | null }>("select signing_request_for($1) as r", [token]);
      expect(r.rows[0].r).toMatchObject({ status: "open", document: { title: "Deck rebuild" } });
      const bad = await tx.query<{ r: unknown }>("select signing_request_for($1) as r", ["0".repeat(64)]);
      expect(bad.rows[0].r).toBeNull();
    });
  });

  it("refuses a missing name or signature", async () => {
    await as("anon", (tx) => expect(sign(tx, token, " ")).rejects.toThrow(/full name/));
    await as("anon", (tx) => expect(sign(tx, token, "Dana", "data:image/png;base64,xx")).rejects.toThrow(/signature/));
  });

  it("records name, time, IP and device, moves the ticket to Operations and logs it", async () => {
    await as(
      "anon",
      async (tx) => {
        const r = await sign(tx, token);
        expect(r).toMatchObject({ signerIp: "203.0.113.9", moved: true });
        expect(String(r.fingerprint)).toMatch(/^[0-9a-f]{64}$/);
      },
      true,
    );
    const row = await db.query<{ status: string; signer_name: string; signer_device: string; signed_at: string }>("select * from signing_requests where token = $1", [token]);
    expect(row.rows[0]).toMatchObject({ status: "signed", signer_name: "Dana Whitfield", signer_device: "Test browser" });
    const t = await db.query<{ stage: string }>("select stage from tickets where id = $1", [DECK]);
    expect(t.rows[0].stage).toBe("scheduling");
    const ev = await db.query<{ kind: string; to_stage: string | null; data: Record<string, unknown> }>(
      "select kind, to_stage, data from ticket_events where ticket_id = $1 and kind in ('signed', 'stage_changed') order by created_at, kind",
      [DECK],
    );
    expect(ev.rows.find((e) => e.kind === "signed")?.data).toMatchObject({ signer: "Dana Whitfield", version: 1, ip: "203.0.113.9" });
    expect(ev.rows.filter((e) => e.kind === "stage_changed").map((e) => e.to_stage)).toEqual(["signed", "scheduling"]);
  });

  it("can't be signed twice or changed through the API", async () => {
    await as("anon", (tx) => expect(sign(tx, token)).rejects.toThrow(/already been signed/));
    await as("admin", (tx) => expect(tx.query("update signing_requests set signer_name = 'X'")).rejects.toThrow(/permission denied/));
    await as("admin", (tx) => expect(tx.query("delete from signing_requests")).rejects.toThrow(/permission denied/));
  });

  it("locks the signed PDF once, and verifies it by its SHA-256", async () => {
    await as("anon", (tx) => expect(tx.query("select attach_signed_pdf($1, $2)", [token, Buffer.from("hello world, not a pdf at all".repeat(5)).toString("base64")])).rejects.toThrow(/not a PDF/));
    const sha = await as("anon", async (tx) => (await tx.query<{ s: string }>("select attach_signed_pdf($1, $2) as s", [token, PDF])).rows[0].s, true);
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    await as("anon", (tx) => expect(tx.query("select attach_signed_pdf($1, $2)", [token, PDF])).rejects.toThrow(/already locked/));
    await as("anon", async (tx) => {
      const ok = await tx.query<{ r: Record<string, unknown> | null }>("select verify_signed_pdf($1) as r", [sha]);
      expect(ok.rows[0].r).toMatchObject({ signerName: "Dana Whitfield", number: "1001-1" });
      const altered = await tx.query<{ r: unknown }>("select verify_signed_pdf($1) as r", ["f".repeat(64)]);
      expect(altered.rows[0].r).toBeNull();
      const back = await tx.query<{ b: string }>("select signed_pdf($1) as b", [token]);
      expect(back.rows[0].b.replace(/\s/g, "")).toBe(PDF);
    });
  });

  it("hands the signed copy to the email function only once", async () => {
    const first = await as("anon", async (tx) => (await tx.query<{ r: Record<string, unknown> | null }>("select signed_copy_for_email($1) as r", [token])).rows[0].r, true);
    expect(first).toMatchObject({ customerEmail: "dana@example.com", signerName: "Dana Whitfield" });
    const again = await as("anon", async (tx) => (await tx.query<{ r: unknown }>("select signed_copy_for_email($1) as r", [token])).rows[0].r);
    expect(again).toBeNull();
  });

  it("puts the signing link in the main estimate email", async () => {
    const r = await db.query<{ body: string }>("select body from email_templates where is_default and kind = 'estimate'");
    expect(r.rows[0].body).toContain("{{signing_link}}");
  });
});

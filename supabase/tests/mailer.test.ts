// @vitest-environment node
// The edge functions' shared mailer: the MIME message Gmail sends, the token encryption, and how a
// route is picked (own Gmail, else the shared Resend address, else not ready).
import { buildMime, decryptToken, encryptToken, routeFor, sign, statusOf } from "../functions/_shared/mailer";

const env: Record<string, string> = {};
beforeAll(() => {
  (globalThis as unknown as { Deno: unknown }).Deno = { env: { get: (k: string) => env[k] } };
});
beforeEach(() => {
  for (const k of Object.keys(env)) delete env[k];
});

const part = (mime: string, type: string) => {
  const at = mime.indexOf(`Content-Type: ${type}`);
  const body = mime.slice(mime.indexOf("\r\n\r\n", at) + 4).split("\r\n--")[0];
  return Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8");
};

describe("buildMime", () => {
  it("builds text and HTML alternatives with the attachment, from the Gmail address", () => {
    const mime = buildMime(
      {
        to: ["dana@example.com"],
        bcc: ["sam@gmail.com"],
        replyTo: "office@joebros.com",
        fromName: "Sam Seller",
        subject: "Your deck estimate – Joebros",
        html: "<p>Hi Dana ✓</p>",
        text: "Hi Dana ✓",
        attachments: [{ filename: "Estimate.pdf", base64: Buffer.from("%PDF-1.4 test").toString("base64"), contentType: "application/pdf" }],
      },
      "sam@gmail.com",
    );
    expect(mime).toContain('From: "Sam Seller" <sam@gmail.com>');
    expect(mime).toContain("To: dana@example.com");
    expect(mime).toContain("Bcc: sam@gmail.com");
    expect(mime).toContain("Reply-To: office@joebros.com");
    // The dash isn't plain ASCII, so the subject is encoded.
    const subject = /Subject: =\?UTF-8\?B\?([^?]+)\?=/.exec(mime)![1];
    expect(Buffer.from(subject, "base64").toString("utf8")).toBe("Your deck estimate – Joebros");
    expect(part(mime, "text/plain")).toBe("Hi Dana ✓");
    expect(part(mime, "text/html")).toBe("<p>Hi Dana ✓</p>");
    expect(part(mime, "application/pdf")).toBe("%PDF-1.4 test");
    expect(mime).toContain('Content-Disposition: attachment; filename="Estimate.pdf"');
  });

  it("can't be tricked into extra headers", () => {
    const mime = buildMime({ to: ["dana@example.com"], fromName: 'Evil"\r\nBcc: x@y.z', subject: "Hi\r\nBcc: x@y.z", html: "<p>x</p>", text: "x" }, "sam@gmail.com");
    expect(mime.split("\r\n\r\n")[0]).not.toMatch(/^Bcc:/m);
  });

  it("leaves out a reply-to that is the sender's own address", () => {
    const mime = buildMime({ to: ["dana@example.com"], replyTo: "SAM@gmail.com", subject: "Hi", html: "<p>x</p>", text: "x" }, "sam@gmail.com");
    expect(mime).not.toContain("Reply-To");
  });
});

describe("token encryption", () => {
  it("round-trips, and fails without the right key", async () => {
    env.MAIL_TOKEN_KEY = "k".repeat(48);
    const c = await encryptToken("1//refresh-token");
    expect(c).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(c).not.toContain("refresh");
    expect(await decryptToken(c)).toBe("1//refresh-token");
    env.MAIL_TOKEN_KEY = "z".repeat(48);
    await expect(decryptToken(c)).rejects.toThrow(/Connect Gmail again/);
    delete env.MAIL_TOKEN_KEY;
    await expect(encryptToken("x")).rejects.toThrow(/MAIL_TOKEN_KEY/);
  });

  it("signs sign-in state so it can't be forged", async () => {
    env.MAIL_TOKEN_KEY = "k".repeat(48);
    expect(await sign("abc")).toBe(await sign("abc"));
    expect(await sign("abc")).not.toBe(await sign("abd"));
  });
});

describe("routeFor", () => {
  const box = { email: "sam@gmail.com", tokenCipher: "v1:a:b", provider: "google" };
  const caller = (m: unknown) => ({ rpc: async () => ({ data: m }) }) as never;

  it("uses the caller's Gmail when Google is set up", async () => {
    Object.assign(env, { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", MAIL_TOKEN_KEY: "k".repeat(48) });
    expect(statusOf(await routeFor(caller(box)))).toEqual({ ready: true, via: "gmail", from: "sam@gmail.com" });
  });

  it("falls back to the shared Resend address", async () => {
    Object.assign(env, { RESEND_API_KEY: "re_x", EMAIL_FROM: "Joebros <estimates@joebros.com>" });
    expect(statusOf(await routeFor(caller(null)))).toEqual({ ready: true, via: "resend", from: "estimates@joebros.com" });
    // A connected Gmail can't be used while Google sign-in isn't set up.
    expect(statusOf(await routeFor(caller(box)))).toMatchObject({ via: "resend" });
  });

  it("isn't ready with neither", async () => {
    expect(statusOf(await routeFor(caller(null)))).toEqual({ ready: false, reason: expect.stringMatching(/Connect your Gmail/) });
  });
});

describe("large attachments", () => {
  it("handles a multi-megabyte PDF", () => {
    const big = Buffer.alloc(3_000_000, 65).toString("base64");
    const mime = buildMime({ to: ["dana@example.com"], subject: "Big", html: "<p>".repeat(200_000), text: "x", attachments: [{ filename: "a.pdf", base64: big }] }, "sam@gmail.com");
    expect(mime.length).toBeGreaterThan(4_000_000);
  });
});

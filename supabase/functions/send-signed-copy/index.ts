// Supabase Edge Function: send-signed-copy (roadmap chunk S7)
//
// Emails the signed estimate PDF to the customer and to the office (the
// company email in Settings) right after the customer signs. Called from the
// customer's signing page, which has no login, so this function is deployed
// without JWT checks: the long random signing token is the key, and the
// database hands the copy out only once per signed record
// (signed_copy_for_email), so it can't be used to send mail repeatedly.
//
// Uses the same Resend secrets as send-estimate-email (RESEND_API_KEY,
// EMAIL_FROM). Until they're set it answers { sent: false } and the signing
// page just offers the download.
//
// POST { token } -> { sent: boolean, reason? }
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = [/^https:\/\/([a-z0-9-]+\.)?joebro-8dc\.pages\.dev$/, /^http:\/\/localhost(:\d+)?$/];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function cors(origin: string | null) {
  const ok = origin && ALLOWED_ORIGINS.some((re) => re.test(origin));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : "https://joebro-8dc.pages.dev",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

function envKey(classic: string, json: string): string | undefined {
  const plain = Deno.env.get(classic);
  if (plain) return plain;
  try {
    const all = JSON.parse(Deno.env.get(json) ?? "{}") as Record<string, string>;
    return all.default ?? Object.values(all)[0];
  } catch {
    return undefined;
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

Deno.serve(async (req) => {
  const headers = { ...cors(req.headers.get("Origin")), "Content-Type": "application/json" };
  const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  const key = Deno.env.get("RESEND_API_KEY") ?? "";
  const from = Deno.env.get("EMAIL_FROM") ?? "";
  const fromBare = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim();
  if (!key || !EMAIL.test(fromBare)) return reply(200, { sent: false, reason: "Email isn't set up yet." });

  let token = "";
  try {
    token = String(((await req.json()) as { token?: unknown }).token ?? "");
  } catch {
    return reply(400, { error: "Send JSON." });
  }
  if (!/^[0-9a-f]{64}$/.test(token)) return reply(400, { error: "That signing link isn't valid." });

  const publicKey = envKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
  if (!publicKey) return reply(500, { error: "The email service is missing its Supabase key." });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, publicKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.rpc("signed_copy_for_email", { p_token: token });
  if (error) return reply(500, { error: error.message });
  if (!data) return reply(200, { sent: false, reason: "Already sent, or not signed yet." });

  const c = data as {
    customerEmail: string; officeEmail: string; companyName: string; title: string; number: string;
    signerName: string; signedAt: string; fingerprint: string; pdfSha256: string; pdf: string;
  };
  const to = [c.customerEmail, c.officeEmail].map((e) => (e ?? "").trim()).filter((e, i, all) => EMAIL.test(e) && all.findIndex((x) => x.toLowerCase() === e.toLowerCase()) === i);
  if (!to.length) return reply(200, { sent: false, reason: "No email address to send to." });

  const when = new Date(c.signedAt).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "long", timeStyle: "short" });
  const filename = `${c.title} - Signed estimate ${c.number}.pdf`.replace(/[\\/:*?"<>|\r\n]+/g, " ").trim();
  const text = [
    `Hi ${c.signerName.split(" ")[0]},`,
    `Thank you for signing your ${c.title} estimate (${c.number}) on ${when}. Your signed copy is attached. ${c.companyName} will be in touch to schedule the work.`,
    `Record fingerprint: ${c.fingerprint}`,
    `PDF SHA-256: ${c.pdfSha256}`,
  ].join("\n\n");
  const html = text
    .split("\n\n")
    .map((p) => `<p style="margin:0 0 14px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1b2826">${esc(p)}</p>`)
    .join("");

  const name = c.companyName.replace(/[\r\n"<>]/g, "").trim().slice(0, 80);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: name ? `"${name}" <${fromBare}>` : from,
      to,
      subject: `Signed: your ${c.title} estimate from ${c.companyName}`.replace(/[\r\n]+/g, " "),
      text,
      html,
      attachments: [{ filename, content: c.pdf }],
    }),
  });
  if (!res.ok) return reply(502, { sent: false, reason: `Resend answered ${res.status}.` });
  return reply(200, { sent: true });
});

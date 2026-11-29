// Supabase Edge Function: send-signed-copy (roadmap chunk S7)
//
// Emails the signed estimate PDF to the customer and to the office (the
// company email in Settings) right after the customer signs. Called from the
// customer's signing page, which has no login, so this function is deployed
// without JWT checks: the long random signing token is the key, and the
// database hands the copy out only once per signed record
// (signed_copy_for_email), so it can't be used to send mail repeatedly.
//
// It goes out from the Gmail of the person who sent the signing link when
// they connected one (signing_sender_mailbox), else the shared Resend address
// (RESEND_API_KEY, EMAIL_FROM), as in ../_shared/mailer.ts. With neither it
// answers { sent: false } and the signing page just offers the download.
//
// POST { token } -> { sent: boolean, reason? }
import { createClient } from "npm:@supabase/supabase-js@2";
import { cors, publicKey } from "../_shared/http.ts";
import { EMAIL, routeFor, sendMail, type Mailbox } from "../_shared/mailer.ts";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

Deno.serve(async (req) => {
  const headers = { ...cors(req.headers.get("Origin"), "POST, OPTIONS"), "Content-Type": "application/json" };
  const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  let token = "";
  try {
    token = String(((await req.json()) as { token?: unknown }).token ?? "");
  } catch {
    return reply(400, { error: "Send JSON." });
  }
  if (!/^[0-9a-f]{64}$/.test(token)) return reply(400, { error: "That signing link isn't valid." });

  const key = publicKey();
  if (!key) return reply(500, { error: "The email service is missing its Supabase key." });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, key, { auth: { persistSession: false, autoRefreshToken: false } });
  // Check there's a way to send before taking the one-time copy.
  const { data: box } = await db.rpc("signing_sender_mailbox", { p_token: token });
  const route = await routeFor(null, (box as Mailbox | null) ?? null);
  if (route.via === "none") return reply(200, { sent: false, reason: "Email isn't set up yet." });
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

  try {
    await sendMail(route, {
      to,
      fromName: c.companyName,
      replyTo: route.via === "resend" && EMAIL.test((c.officeEmail ?? "").trim()) ? c.officeEmail.trim() : null,
      subject: `Signed: your ${c.title} estimate from ${c.companyName}`,
      text,
      html,
      attachments: [{ filename, base64: c.pdf, contentType: "application/pdf" }],
    });
  } catch (e) {
    return reply(502, { sent: false, reason: (e as Error).message });
  }
  return reply(200, { sent: true });
});

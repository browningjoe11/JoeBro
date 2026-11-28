// Supabase Edge Function: send-estimate-email (roadmap chunk S6)
//
// Sends a customer their estimate through Resend (free tier: 3,000 emails a
// month, 100 a day) and logs it in estimate_emails, which adds it to the
// ticket's timeline. The Resend key never reaches the browser.
//
// Needs two Edge Function secrets (Supabase dashboard > Edge Functions >
// Secrets, or GitHub secrets copied over by .github/workflows/functions.yml):
//   RESEND_API_KEY   a Resend API key with sending access
//   EMAIL_FROM       the address emails come from, on a domain verified in
//                    Resend, e.g. estimates@joebros.com
// Until both are set, GET answers { ready: false } and the app offers the
// "send from my own email" route instead.
//
// GET  -> { ready, reason? }
// POST { ticketId, estimateId, version, total, to, subject, body, html, text,
//        replyTo?, fromName?, bcc?, pdf?: { filename, base64 } }
//      -> the logged estimate_emails row
//
// Only switched-on admins and sales may send. The log row is written as the
// caller, so the database's row-level security has the last word.
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = [/^https:\/\/([a-z0-9-]+\.)?joebro-8dc\.pages\.dev$/, /^http:\/\/localhost(:\d+)?$/];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function cors(origin: string | null) {
  const ok = origin && ALLOWED_ORIGINS.some((re) => re.test(origin));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : "https://joebro-8dc.pages.dev",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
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

/** "Joe Browning" + "estimates@joebros.com" -> "Joe Browning <estimates@joebros.com>", with no characters that break the header. */
function fromHeader(name: string, address: string): string {
  const clean = name.replace(/[\r\n"<>]/g, "").trim().slice(0, 80);
  // EMAIL_FROM may already hold a display name ("Joebros <estimates@...>"); a sender name replaces it.
  const m = /<([^>]+)>/.exec(address);
  const bare = (m ? m[1] : address).trim();
  return clean ? `"${clean}" <${bare}>` : address.trim();
}

function setupProblem(): string | null {
  const key = Deno.env.get("RESEND_API_KEY") ?? "";
  const from = Deno.env.get("EMAIL_FROM") ?? "";
  if (!key) return "The Resend key (RESEND_API_KEY) isn't set yet.";
  const bare = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim();
  if (!EMAIL.test(bare)) return "The from address (EMAIL_FROM) isn't set yet.";
  return null;
}

Deno.serve(async (req) => {
  const headers = { ...cors(req.headers.get("Origin")), "Content-Type": "application/json" };
  const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers });

  const problem = setupProblem();
  if (req.method === "GET") return reply(200, problem ? { ready: false, reason: problem } : { ready: true });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });
  if (problem) return reply(503, { error: problem, code: "not_configured" });

  const url = Deno.env.get("SUPABASE_URL")!;
  const publicKey = envKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
  if (!publicKey) return reply(500, { error: "The email service is missing its Supabase key." });
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return reply(401, { error: "Please sign in again." });
  const asCaller = createClient(url, publicKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: caller } = await asCaller.auth.getUser(token);
  if (!caller?.user) return reply(401, { error: "Please sign in again." });
  const { data: me } = await asCaller.from("profiles").select("role, active").eq("id", caller.user.id).maybeSingle();
  if (!me || !me.active || !["admin", "sales"].includes(me.role)) return reply(403, { error: "Only sales and admins can email estimates." });

  type Body = {
    ticketId?: string; estimateId?: string; version?: number; total?: number;
    to?: string; subject?: string; body?: string; html?: string; text?: string;
    replyTo?: string | null; fromName?: string; bcc?: string | null;
    pdf?: { filename?: string; base64?: string } | null;
  };
  let b: Body;
  try {
    b = await req.json();
  } catch {
    return reply(400, { error: "Send JSON." });
  }
  const to = (b.to ?? "").trim();
  const subject = (b.subject ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!EMAIL.test(to)) return reply(400, { error: "Enter the customer's email address." });
  if (!subject) return reply(400, { error: "Write a subject line." });
  if (!b.html || !b.text) return reply(400, { error: "The email is empty." });
  if (!b.ticketId || !b.estimateId || !Number.isInteger(b.version) || typeof b.total !== "number") {
    return reply(400, { error: "Pick a saved version of the estimate to send." });
  }
  // The caller must be able to see this estimate on this ticket.
  const { data: est } = await asCaller.from("estimates").select("id").eq("id", b.estimateId).eq("ticket_id", b.ticketId).maybeSingle();
  if (!est) return reply(404, { error: "That estimate wasn't found." });

  const message: Record<string, unknown> = {
    from: fromHeader(b.fromName ?? "", Deno.env.get("EMAIL_FROM")!),
    to: [to],
    subject,
    html: b.html,
    text: b.text,
  };
  if (b.replyTo && EMAIL.test(b.replyTo.trim())) message.reply_to = b.replyTo.trim();
  if (b.bcc && EMAIL.test(b.bcc.trim()) && b.bcc.trim().toLowerCase() !== to.toLowerCase()) message.bcc = [b.bcc.trim()];
  if (b.pdf?.base64) {
    const filename = (b.pdf.filename ?? "Estimate.pdf").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "Estimate.pdf";
    message.attachments = [{ filename, content: b.pdf.base64 }];
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify(message),
  });
  const out = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
  if (!res.ok) {
    const why = out.message ?? `Resend answered ${res.status}.`;
    const hint = /domain|verify/i.test(why) ? " Check the sending domain is verified in Resend." : "";
    return reply(502, { error: `The email wasn't sent: ${why}${hint}` });
  }

  const { data: row, error } = await asCaller
    .from("estimate_emails")
    .insert({
      ticket_id: b.ticketId,
      estimate_id: b.estimateId,
      version: b.version,
      to_email: to,
      subject,
      body: b.body ?? b.text,
      total: b.total,
      method: "sent",
      provider_id: out.id ?? null,
      sent_by: caller.user.id,
    })
    .select("id, ticket_id, estimate_id, version, to_email, subject, total, method, sent_by, sent_at")
    .single();
  if (error) return reply(200, { warning: `Sent, but it couldn't be logged: ${error.message}`, providerId: out.id ?? null });
  return reply(200, { row });
});

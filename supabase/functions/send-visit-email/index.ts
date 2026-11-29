// Supabase Edge Function: send-visit-email (roadmap chunk S9)
//
// Sends a customer the confirmation of their pre-estimate site visit through
// Resend, with a calendar invite (.ics) attached, and logs it in visit_emails,
// which adds it to the ticket's timeline. Same secrets and setup as
// send-estimate-email (RESEND_API_KEY, EMAIL_FROM); until both are set, GET
// answers { ready: false } and the app offers the person's own email app.
//
// GET  -> { ready, reason? }
// POST { ticketId, eventId, visitStart, to, subject, body, html, text,
//        replyTo?, fromName?, bcc?, ics?: { filename, base64 } }
//      -> the logged visit_emails row
//
// Only switched-on admins, sales and operations (the roles that book visits)
// may send. The log row is written as the caller, so row-level security has
// the last word.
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
  if (!me || !me.active || !["admin", "sales", "operations"].includes(me.role)) return reply(403, { error: "Only admins, sales and operations can confirm site visits." });

  type Body = {
    ticketId?: string; eventId?: string; visitStart?: string;
    to?: string; subject?: string; body?: string; html?: string; text?: string;
    replyTo?: string | null; fromName?: string; bcc?: string | null;
    ics?: { filename?: string; base64?: string } | null;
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
  if (!b.ticketId || !b.eventId || !b.visitStart || Number.isNaN(Date.parse(b.visitStart))) {
    return reply(400, { error: "Pick the site visit to confirm." });
  }
  // The caller must be able to see this site visit on this ticket.
  const { data: visit } = await asCaller
    .from("calendar_events")
    .select("id")
    .eq("id", b.eventId)
    .eq("ticket_id", b.ticketId)
    .eq("kind", "site_visit")
    .maybeSingle();
  if (!visit) return reply(404, { error: "That site visit wasn't found." });

  const message: Record<string, unknown> = {
    from: fromHeader(b.fromName ?? "", Deno.env.get("EMAIL_FROM")!),
    to: [to],
    subject,
    html: b.html,
    text: b.text,
  };
  if (b.replyTo && EMAIL.test(b.replyTo.trim())) message.reply_to = b.replyTo.trim();
  if (b.bcc && EMAIL.test(b.bcc.trim()) && b.bcc.trim().toLowerCase() !== to.toLowerCase()) message.bcc = [b.bcc.trim()];
  if (b.ics?.base64) {
    const filename = (b.ics.filename ?? "site-visit.ics").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "site-visit.ics";
    message.attachments = [{ filename, content: b.ics.base64, content_type: "text/calendar" }];
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify(message),
  });
  const out = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) {
    const why = out.message ?? `Resend answered ${res.status}.`;
    const hint = /domain|verify/i.test(why) ? " Check the sending domain is verified in Resend." : "";
    return reply(502, { error: `The email wasn't sent: ${why}${hint}` });
  }

  const { data: row, error } = await asCaller
    .from("visit_emails")
    .insert({
      ticket_id: b.ticketId,
      event_id: b.eventId,
      visit_start: b.visitStart,
      to_email: to,
      subject,
      body: b.body ?? b.text,
      method: "sent",
      provider_id: out.id ?? null,
      sent_by: caller.user.id,
    })
    .select("id, ticket_id, event_id, visit_start, to_email, subject, method, sent_by, sent_at")
    .single();
  if (error) return reply(200, { warning: `Sent, but it couldn't be logged: ${error.message}`, providerId: out.id ?? null });
  return reply(200, { row });
});

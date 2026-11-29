// Supabase Edge Function: send-day-notices (roadmap chunk O5)
//
// Emails each customer booked on a day their arrival window, in one go,
// through Resend's batch endpoint (up to 100 a request; the free tier allows
// 100 emails a day and 3,000 a month), then logs each in day_notices, which
// adds it to the ticket's timeline. The Resend key never reaches the browser.
//
// Uses the same two Edge Function secrets as send-estimate-email:
//   RESEND_API_KEY   a Resend API key with sending access
//   EMAIL_FROM       the address emails come from, on a domain verified in Resend
// Until both are set, GET answers { ready: false } and the app offers the
// "send from my own email" route instead.
//
// GET  -> { ready, reason? }
// POST { notices: [{ eventId, ticketId, noticeDate, arrivalStart, arrivalEnd,
//        to, subject, body, html, text }], replyTo?, fromName? }
//      -> { rows: the logged day_notices rows }
//
// Only switched-on admins and operations may send. Log rows are written as
// the caller, so the database's row-level security has the last word.
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = [/^https:\/\/([a-z0-9-]+\.)?joebro-8dc\.pages\.dev$/, /^http:\/\/localhost(:\d+)?$/];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BATCH = 100;
const COLUMNS = "id, event_id, ticket_id, notice_date, arrival_start, arrival_end, to_email, subject, method, sent_by, sent_at";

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

/** "Joe Browning" + "jobs@joebros.com" -> "Joe Browning <jobs@joebros.com>", with no characters that break the header. */
function fromHeader(name: string, address: string): string {
  const clean = name.replace(/[\r\n"<>]/g, "").trim().slice(0, 80);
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

type Notice = {
  eventId?: string; ticketId?: string; noticeDate?: string; arrivalStart?: string; arrivalEnd?: string;
  to?: string; subject?: string; body?: string; html?: string; text?: string;
};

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
  if (!me || !me.active || !["admin", "operations"].includes(me.role)) return reply(403, { error: "Only operations and admins can send day notices." });

  let b: { notices?: Notice[]; replyTo?: string | null; fromName?: string };
  try {
    b = await req.json();
  } catch {
    return reply(400, { error: "Send JSON." });
  }
  const notices = Array.isArray(b.notices) ? b.notices : [];
  if (notices.length === 0) return reply(400, { error: "Pick at least one customer." });
  if (notices.length > 300) return reply(400, { error: "That's more notices than one day should need. Send them in smaller groups." });
  for (const n of notices) {
    const who = n.to?.trim() || "a customer";
    if (!EMAIL.test((n.to ?? "").trim())) return reply(400, { error: `${who} doesn't look like an email address.` });
    if (!(n.subject ?? "").trim()) return reply(400, { error: `The notice to ${who} has no subject.` });
    if (!n.html || !n.text) return reply(400, { error: `The notice to ${who} is empty.` });
    if (!n.eventId || !n.ticketId || !DATE.test(n.noticeDate ?? "") || !n.arrivalStart || !n.arrivalEnd) {
      return reply(400, { error: `The notice to ${who} is missing its booking or window.` });
    }
  }
  // The caller must be able to see every booking, and each must belong to its ticket.
  const ids = [...new Set(notices.map((n) => n.eventId!))];
  const { data: events } = await asCaller.from("calendar_events").select("id, ticket_id").in("id", ids);
  const ticketOf = new Map((events ?? []).map((e: { id: string; ticket_id: string | null }) => [e.id, e.ticket_id]));
  for (const n of notices) {
    if (ticketOf.get(n.eventId!) !== n.ticketId) return reply(404, { error: `The booking for ${n.to} wasn't found. Reload the day and try again.` });
  }

  const from = fromHeader(b.fromName ?? "", Deno.env.get("EMAIL_FROM")!);
  const replyTo = b.replyTo && EMAIL.test(b.replyTo.trim()) ? b.replyTo.trim() : null;
  const rows: unknown[] = [];
  for (let i = 0; i < notices.length; i += BATCH) {
    const group = notices.slice(i, i + BATCH);
    const res = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify(
        group.map((n) => ({
          from,
          to: [n.to!.trim()],
          subject: n.subject!.replace(/[\r\n]+/g, " ").trim(),
          html: n.html,
          text: n.text,
          ...(replyTo ? { reply_to: replyTo } : {}),
        })),
      ),
    });
    const out = (await res.json().catch(() => ({}))) as { data?: { id?: string }[]; message?: string };
    if (!res.ok) {
      const why = out.message ?? `Resend answered ${res.status}.`;
      const hint = /domain|verify/i.test(why) ? " Check the sending domain is verified in Resend." : "";
      const sentSoFar = rows.length ? ` The first ${rows.length} went out and are logged.` : "";
      return reply(rows.length ? 200 : 502, rows.length ? { rows, warning: `Some notices weren't sent: ${why}${hint}${sentSoFar}` } : { error: `The notices weren't sent: ${why}${hint}` });
    }
    const { data: logged, error } = await asCaller
      .from("day_notices")
      .insert(
        group.map((n, k) => ({
          event_id: n.eventId,
          ticket_id: n.ticketId,
          notice_date: n.noticeDate,
          arrival_start: n.arrivalStart,
          arrival_end: n.arrivalEnd,
          to_email: n.to!.trim(),
          subject: n.subject!.replace(/[\r\n]+/g, " ").trim(),
          body: n.body ?? n.text,
          method: "sent",
          provider_id: out.data?.[k]?.id ?? null,
          sent_by: caller.user.id,
        })),
      )
      .select(COLUMNS);
    if (error) return reply(200, { rows, warning: `Sent, but ${group.length === 1 ? "it" : "they"} couldn't be logged: ${error.message}` });
    rows.push(...(logged ?? []));
  }
  return reply(200, { rows });
});

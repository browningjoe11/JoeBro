// Supabase Edge Function: send-day-notices (roadmap chunk O5)
//
// Emails each customer booked on a day their arrival window, in one go, then
// logs each in day_notices, which adds it to the ticket's timeline. They go
// out from the sender's connected Gmail (one by one), else through Resend's
// batch endpoint (up to 100 a request) from the shared EMAIL_FROM address.
// See ../_shared/mailer.ts. With neither set up, GET answers { ready: false }
// and the app offers the "send from my own email" route instead.
//
// GET  -> { ready, via?, from?, reason? }   (for the signed-in caller)
// POST { notices: [{ eventId, ticketId, noticeDate, arrivalStart, arrivalEnd,
//        to, subject, body, html, text }], replyTo?, fromName? }
//      -> { rows: the logged day_notices rows }
//
// Only switched-on admins and operations may send. Log rows are written as
// the caller, so the database's row-level security has the last word.
import { callerFrom, cors } from "../_shared/http.ts";
import { EMAIL, MailError, noteMailbox, resendMessage, routeFor, sendMail, statusOf, type Mail } from "../_shared/mailer.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BATCH = 100;
const COLUMNS = "id, event_id, ticket_id, notice_date, arrival_start, arrival_end, to_email, subject, method, sent_by, sent_at";

type Notice = {
  eventId?: string; ticketId?: string; noticeDate?: string; arrivalStart?: string; arrivalEnd?: string;
  to?: string; subject?: string; body?: string; html?: string; text?: string;
};

Deno.serve(async (req) => {
  const headers = { ...cors(req.headers.get("Origin")), "Content-Type": "application/json" };
  const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers });

  const caller = await callerFrom(req);
  if (req.method === "GET") return reply(200, statusOf(await routeFor(caller?.db ?? null)));
  if (req.method !== "POST") return reply(405, { error: "Use POST." });
  if (!caller) return reply(401, { error: "Please sign in again." });
  const { db: asCaller, userId } = caller;
  const { data: me } = await asCaller.from("profiles").select("role, active").eq("id", userId).maybeSingle();
  if (!me || !me.active || !["admin", "operations"].includes(me.role)) return reply(403, { error: "Only operations and admins can send day notices." });
  const route = await routeFor(asCaller);
  if (route.via === "none") return reply(503, { error: route.reason, code: "not_configured" });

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

  const mailOf = (n: Notice): Mail => ({
    to: [n.to!.trim()],
    replyTo: b.replyTo,
    fromName: b.fromName,
    subject: n.subject!.replace(/[\r\n]+/g, " ").trim(),
    html: n.html!,
    text: n.text!,
  });
  const logRow = (n: Notice, providerId: string | null) => ({
    event_id: n.eventId,
    ticket_id: n.ticketId,
    notice_date: n.noticeDate,
    arrival_start: n.arrivalStart,
    arrival_end: n.arrivalEnd,
    to_email: n.to!.trim(),
    subject: n.subject!.replace(/[\r\n]+/g, " ").trim(),
    body: n.body ?? n.text,
    method: "sent",
    provider_id: providerId,
    sent_by: userId,
  });
  const rows: unknown[] = [];
  const stopped = async (why: string) => {
    await noteMailbox(asCaller, userId, route, why);
    const sentSoFar = rows.length ? ` The first ${rows.length} went out and are logged.` : "";
    return reply(rows.length ? 200 : 502, rows.length ? { rows, warning: `Some notices weren't sent: ${why}${sentSoFar}` } : { error: `The notices weren't sent: ${why}` });
  };

  if (route.via === "gmail") {
    // From the sender's own Gmail, one at a time (Gmail has no batch send).
    for (const n of notices) {
      let id: string | null;
      try {
        id = (await sendMail(route, mailOf(n))).id;
      } catch (e) {
        return stopped(e instanceof MailError ? e.message : String(e));
      }
      const { data: logged, error } = await asCaller.from("day_notices").insert(logRow(n, id)).select(COLUMNS);
      if (error) return reply(200, { rows, warning: `Sent, but the notice to ${n.to} couldn't be logged: ${error.message}` });
      rows.push(...(logged ?? []));
    }
    await noteMailbox(asCaller, userId, route, null);
    return reply(200, { rows });
  }

  // Shared Resend address: up to 100 per request.
  for (let i = 0; i < notices.length; i += BATCH) {
    const group = notices.slice(i, i + BATCH);
    const res = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify(group.map((n) => resendMessage(mailOf(n)))),
    });
    const out = (await res.json().catch(() => ({}))) as { data?: { id?: string }[]; message?: string };
    if (!res.ok) {
      const why = out.message ?? `Resend answered ${res.status}.`;
      return stopped(why + (/domain|verify/i.test(why) ? " Check the sending domain is verified in Resend." : ""));
    }
    const { data: logged, error } = await asCaller
      .from("day_notices")
      .insert(group.map((n, k) => logRow(n, out.data?.[k]?.id ?? null)))
      .select(COLUMNS);
    if (error) return reply(200, { rows, warning: `Sent, but ${group.length === 1 ? "it" : "they"} couldn't be logged: ${error.message}` });
    rows.push(...(logged ?? []));
  }
  return reply(200, { rows });
});

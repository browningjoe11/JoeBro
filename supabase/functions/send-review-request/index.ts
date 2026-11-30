// Supabase Edge Function: send-review-request (roadmap chunk I5)
//
// Emails a customer a request for a Google review once their job is paid,
// and logs it in review_requests, which adds it to the ticket's timeline.
// The app calls it on its own right after the payment that pays the job in
// full (auto: true), or when someone presses "Send review request" on the
// ticket. Sent from the sender's connected Gmail, else the shared Resend
// address, exactly as the other customer emails (../_shared/mailer.ts); with
// neither, GET answers { ready: false } and the app offers the person's own
// email app.
//
// GET  -> { ready, via?, from?, reason? }   (for the signed-in caller)
// POST { ticketId, auto?, to, subject, body, html, text, replyTo?,
//        fromName?, bcc? }
//      -> the logged review_requests row
//
// Only switched-on admins and reviewers (the roles that record payments)
// may send, and only for a paid job. An automatic request is skipped
// (code already_sent) when the job already has one, so a customer is never
// asked twice by accident. The log row is written as the caller, so
// row-level security has the last word.
import { callerFrom, cors } from "../_shared/http.ts";
import { EMAIL, MailError, noteMailbox, routeFor, sendMail, statusOf } from "../_shared/mailer.ts";

const COLUMNS = "id, ticket_id, to_email, subject, auto, method, sent_by, sent_at";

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
  if (!me || !me.active || !["admin", "reviewer"].includes(me.role)) return reply(403, { error: "Only admins and reviewers can send review requests." });
  const route = await routeFor(asCaller);
  if (route.via === "none") return reply(503, { error: route.reason, code: "not_configured" });

  type Body = {
    ticketId?: string; auto?: boolean;
    to?: string; subject?: string; body?: string; html?: string; text?: string;
    replyTo?: string | null; fromName?: string; bcc?: string | null;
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
  if (!b.ticketId) return reply(400, { error: "Pick the job." });
  const auto = b.auto === true;

  // The caller must be able to see this job, and it must be paid.
  const { data: ticket } = await asCaller.from("tickets").select("id, stage").eq("id", b.ticketId).maybeSingle();
  if (!ticket) return reply(404, { error: "That job wasn't found." });
  if (ticket.stage !== "paid") return reply(409, { error: "A review request can only go out once the job is paid." });
  if (auto) {
    const { data: earlier } = await asCaller.from("review_requests").select("id").eq("ticket_id", ticket.id).limit(1);
    if (earlier && earlier.length) return reply(409, { error: "A review request was already sent for this job.", code: "already_sent" });
  }

  const bcc = b.bcc && EMAIL.test(b.bcc.trim()) && b.bcc.trim().toLowerCase() !== to.toLowerCase() ? [b.bcc.trim()] : [];
  let sent: { id: string | null; via: string };
  try {
    sent = await sendMail(route, { to: [to], bcc, replyTo: b.replyTo, fromName: b.fromName, subject, html: b.html, text: b.text, attachments: [] });
  } catch (e) {
    const msg = (e as Error).message;
    await noteMailbox(asCaller, userId, route, msg);
    return reply(e instanceof MailError && e.code === "not_configured" ? 503 : 502, { error: msg, code: e instanceof MailError ? e.code : "send_failed" });
  }
  await noteMailbox(asCaller, userId, route, null);

  const { data: row, error } = await asCaller
    .from("review_requests")
    .insert({ ticket_id: ticket.id, to_email: to, subject, body: b.body ?? b.text, auto, method: "sent", provider_id: sent.id, sent_by: userId })
    .select(COLUMNS)
    .single();
  if (error) return reply(200, { warning: `Sent, but it couldn't be logged: ${error.message}`, providerId: sent.id });
  return reply(200, { row });
});

// Supabase Edge Function: send-visit-email (roadmap chunk S9)
//
// Sends a customer the confirmation of their pre-estimate site visit, with a
// calendar invite (.ics) attached, and logs it in visit_emails, which adds it
// to the ticket's timeline. Sent from the sender's connected Gmail, else the
// shared Resend address, exactly as send-estimate-email (../_shared/mailer.ts);
// with neither, GET answers { ready: false } and the app offers the person's
// own email app.
//
// GET  -> { ready, via?, from?, reason? }   (for the signed-in caller)
// POST { ticketId, eventId, visitStart, to, subject, body, html, text,
//        replyTo?, fromName?, bcc?, ics?: { filename, base64 } }
//      -> the logged visit_emails row
//
// Only switched-on admins, sales and operations (the roles that book visits)
// may send. The log row is written as the caller, so row-level security has
// the last word.
import { callerFrom, cors } from "../_shared/http.ts";
import { EMAIL, MailError, noteMailbox, routeFor, sendMail, statusOf } from "../_shared/mailer.ts";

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
  if (!me || !me.active || !["admin", "sales", "operations"].includes(me.role)) return reply(403, { error: "Only admins, sales and operations can confirm site visits." });
  const route = await routeFor(asCaller);
  if (route.via === "none") return reply(503, { error: route.reason, code: "not_configured" });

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

  const bcc = b.bcc && EMAIL.test(b.bcc.trim()) && b.bcc.trim().toLowerCase() !== to.toLowerCase() ? [b.bcc.trim()] : [];
  const filename = (b.ics?.filename ?? "site-visit.ics").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "site-visit.ics";
  let sent: { id: string | null; via: string };
  try {
    sent = await sendMail(route, {
      to: [to],
      bcc,
      replyTo: b.replyTo,
      fromName: b.fromName,
      subject,
      html: b.html,
      text: b.text,
      attachments: b.ics?.base64 ? [{ filename, base64: b.ics.base64, contentType: "text/calendar" }] : [],
    });
  } catch (e) {
    const msg = (e as Error).message;
    await noteMailbox(asCaller, userId, route, msg);
    return reply(e instanceof MailError && e.code === "not_configured" ? 503 : 502, { error: msg, code: e instanceof MailError ? e.code : "send_failed" });
  }
  await noteMailbox(asCaller, userId, route, null);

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
      provider_id: sent.id,
      sent_by: userId,
    })
    .select("id, ticket_id, event_id, visit_start, to_email, subject, method, sent_by, sent_at")
    .single();
  if (error) return reply(200, { warning: `Sent, but it couldn't be logged: ${error.message}`, providerId: sent.id });
  return reply(200, { row });
});

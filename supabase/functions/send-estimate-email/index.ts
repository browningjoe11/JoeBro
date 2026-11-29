// Supabase Edge Function: send-estimate-email (roadmap chunk S6)
//
// Sends a customer their estimate and logs it in estimate_emails, which adds
// it to the ticket's timeline. It goes out from the sender's own Gmail when
// they connected one (google-mail function), else through the shared Resend
// address (RESEND_API_KEY + EMAIL_FROM). See ../_shared/mailer.ts. No key
// ever reaches the browser. With neither set up, GET answers
// { ready: false } and the app offers the "send from my own email" route.
//
// GET  -> { ready, via?, from?, reason? }   (for the signed-in caller)
// POST { ticketId, estimateId, version, total, to, subject, body, html, text,
//        replyTo?, fromName?, bcc?, pdf?: { filename, base64 } }
//      -> the logged estimate_emails row
//
// Only switched-on admins and sales may send. The log row is written as the
// caller, so the database's row-level security has the last word.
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
  if (!me || !me.active || !["admin", "sales"].includes(me.role)) return reply(403, { error: "Only sales and admins can email estimates." });
  const route = await routeFor(asCaller);
  if (route.via === "none") return reply(503, { error: route.reason, code: "not_configured" });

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

  const bcc = b.bcc && EMAIL.test(b.bcc.trim()) && b.bcc.trim().toLowerCase() !== to.toLowerCase() ? [b.bcc.trim()] : [];
  const filename = (b.pdf?.filename ?? "Estimate.pdf").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "Estimate.pdf";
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
      attachments: b.pdf?.base64 ? [{ filename, base64: b.pdf.base64, contentType: "application/pdf" }] : [],
    });
  } catch (e) {
    const msg = (e as Error).message;
    await noteMailbox(asCaller, userId, route, msg);
    return reply(e instanceof MailError && e.code === "not_configured" ? 503 : 502, { error: msg, code: e instanceof MailError ? e.code : "send_failed" });
  }
  await noteMailbox(asCaller, userId, route, null);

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
      provider_id: sent.id,
      sent_by: userId,
    })
    .select("id, ticket_id, estimate_id, version, to_email, subject, total, method, sent_by, sent_at")
    .single();
  if (error) return reply(200, { warning: `Sent, but it couldn't be logged: ${error.message}`, providerId: sent.id });
  return reply(200, { row });
});

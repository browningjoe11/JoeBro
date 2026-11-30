// Supabase Edge Function: send-invoice-email (roadmap chunks I2 and I3)
//
// kind "reminder" (I3) sends a payment reminder for an unpaid invoice the same
// way; the database works out its days past due.
//
// Sends a customer their invoice (I1) as a PDF with the amount due and the
// due date, and logs it in invoice_emails, which adds it to the ticket's
// timeline. Sent from the sender's connected Gmail, else the shared Resend
// address, exactly as send-estimate-email (../_shared/mailer.ts); with
// neither, GET answers { ready: false } and the app offers the person's own
// email app.
//
// GET  -> { ready, via?, from?, reason? }   (for the signed-in caller)
// POST { invoiceId, to, subject, body, html, text, replyTo?, fromName?,
//        bcc?, pdf?: { filename, base64 } }
//      -> the logged invoice_emails row
//
// Only switched-on admins and reviewers (the roles that make invoices) may
// send, and only an open invoice. The invoice number, amount due and due
// date are read from the database, not taken from the browser. The log row
// is written as the caller, so row-level security has the last word.
import { callerFrom, cors } from "../_shared/http.ts";
import { EMAIL, MailError, noteMailbox, routeFor, sendMail, statusOf } from "../_shared/mailer.ts";

const COLUMNS = "id, invoice_id, ticket_id, invoice_number, amount_due, due_on, to_email, subject, method, sent_by, sent_at, kind, days_past_due";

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
  if (!me || !me.active || !["admin", "reviewer"].includes(me.role)) return reply(403, { error: "Only admins and reviewers can email invoices." });
  const route = await routeFor(asCaller);
  if (route.via === "none") return reply(503, { error: route.reason, code: "not_configured" });

  type Body = {
    invoiceId?: string;
    kind?: "invoice" | "reminder";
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
  if (!b.invoiceId) return reply(400, { error: "Pick the invoice to send." });

  // The caller must be able to see this invoice, and it must still be open.
  const { data: inv } = await asCaller
    .from("invoices")
    .select("id, number, ticket_id, total, due_on, status, invoice_payments(amount)")
    .eq("id", b.invoiceId)
    .maybeSingle();
  if (!inv) return reply(404, { error: "That invoice wasn't found." });
  if (inv.status !== "open") return reply(409, { error: "This invoice is void, so it can't be sent." });
  const paidCents = ((inv.invoice_payments ?? []) as { amount: number | string }[]).reduce((c, p) => c + Math.round(Number(p.amount) * 100), 0);
  const amountDue = Math.max(0, Math.round(Number(inv.total) * 100) - paidCents) / 100;
  const kind = b.kind === "reminder" ? "reminder" : "invoice";
  if (kind === "reminder" && amountDue <= 0) return reply(409, { error: "This invoice is paid in full, so there's nothing to remind them about." });

  const bcc = b.bcc && EMAIL.test(b.bcc.trim()) && b.bcc.trim().toLowerCase() !== to.toLowerCase() ? [b.bcc.trim()] : [];
  const fallbackName = `Invoice ${inv.number}.pdf`;
  const filename = (b.pdf?.filename ?? fallbackName).replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || fallbackName;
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
    .from("invoice_emails")
    .insert({
      invoice_id: inv.id,
      ticket_id: inv.ticket_id,
      invoice_number: inv.number,
      amount_due: amountDue,
      due_on: inv.due_on,
      to_email: to,
      subject,
      body: b.body ?? b.text,
      kind,
      method: "sent",
      provider_id: sent.id,
      sent_by: userId,
    })
    .select(COLUMNS)
    .single();
  if (error) return reply(200, { warning: `Sent, but it couldn't be logged: ${error.message}`, providerId: sent.id });
  return reply(200, { row });
});

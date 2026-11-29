// Shared by the edge functions that email customers.
//
// A person who connected their Gmail (google-mail function, "Sign in with
// Google") sends from it through the Gmail API, so the email comes from their
// own address and lands in their Sent folder. Anyone else falls back to the
// shared Resend address (RESEND_API_KEY + EMAIL_FROM) when that is set up.
// With neither, sending isn't ready and the app offers the person's own email
// app instead.
//
// Gmail refresh tokens are stored encrypted (AES-GCM) with MAIL_TOKEN_KEY, a
// random key that exists only in the edge function secrets.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";

export interface Attachment {
  filename: string;
  base64: string;
  contentType?: string;
}

export interface Mail {
  to: string[];
  bcc?: string[];
  replyTo?: string | null;
  fromName?: string;
  subject: string;
  html: string;
  text: string;
  attachments?: Attachment[];
}

/** A connected mailbox as my_mail_account() / signing_sender_mailbox() return it. */
export interface Mailbox {
  email: string;
  tokenCipher: string;
  provider: string;
}

export type Route = { via: "gmail"; mailbox: Mailbox } | { via: "resend" } | { via: "none"; reason: string };

export class MailError extends Error {
  constructor(
    message: string,
    public code: "not_configured" | "reconnect" | "send_failed",
  ) {
    super(message);
  }
}

// ---------- Encryption of stored tokens -------------------------------

/** Base64 in chunks, so a large PDF doesn't overflow the call stack. */
function b64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function tokenKey(): Promise<CryptoKey> {
  const raw = Deno.env.get("MAIL_TOKEN_KEY") ?? "";
  if (raw.length < 32) throw new MailError("The mailbox key (MAIL_TOKEN_KEY) isn't set yet. Run the Edge functions workflow once.", "not_configured");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptToken(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await tokenKey(), new TextEncoder().encode(plain)));
  return `v1:${b64(iv)}:${b64(ct)}`;
}

export async function decryptToken(cipher: string): Promise<string> {
  const [v, iv, ct] = cipher.split(":");
  if (v !== "v1" || !iv || !ct) throw new MailError("The saved Gmail connection is damaged. Connect Gmail again.", "reconnect");
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await tokenKey(), unb64(ct));
    return new TextDecoder().decode(plain);
  } catch (e) {
    if (e instanceof MailError) throw e;
    throw new MailError("The saved Gmail connection can't be read any more. Connect Gmail again.", "reconnect");
  }
}

/** Short random-looking signature for OAuth state, so a sign-in can only finish for the person who started it. */
export async function sign(data: string): Promise<string> {
  const raw = Deno.env.get("MAIL_TOKEN_KEY") ?? "";
  if (raw.length < 32) throw new MailError("The mailbox key (MAIL_TOKEN_KEY) isn't set yet. Run the Edge functions workflow once.", "not_configured");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(raw), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return b64(mac).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------- Google -----------------------------------------------------

export function googleProblem(): string | null {
  if (!Deno.env.get("GOOGLE_CLIENT_ID") || !Deno.env.get("GOOGLE_CLIENT_SECRET")) return "Google sign-in isn't set up yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).";
  if ((Deno.env.get("MAIL_TOKEN_KEY") ?? "").length < 32) return "The mailbox key (MAIL_TOKEN_KEY) isn't set yet. Run the Edge functions workflow once.";
  return null;
}

/** Trades the stored refresh token for a short-lived access token. */
export async function googleAccessToken(mailbox: Mailbox): Promise<string> {
  const refresh = await decryptToken(mailbox.tokenCipher);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: Deno.env.get("GOOGLE_CLIENT_ID") ?? "",
      client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "",
      refresh_token: refresh,
      grant_type: "refresh_token",
    }),
  });
  const out = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!res.ok || !out.access_token) {
    if (out.error === "invalid_grant") throw new MailError(`Google no longer accepts the connection for ${mailbox.email}. Connect Gmail again on the Email signature page.`, "reconnect");
    throw new MailError(`Google sign-in failed (${out.error ?? res.status}).`, "send_failed");
  }
  return out.access_token;
}

/** RFC 2047 encoding for headers that may hold accents or emoji. */
function encodeWord(s: string): string {
  // deno-lint-ignore no-control-regex
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(new TextEncoder().encode(s))}?=`;
}
const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const wrap = (s: string) => s.replace(/.{1,76}/g, "$&\r\n").trimEnd();
const utf8b64 = (s: string) => wrap(b64(new TextEncoder().encode(s)));

/** The email as a MIME message: text and HTML alternatives, plus attachments. */
export function buildMime(mail: Mail, fromEmail: string): string {
  const name = clean(mail.fromName ?? "").replace(/["<>]/g, "").slice(0, 80);
  const boundary = `jb_${crypto.randomUUID()}`;
  const alt = `jba_${crypto.randomUUID()}`;
  const head = [
    `From: ${name ? `${encodeWord(name) === name ? `"${name}"` : encodeWord(name)} <${fromEmail}>` : fromEmail}`,
    `To: ${mail.to.map(clean).join(", ")}`,
    ...(mail.bcc?.length ? [`Bcc: ${mail.bcc.map(clean).join(", ")}`] : []),
    ...(mail.replyTo && EMAIL.test(mail.replyTo.trim()) && mail.replyTo.trim().toLowerCase() !== fromEmail.toLowerCase() ? [`Reply-To: ${clean(mail.replyTo)}`] : []),
    `Subject: ${encodeWord(clean(mail.subject))}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];
  const parts = [
    `--${boundary}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
    `--${alt}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    utf8b64(mail.text),
    `--${alt}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    utf8b64(mail.html),
    `--${alt}--`,
  ];
  for (const a of mail.attachments ?? []) {
    const fname = clean(a.filename).replace(/["\\]/g, "");
    parts.push(
      `--${boundary}`,
      `Content-Type: ${a.contentType ?? "application/octet-stream"}; name="${fname}"`,
      `Content-Disposition: attachment; filename="${fname}"`,
      "Content-Transfer-Encoding: base64",
      "",
      wrap(a.base64.replace(/\s+/g, "")),
    );
  }
  parts.push(`--${boundary}--`, "");
  return [...head, "", ...parts].join("\r\n");
}

export async function sendViaGmail(mailbox: Mailbox, mail: Mail): Promise<string | null> {
  const access = await googleAccessToken(mailbox);
  const raw = b64(new TextEncoder().encode(buildMime(mail, mailbox.email))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw }),
  });
  const out = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string; status?: string } };
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new MailError(`Gmail refused the email (${out.error?.message ?? res.status}). Connect Gmail again on the Email signature page.`, "reconnect");
    throw new MailError(`Gmail didn't send it: ${out.error?.message ?? res.status}.`, "send_failed");
  }
  return out.id ?? null;
}

// ---------- Resend (shared company address) --------------------------

export function resendProblem(): string | null {
  const key = Deno.env.get("RESEND_API_KEY") ?? "";
  const from = Deno.env.get("EMAIL_FROM") ?? "";
  if (!key) return "The Resend key (RESEND_API_KEY) isn't set yet.";
  const bare = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim();
  if (!EMAIL.test(bare)) return "The from address (EMAIL_FROM) isn't set yet.";
  return null;
}

/** "Joe Browning" + "estimates@joebros.com" -> "Joe Browning <estimates@joebros.com>", with no characters that break the header. */
export function fromHeader(name: string, address: string): string {
  const n = name.replace(/[\r\n"<>]/g, "").trim().slice(0, 80);
  const m = /<([^>]+)>/.exec(address);
  const bare = (m ? m[1] : address).trim();
  return n ? `"${n}" <${bare}>` : address.trim();
}

export function resendMessage(mail: Mail): Record<string, unknown> {
  const msg: Record<string, unknown> = {
    from: fromHeader(mail.fromName ?? "", Deno.env.get("EMAIL_FROM") ?? ""),
    to: mail.to,
    subject: clean(mail.subject),
    html: mail.html,
    text: mail.text,
  };
  if (mail.bcc?.length) msg.bcc = mail.bcc;
  if (mail.replyTo && EMAIL.test(mail.replyTo.trim())) msg.reply_to = mail.replyTo.trim();
  if (mail.attachments?.length) {
    msg.attachments = mail.attachments.map((a) => ({ filename: a.filename, content: a.base64, ...(a.contentType ? { content_type: a.contentType } : {}) }));
  }
  return msg;
}

export async function sendViaResend(mail: Mail): Promise<string | null> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify(resendMessage(mail)),
  });
  const out = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) {
    const why = out.message ?? `Resend answered ${res.status}.`;
    const hint = /domain|verify/i.test(why) ? " Check the sending domain is verified in Resend." : "";
    throw new MailError(`The email wasn't sent: ${why}${hint}`, "send_failed");
  }
  return out.id ?? null;
}

// ---------- Choosing the route -----------------------------------------

/** The caller's own Gmail when connected (and Google is set up), else Resend, else nothing. */
export async function routeFor(asCaller: SupabaseClient | null, mailbox?: Mailbox | null): Promise<Route> {
  let box = mailbox ?? null;
  if (!box && asCaller) {
    const { data } = await asCaller.rpc("my_mail_account");
    box = (data as Mailbox | null) ?? null;
  }
  if (box && !googleProblem()) return { via: "gmail", mailbox: box };
  if (!resendProblem()) return { via: "resend" };
  if (box) return { via: "none", reason: googleProblem()! };
  return { via: "none", reason: "Connect your Gmail on the Email signature page to send from the app." };
}

/** What GET answers: whether sending works for this caller, and from where. */
export function statusOf(route: Route): Record<string, unknown> {
  if (route.via === "gmail") return { ready: true, via: "gmail", from: route.mailbox.email };
  if (route.via === "resend") return { ready: true, via: "resend", from: (/<([^>]+)>/.exec(Deno.env.get("EMAIL_FROM") ?? "")?.[1] ?? Deno.env.get("EMAIL_FROM") ?? "").trim() };
  return { ready: false, reason: route.reason };
}

export async function sendMail(route: Route, mail: Mail): Promise<{ id: string | null; via: "gmail" | "resend" }> {
  if (route.via === "gmail") return { id: await sendViaGmail(route.mailbox, mail), via: "gmail" };
  if (route.via === "resend") return { id: await sendViaResend(mail), via: "resend" };
  throw new MailError(route.reason, "not_configured");
}

/** Records the outcome on the caller's mailbox row (last used, or the error to show them). */
export async function noteMailbox(asCaller: SupabaseClient | null, userId: string | null, route: Route, error: string | null) {
  if (!asCaller || !userId || route.via !== "gmail") return;
  await asCaller
    .from("mail_accounts")
    .update(error ? { last_error: error.slice(0, 300) } : { last_used_at: new Date().toISOString(), last_error: null })
    .eq("profile_id", userId);
}

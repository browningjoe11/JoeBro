// Supabase Edge Function: google-mail
//
// Connects a person's own Gmail so the app can send customer emails from it
// ("Sign in with Google", asking only for permission to send email). The
// Google refresh token is encrypted with MAIL_TOKEN_KEY before it is stored
// in mail_accounts, and only the edge functions can decrypt it.
//
// Needs Edge Function secrets (copied from GitHub secrets by
// .github/workflows/functions.yml):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   a Google Cloud "Web application"
//                                            OAuth client with the Gmail API on
//   MAIL_TOKEN_KEY                           random; the workflow makes one
//
// GET                                   -> { configured, reason?, account }
// POST { action: "start", redirectUri } -> { url }   (send the browser there)
// POST { action: "finish", code, state, redirectUri } -> { account }
// POST { action: "test" }               -> { sent: true, to }
// POST { action: "disconnect" }         -> { ok: true }
import { callerFrom, cors, ALLOWED_ORIGINS } from "../_shared/http.ts";
import { decryptToken, encryptToken, GMAIL_SCOPE, googleProblem, MailError, sendViaGmail, sign, type Mailbox } from "../_shared/mailer.ts";

const CALLBACK_PATH = "/connect/google";
const ACCOUNT = "email, provider, connected_at, last_used_at, last_error";

/** Google only sends people back to the app's own callback page. */
function goodRedirect(uri: unknown): string | null {
  if (typeof uri !== "string") return null;
  try {
    const u = new URL(uri);
    if (u.pathname !== CALLBACK_PATH || u.search || u.hash) return null;
    return ALLOWED_ORIGINS.some((re) => re.test(u.origin)) ? `${u.origin}${CALLBACK_PATH}` : null;
  } catch {
    return null;
  }
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  try {
    const part = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), "=")), (c) => c.charCodeAt(0))));
  } catch {
    return {};
  }
}

Deno.serve(async (req) => {
  const headers = { ...cors(req.headers.get("Origin")), "Content-Type": "application/json" };
  const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers });

  const caller = await callerFrom(req);
  if (!caller) return reply(401, { error: "Please sign in again." });
  const { db, userId } = caller;
  const problem = googleProblem();

  const account = async () => (await db.from("mail_accounts").select(ACCOUNT).eq("profile_id", userId).maybeSingle()).data ?? null;

  if (req.method === "GET") return reply(200, { configured: !problem, ...(problem ? { reason: problem } : {}), account: await account() });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  const { data: me } = await db.from("profiles").select("active").eq("id", userId).maybeSingle();
  if (!me?.active) return reply(403, { error: "Your login is switched off." });

  let b: { action?: string; redirectUri?: string; code?: string; state?: string };
  try {
    b = await req.json();
  } catch {
    return reply(400, { error: "Send JSON." });
  }

  try {
    if (b.action === "disconnect") {
      const { data: row } = await db.rpc("my_mail_account");
      const box = row as Mailbox | null;
      if (box && !problem) {
        // Best effort: tell Google to forget the permission too.
        try {
          const refresh = await decryptToken(box.tokenCipher);
          await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refresh)}`, { method: "POST" });
        } catch { /* already gone or unreadable */ }
      }
      const { error } = await db.from("mail_accounts").delete().eq("profile_id", userId);
      if (error) return reply(400, { error: error.message });
      return reply(200, { ok: true });
    }

    if (problem) return reply(503, { error: problem, code: "not_configured" });

    if (b.action === "start") {
      const redirect = goodRedirect(b.redirectUri);
      if (!redirect) return reply(400, { error: "That return address isn't allowed." });
      const payload = btoa(JSON.stringify({ u: userId, e: Date.now() + 10 * 60_000, n: crypto.randomUUID() })).replace(/=+$/, "");
      const state = `${payload}.${await sign(payload)}`;
      const params = new URLSearchParams({
        client_id: Deno.env.get("GOOGLE_CLIENT_ID")!,
        redirect_uri: redirect,
        response_type: "code",
        scope: `openid email ${GMAIL_SCOPE}`,
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "false",
        state,
      });
      return reply(200, { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
    }

    if (b.action === "finish") {
      const redirect = goodRedirect(b.redirectUri);
      if (!redirect || !b.code || !b.state) return reply(400, { error: "The Google sign-in came back incomplete. Try Connect Gmail again." });
      const [payload, mac] = b.state.split(".");
      if (!payload || mac !== (await sign(payload))) return reply(400, { error: "That Google sign-in wasn't started here. Try Connect Gmail again." });
      const st = JSON.parse(atob(payload)) as { u: string; e: number };
      if (st.u !== userId) return reply(403, { error: "That Google sign-in was started by another login." });
      if (Date.now() > st.e) return reply(400, { error: "The Google sign-in took too long. Try Connect Gmail again." });

      const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code: b.code,
          client_id: Deno.env.get("GOOGLE_CLIENT_ID")!,
          client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET")!,
          redirect_uri: redirect,
          grant_type: "authorization_code",
        }),
      });
      const tok = (await res.json().catch(() => ({}))) as { refresh_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string };
      if (!res.ok) return reply(400, { error: `Google didn't finish the sign-in (${tok.error_description ?? tok.error ?? res.status}). Try again.` });
      const scopes = (tok.scope ?? "").split(/\s+/);
      if (!scopes.includes(GMAIL_SCOPE)) return reply(400, { error: "Google didn't give permission to send email. Try again and tick the \"Send email on your behalf\" box.", code: "scope" });
      if (!tok.refresh_token) return reply(400, { error: "Google didn't give a lasting permission. Remove the app at myaccount.google.com/permissions and connect again." });
      const claims = decodeJwtPayload(tok.id_token ?? "");
      const email = String(claims.email ?? "").trim().toLowerCase();
      if (!email || claims.email_verified === false) return reply(400, { error: "Google didn't say which email address this is." });

      const cipher = await encryptToken(tok.refresh_token);
      await db.from("mail_accounts").delete().eq("profile_id", userId);
      const { error } = await db.from("mail_accounts").insert({ profile_id: userId, provider: "google", email, token_cipher: cipher, scopes: scopes.join(" ") });
      if (error) return reply(400, { error: `Connected, but it couldn't be saved: ${error.message}` });
      return reply(200, { account: await account() });
    }

    if (b.action === "test") {
      const { data: row } = await db.rpc("my_mail_account");
      const box = row as Mailbox | null;
      if (!box) return reply(400, { error: "Connect your Gmail first." });
      await sendViaGmail(box, {
        to: [box.email],
        subject: "Test from the Rays FIXITOL app",
        text: "This test came from the Rays FIXITOL app. Customer emails you send from the app will come from this address and show in your Sent folder.",
        html: '<p style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1b2826">This test came from the Rays FIXITOL app. Customer emails you send from the app will come from this address and show in your Sent folder.</p>',
      });
      await db.from("mail_accounts").update({ last_used_at: new Date().toISOString(), last_error: null }).eq("profile_id", userId);
      return reply(200, { sent: true, to: box.email });
    }

    return reply(400, { error: "Unknown action." });
  } catch (e) {
    if (e instanceof MailError) {
      await db.from("mail_accounts").update({ last_error: e.message.slice(0, 300) }).eq("profile_id", userId);
      return reply(e.code === "not_configured" ? 503 : 502, { error: e.message, code: e.code });
    }
    return reply(500, { error: (e as Error).message });
  }
});

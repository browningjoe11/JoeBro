import type { SupabaseClient } from "@supabase/supabase-js";
import type { MailAccount, MailboxBackend } from "./types";

const FUNCTION = "google-mail";

type Row = { email: string; provider: "google"; connected_at: string; last_used_at: string | null; last_error: string | null };
const toAccount = (r: Row | null | undefined): MailAccount | null =>
  r ? { email: r.email, provider: r.provider, connectedAt: r.connected_at, lastUsedAt: r.last_used_at, lastError: r.last_error } : null;

async function failure(error: unknown): Promise<Error> {
  const context = (error as { context?: Response }).context;
  let message = error instanceof Error ? error.message : String(error);
  try {
    const body = context ? await context.json() : null;
    if (body?.error) message = body.error;
  } catch {
    /* keep the generic message */
  }
  if (/Failed to send a request|FunctionsFetchError|404/i.test(message)) return new Error("The Gmail connection service isn't deployed yet.");
  return new Error(message);
}

/** The person's own Gmail connection, through the google-mail edge function. */
export function supabaseMailbox(sb: SupabaseClient): MailboxBackend {
  async function call<T>(body?: Record<string, unknown>): Promise<T> {
    const { data, error } = await sb.functions.invoke(FUNCTION, body ? { body } : { method: "GET" });
    if (error) throw await failure(error);
    return data as T;
  }
  return {
    async status() {
      try {
        const d = await call<{ configured?: boolean; reason?: string; account?: Row | null }>();
        return { configured: !!d.configured, reason: d.reason, account: toAccount(d.account) };
      } catch (e) {
        return { configured: false, reason: (e as Error).message, account: null };
      }
    },
    async startConnect(redirectUri) {
      return (await call<{ url: string }>({ action: "start", redirectUri })).url;
    },
    async finishConnect(input) {
      const d = await call<{ account: Row }>({ action: "finish", ...input });
      return toAccount(d.account)!;
    },
    async sendTest() {
      return (await call<{ to: string }>({ action: "test" })).to;
    },
    async disconnect() {
      await call({ action: "disconnect" });
    },
  };
}

// Small helpers shared by the edge functions: CORS for the app's own origins,
// the Supabase public key, and a client that acts as the signed-in caller.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export const ALLOWED_ORIGINS = [/^https:\/\/([a-z0-9-]+\.)?joebro-8dc\.pages\.dev$/, /^http:\/\/localhost(:\d+)?$/];

export function cors(origin: string | null, methods = "GET, POST, OPTIONS") {
  const ok = origin && ALLOWED_ORIGINS.some((re) => re.test(origin));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : "https://joebro-8dc.pages.dev",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": methods,
    Vary: "Origin",
  };
}

export function envKey(classic: string, json: string): string | undefined {
  const plain = Deno.env.get(classic);
  if (plain) return plain;
  try {
    const all = JSON.parse(Deno.env.get(json) ?? "{}") as Record<string, string>;
    return all.default ?? Object.values(all)[0];
  } catch {
    return undefined;
  }
}

export function publicKey(): string | undefined {
  return envKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
}

/** A client that queries as the person whose token came with the request, or null without one. */
export async function callerFrom(req: Request): Promise<{ db: SupabaseClient; userId: string } | null> {
  const key = publicKey();
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!key || !token) return null;
  const db = createClient(Deno.env.get("SUPABASE_URL")!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data } = await db.auth.getUser(token);
  if (!data?.user) return null;
  return { db, userId: data.user.id };
}

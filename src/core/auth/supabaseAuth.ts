import { isAuthRetryableFetchError, type Session as SbSession, type SupabaseClient } from "@supabase/supabase-js";
import { ALL_ROLES, type Role } from "../modules";
import type { AuthClient, Profile, Session } from "./types";

const toSession = (s: SbSession | null): Session | null => (s ? { userId: s.user.id, email: s.user.email ?? null } : null);

/** Friendlier wording for the errors people actually hit. */
function explain(message: string): string {
  if (/invalid login credentials/i.test(message)) return "That email and password don't match. Try again or use an email link.";
  if (/email not confirmed/i.test(message)) return "Confirm your email first, using the link we sent you.";
  if (/signups not allowed|user not found/i.test(message)) return "There's no account for that email. Ask an admin to add you.";
  if (/rate limit|too many/i.test(message)) return "Too many tries. Wait a few minutes and try again.";
  return message;
}

/*
 * No signal (L2d): a tech opening the app at a job site with no signal still
 * needs My Day. When the hour-long sign-in token has run out and can't be
 * renewed offline, Supabase keeps the saved sign-in but reports no session, so
 * the app would show the sign-in screen. We remember who was signed in (and
 * their profile) on this phone and keep them in until signal returns or they
 * sign out. The database still checks every request, so this only affects
 * which screens show.
 */
const IDENTITY_KEY = "joebros.offline.identity";
const PROFILE_KEY = "joebros.offline.profile.";

function remember(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked: offline sign-in just won't be available.
  }
}

function recall<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** True while Supabase still holds a saved sign-in on this phone (it drops it on a real sign-out or a dead token). */
function hasStoredSignIn(sb: SupabaseClient): boolean {
  try {
    const key = (sb.auth as unknown as { storageKey?: string }).storageKey;
    return !!key && localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/** The person remembered on this phone, when the saved sign-in is still there but can't be renewed right now. */
function offlineSession(sb: SupabaseClient): Session | null {
  const s = recall<Session>(IDENTITY_KEY);
  return s && typeof s.userId === "string" && hasStoredSignIn(sb) ? s : null;
}

export function supabaseAuth(sb: SupabaseClient): AuthClient {
  return {
    async getSession() {
      const { data, error } = await sb.auth.getSession();
      if (data.session) {
        const s = toSession(data.session);
        remember(IDENTITY_KEY, s);
        return s;
      }
      // Couldn't renew the sign-in because there's no signal: stay signed in on this phone.
      if (error && isAuthRetryableFetchError(error)) return offlineSession(sb);
      return null;
    },
    onChange(callback) {
      // Supabase warns against calling it from inside this callback, so only pass the session on.
      const { data } = sb.auth.onAuthStateChange((event, session) => {
        if (session) {
          const s = toSession(session);
          remember(IDENTITY_KEY, s);
          return callback(s);
        }
        if (event === "SIGNED_OUT") {
          remember(IDENTITY_KEY, null);
          return callback(null);
        }
        // "No session yet" at start-up while the saved sign-in is still there means the renewal failed (no signal).
        callback(offlineSession(sb));
      });
      return () => data.subscription.unsubscribe();
    },
    async signInWithPassword(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      return error ? explain(error.message) : null;
    },
    async sendSignInLink(email) {
      const { error } = await sb.auth.signInWithOtp({
        email,
        // Accounts are added by an admin; the sign-in screen never creates one.
        options: { shouldCreateUser: false, emailRedirectTo: window.location.origin + window.location.pathname },
      });
      return error ? explain(error.message) : null;
    },
    async signOut() {
      remember(IDENTITY_KEY, null);
      try {
        Object.keys(localStorage)
          .filter((k) => k.startsWith(PROFILE_KEY))
          .forEach((k) => localStorage.removeItem(k));
      } catch {
        // Storage blocked: nothing was saved.
      }
      // With no signal the server can't be told, but the saved sign-in on this phone is still removed.
      await sb.auth.signOut({ scope: navigator.onLine === false ? "local" : "global" }).catch(() => sb.auth.signOut({ scope: "local" }));
    },
    async loadProfile(userId) {
      const { data, error } = await sb.from("profiles").select("id, email, full_name, role, active, hidden_modules").eq("id", userId).maybeSingle();
      if (error) {
        // No signal: use the profile saved the last time it loaded on this phone.
        const saved = recall<Profile>(PROFILE_KEY + userId);
        if (saved && saved.id === userId) return saved;
        throw new Error(error.message);
      }
      if (!data || !ALL_ROLES.includes(data.role as Role)) {
        remember(PROFILE_KEY + userId, null);
        return null;
      }
      const profile = { id: data.id, email: data.email, fullName: data.full_name, role: data.role as Role, active: data.active, hiddenModules: data.hidden_modules ?? [] } satisfies Profile;
      remember(PROFILE_KEY + userId, profile);
      return profile;
    },
  };
}

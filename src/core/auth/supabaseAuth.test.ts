import { AuthRetryableFetchError, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseAuth } from "./supabaseAuth";

/** Just enough of the Supabase client for sign-in and the profile query. */
function fakeSupabase() {
  const state = {
    session: null as null | { user: { id: string; email: string } },
    sessionError: null as unknown,
    profile: { data: null as unknown, error: null as null | { message: string } },
    onChange: null as null | ((event: string, session: unknown) => void),
  };
  const sb = {
    auth: {
      storageKey: "sb-test-auth-token",
      getSession: async () => ({ data: { session: state.session }, error: state.sessionError }),
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        state.onChange = cb;
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
      signOut: vi.fn(async () => ({ error: null })),
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => state.profile }) }) }),
  };
  return { sb: sb as unknown as SupabaseClient, state, signOut: sb.auth.signOut };
}

const ROSA = { id: "user-rosa", email: "rosa@example.com", full_name: "Rosa Tech", role: "technician", active: true };

beforeEach(() => localStorage.clear());

describe("staying signed in with no signal (L2d)", () => {
  it("keeps the person signed in when the sign-in can't be renewed for lack of signal", async () => {
    const { sb, state } = fakeSupabase();
    const auth = supabaseAuth(sb);
    state.session = { user: { id: "user-rosa", email: "rosa@example.com" } };
    expect(await auth.getSession()).toEqual({ userId: "user-rosa", email: "rosa@example.com" });

    // An hour later, at a site with no signal: Supabase still holds the sign-in but can't renew it.
    localStorage.setItem("sb-test-auth-token", "{}");
    state.session = null;
    state.sessionError = new AuthRetryableFetchError("Failed to fetch", 0);
    expect(await auth.getSession()).toEqual({ userId: "user-rosa", email: "rosa@example.com" });
  });

  it("signs out for real when the sign-in is gone or the person signs out", async () => {
    const { sb, state, signOut } = fakeSupabase();
    const auth = supabaseAuth(sb);
    state.session = { user: { id: "user-rosa", email: "rosa@example.com" } };
    await auth.getSession();

    // Supabase dropped the saved sign-in (dead token): no offline pass.
    state.session = null;
    state.sessionError = new AuthRetryableFetchError("Failed to fetch", 0);
    expect(await auth.getSession()).toBeNull();

    localStorage.setItem("sb-test-auth-token", "{}");
    const seen: unknown[] = [];
    auth.onChange((s) => seen.push(s));
    state.onChange!("INITIAL_SESSION", null);
    state.onChange!("SIGNED_OUT", null);
    state.onChange!("INITIAL_SESSION", null);
    expect(seen).toEqual([{ userId: "user-rosa", email: "rosa@example.com" }, null, null]);

    await auth.signOut();
    expect(signOut).toHaveBeenCalled();
  });

  it("uses the profile saved on this phone when it can't load", async () => {
    const { sb, state } = fakeSupabase();
    const auth = supabaseAuth(sb);
    state.profile = { data: ROSA, error: null };
    expect((await auth.loadProfile("user-rosa"))?.role).toBe("technician");

    state.profile = { data: null, error: { message: "TypeError: Failed to fetch" } };
    expect(await auth.loadProfile("user-rosa")).toEqual({ id: "user-rosa", email: "rosa@example.com", fullName: "Rosa Tech", role: "technician", active: true, hiddenModules: [] });
    await expect(auth.loadProfile("someone-else")).rejects.toThrow("Failed to fetch");

    // Signing out forgets it.
    await auth.signOut();
    await expect(auth.loadProfile("user-rosa")).rejects.toThrow("Failed to fetch");
  });
});

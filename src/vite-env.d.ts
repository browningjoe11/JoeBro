/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Supabase project URL. Defaults to the Rays FIXITOL project. */
  readonly VITE_SUPABASE_URL?: string;
  /** Supabase publishable (public) key. Without it the app runs in preview mode with no sign-in. */
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** Free OpenRouteService key for real drive times when optimizing routes. Without it, drives are estimated from distance. */
  readonly VITE_ORS_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

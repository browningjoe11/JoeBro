// "Send from my Gmail": each login can connect their own Gmail with Google
// sign-in, and customer emails then go out from it (google-mail edge function,
// table mail_accounts). The token stays on the server, encrypted.

/** A connected mailbox, as the person (or an admin) sees it. Never holds the token. */
export interface MailAccount {
  email: string;
  provider: "google";
  connectedAt: string;
  lastUsedAt: string | null;
  /** The last sending problem, e.g. Google asked to connect again. */
  lastError: string | null;
}

export interface MailboxStatus {
  /** True once Google sign-in is set up on the server (GOOGLE_CLIENT_ID/SECRET). */
  configured: boolean;
  reason?: string;
  account: MailAccount | null;
}

export interface MailboxBackend {
  status(): Promise<MailboxStatus>;
  /** The Google sign-in address to send the browser to. */
  startConnect(redirectUri: string): Promise<string>;
  /** Finishes the sign-in when Google sends the person back with a code. */
  finishConnect(input: { code: string; state: string; redirectUri: string }): Promise<MailAccount>;
  /** Sends a test email to the connected address; answers that address. */
  sendTest(): Promise<string>;
  disconnect(): Promise<void>;
}

/** The page Google sends people back to; must match the Google Cloud OAuth client's redirect URIs. */
export const GOOGLE_CALLBACK_PATH = "/connect/google";

export function googleRedirectUri(origin: string = typeof window === "undefined" ? "" : window.location.origin): string {
  return `${origin}${GOOGLE_CALLBACK_PATH}`;
}

/** Roles that email customers from the app, so the first-login setup asks them to connect. */
export const MAIL_SENDER_ROLES = ["admin", "sales", "operations"] as const;

const SETUP_KEY = "joebro.setup.mail.";
/** Where the browser remembers that a login finished or skipped the first-login setup. */
export function setupDone(userId: string): boolean {
  try {
    return localStorage.getItem(SETUP_KEY + userId) === "1";
  } catch {
    return false;
  }
}
export function markSetupDone(userId: string) {
  try {
    localStorage.setItem(SETUP_KEY + userId, "1");
  } catch {
    /* private window: the setup just shows again next time */
  }
}

/** Where to go after the Google sign-in finishes. */
const RETURN_KEY = "joebro.connect.return";
export function rememberReturn(path: string) {
  try {
    sessionStorage.setItem(RETURN_KEY, path.startsWith("/") && !path.startsWith("//") ? path : "/");
  } catch {
    /* falls back to the home page */
  }
}
export function takeReturn(): string {
  try {
    const p = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    return p && p.startsWith("/") && !p.startsWith("//") ? p : "/";
  } catch {
    return "/";
  }
}

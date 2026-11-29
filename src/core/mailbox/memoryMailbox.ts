import type { MailAccount, MailboxBackend } from "./types";

export interface MemoryMailboxOptions {
  /** Pretend Google sign-in is set up (tests). Preview mode leaves it off. */
  configured?: boolean;
  account?: MailAccount | null;
  /** The address the pretend Google sign-in connects. */
  connects?: string;
}

/** A pretend mailbox for preview mode and tests: "Google" answers at once with a fixed address. */
export function memoryMailbox(opts: MemoryMailboxOptions = {}) {
  const configured = opts.configured ?? false;
  let account: MailAccount | null = opts.account ?? null;
  const sentTests: string[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));

  const backend: MailboxBackend = {
    async status() {
      await tick();
      return { configured, ...(configured ? {} : { reason: "Google sign-in isn't set up in preview." }), account: account && { ...account } };
    },
    async startConnect(redirectUri) {
      await tick();
      if (!configured) throw new Error("Google sign-in isn't set up yet.");
      return `${redirectUri}?code=memory-code&state=memory-state`;
    },
    async finishConnect({ code, state }) {
      await tick();
      if (code !== "memory-code" || state !== "memory-state") throw new Error("That Google sign-in wasn't started here. Try Connect Gmail again.");
      account = { email: opts.connects ?? "me@gmail.com", provider: "google", connectedAt: new Date().toISOString(), lastUsedAt: null, lastError: null };
      return { ...account };
    },
    async sendTest() {
      await tick();
      if (!account) throw new Error("Connect your Gmail first.");
      sentTests.push(account.email);
      account = { ...account, lastUsedAt: new Date().toISOString(), lastError: null };
      return account.email;
    },
    async disconnect() {
      await tick();
      account = null;
    },
  };
  return { backend, sentTests };
}

import { createContext, useContext, type ReactNode } from "react";
import type { MailboxBackend } from "./types";

const MailboxContext = createContext<MailboxBackend | null>(null);

/** Gives screens the signed-in person's own Gmail connection. */
export function MailboxProvider({ backend, children }: { backend: MailboxBackend; children: ReactNode }) {
  return <MailboxContext.Provider value={backend}>{children}</MailboxContext.Provider>;
}

export function useMailbox(): MailboxBackend {
  const ctx = useContext(MailboxContext);
  if (!ctx) throw new Error("useMailbox must be used inside <MailboxProvider>");
  return ctx;
}

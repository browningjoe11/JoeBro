import { createContext, useContext, type ReactNode } from "react";
import type { EmailBackend } from "./types";

const EmailContext = createContext<EmailBackend | null>(null);

/** Gives screens the email templates, the email log and the send service. */
export function EmailProvider({ backend, children }: { backend: EmailBackend; children: ReactNode }) {
  return <EmailContext.Provider value={backend}>{children}</EmailContext.Provider>;
}

export function useEmail(): EmailBackend {
  const ctx = useContext(EmailContext);
  if (!ctx) throw new Error("useEmail must be used inside <EmailProvider>");
  return ctx;
}

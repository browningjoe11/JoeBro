import { createContext, useContext, type ReactNode } from "react";
import type { InvoicesBackend } from "./types";

const InvoicesContext = createContext<InvoicesBackend | null>(null);

/** Gives screens the invoices (I1): the Invoicing module and the ticket screen. */
export function InvoicesProvider({ backend, children }: { backend: InvoicesBackend; children: ReactNode }) {
  return <InvoicesContext.Provider value={backend}>{children}</InvoicesContext.Provider>;
}

export function useInvoices(): InvoicesBackend {
  const ctx = useContext(InvoicesContext);
  if (!ctx) throw new Error("useInvoices must be used inside <InvoicesProvider>");
  return ctx;
}

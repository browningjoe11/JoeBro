import { createContext, useContext, type ReactNode } from "react";
import type { UpsellsBackend } from "./types";

const UpsellsContext = createContext<UpsellsBackend | null>(null);

/** Gives screens the onsite upsells (M2): My Day and the ticket screen now, the completion report and invoices later. */
export function UpsellsProvider({ backend, children }: { backend: UpsellsBackend; children: ReactNode }) {
  return <UpsellsContext.Provider value={backend}>{children}</UpsellsContext.Provider>;
}

export function useUpsells(): UpsellsBackend {
  const ctx = useContext(UpsellsContext);
  if (!ctx) throw new Error("useUpsells must be used inside <UpsellsProvider>");
  return ctx;
}

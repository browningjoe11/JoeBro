import { createContext, useContext, type ReactNode } from "react";
import type { CompletionBackend } from "./types";

const CompletionContext = createContext<CompletionBackend | null>(null);

/** Gives screens the completion reports (M4): My Day and the ticket screen now, the review queue (R1) next. */
export function CompletionProvider({ backend, children }: { backend: CompletionBackend; children: ReactNode }) {
  return <CompletionContext.Provider value={backend}>{children}</CompletionContext.Provider>;
}

export function useCompletion(): CompletionBackend {
  const ctx = useContext(CompletionContext);
  if (!ctx) throw new Error("useCompletion must be used inside <CompletionProvider>");
  return ctx;
}

/** The backend when one is provided, else null (for small add-ons that can quietly hide). */
export function useOptionalCompletion(): CompletionBackend | null {
  return useContext(CompletionContext);
}

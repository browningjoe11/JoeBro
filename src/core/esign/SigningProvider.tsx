import { createContext, useContext, type ReactNode } from "react";
import type { SigningBackend } from "./types";

const SigningContext = createContext<SigningBackend | null>(null);

/** Gives screens the signing links and signed records (S7). */
export function SigningProvider({ backend, children }: { backend: SigningBackend; children: ReactNode }) {
  return <SigningContext.Provider value={backend}>{children}</SigningContext.Provider>;
}

export function useSigning(): SigningBackend {
  const ctx = useContext(SigningContext);
  if (!ctx) throw new Error("useSigning must be used inside <SigningProvider>");
  return ctx;
}

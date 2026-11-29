import { createContext, useContext, type ReactNode } from "react";
import type { NoticeBackend } from "./types";

const NoticeContext = createContext<NoticeBackend | null>(null);

/** Gives screens the day notice log and send service (O5). */
export function NoticeProvider({ backend, children }: { backend: NoticeBackend; children: ReactNode }) {
  return <NoticeContext.Provider value={backend}>{children}</NoticeContext.Provider>;
}

export function useNotices(): NoticeBackend {
  const ctx = useContext(NoticeContext);
  if (!ctx) throw new Error("useNotices must be used inside <NoticeProvider>");
  return ctx;
}

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CompletionBackend, CompletionReport, JobScope, ReportItem, ReportPhoto, ReviewDecision } from "./types";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const COLUMNS = "id, ticket_id, number, source, scope, scope_notes, notes, photos, completed_by, completed_at";

function fail(error: { message: string } | null): void {
  if (!error) return;
  if (/row-level security|permission denied/i.test(error.message)) throw new Error("You can't complete this job.");
  throw new Error(error.message);
}

const toScope = (raw: unknown): JobScope => {
  const r = (raw ?? {}) as Row;
  return {
    source: s(r.source),
    notes: s(r.notes),
    items: Array.isArray(r.items) ? (r.items as JobScope["items"]) : [],
  };
};

const toReport = (r: Row): CompletionReport => ({
  id: s(r.id),
  ticketId: s(r.ticket_id),
  number: Number(r.number),
  source: s(r.source),
  scope: Array.isArray(r.scope) ? (r.scope as ReportItem[]) : [],
  scopeNotes: s(r.scope_notes),
  notes: s(r.notes),
  photos: Array.isArray(r.photos) ? (r.photos as ReportPhoto[]) : [],
  completedBy: (r.completed_by as string | null) ?? null,
  completedAt: s(r.completed_at),
});

const REVIEW_COLUMNS = "id, ticket_id, report_id, decision, notes, checked, decided_by, decided_at";
const toReview = (r: Row): ReviewDecision => ({
  id: s(r.id),
  ticketId: s(r.ticket_id),
  reportId: (r.report_id as string | null) ?? null,
  decision: r.decision === "approved" ? "approved" : "sent_back",
  notes: s(r.notes),
  checked: Array.isArray(r.checked) ? (r.checked as string[]) : [],
  decidedBy: (r.decided_by as string | null) ?? null,
  decidedAt: s(r.decided_at),
});

/** Completion reports in Supabase. Writing goes only through complete_job, which also moves the ticket to Review. */
export function supabaseCompletion(sb: SupabaseClient): CompletionBackend {
  return {
    async scope(ticketId) {
      const { data, error } = await sb.rpc("job_scope", { p_ticket: ticketId });
      fail(error);
      return toScope(data);
    },
    async list(ticketId) {
      const { data, error } = await sb.from("completion_reports").select(COLUMNS).eq("ticket_id", ticketId).order("number", { ascending: false });
      fail(error);
      return ((data ?? []) as Row[]).map(toReport);
    },
    async complete(input) {
      const { data, error } = await sb.rpc("complete_job", {
        p_ticket: input.ticketId,
        p_done: input.done,
        p_notes: input.notes,
      });
      fail(error);
      const id = s((data as Row | null)?.id);
      const { data: row, error: e2 } = await sb.from("completion_reports").select(COLUMNS).eq("id", id).maybeSingle();
      fail(e2);
      if (!row) throw new Error("The report was saved but couldn't be loaded. Refresh the page.");
      return toReport(row as Row);
    },
    async reviews(ticketId) {
      const { data, error } = await sb.from("review_decisions").select(REVIEW_COLUMNS).eq("ticket_id", ticketId).order("decided_at", { ascending: false });
      fail(error);
      return ((data ?? []) as Row[]).map(toReview);
    },
    async review(input) {
      const { data, error } = await sb.rpc("review_job", {
        p_ticket: input.ticketId,
        p_decision: input.decision,
        p_notes: input.notes,
        p_checked: input.checked,
      });
      fail(error);
      const id = s((data as Row | null)?.id);
      const { data: row, error: e2 } = await sb.from("review_decisions").select(REVIEW_COLUMNS).eq("id", id).maybeSingle();
      fail(e2);
      if (!row) throw new Error("The decision was saved but couldn't be loaded. Refresh the page.");
      return toReview(row as Row);
    },
  };
}

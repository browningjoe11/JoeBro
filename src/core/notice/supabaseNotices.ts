import type { SupabaseClient } from "@supabase/supabase-js";
import { functionError } from "../email/supabaseEmail";
import type { NoticeBackend, SentNotice } from "./types";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const FUNCTION = "send-day-notices";
const COLUMNS = "id, event_id, ticket_id, notice_date, arrival_start, arrival_end, to_email, subject, method, sent_by, sent_at";

export const toNotice = (r: Row): SentNotice => ({
  id: s(r.id),
  eventId: (r.event_id as string | null) ?? null,
  ticketId: s(r.ticket_id),
  noticeDate: s(r.notice_date),
  arrivalStart: s(r.arrival_start),
  arrivalEnd: s(r.arrival_end),
  to: s(r.to_email),
  subject: s(r.subject),
  method: r.method === "manual" ? "manual" : "sent",
  sentBy: (r.sent_by as string | null) ?? null,
  sentAt: s(r.sent_at),
});

function fail(error: { message: string } | null): void {
  if (!error) return;
  if (/day_notices_to_shape/.test(error.message)) throw new Error("One of the addresses doesn't look like an email address.");
  if (/row-level security|permission denied/i.test(error.message)) throw new Error("Your role can't do that.");
  throw new Error(error.message);
}

export function supabaseNotices(sb: SupabaseClient): NoticeBackend {
  return {
    async status() {
      try {
        const { data, error } = await sb.functions.invoke(FUNCTION, { method: "GET" });
        if (error) throw error;
        return { ready: !!data?.ready, reason: data?.reason, via: data?.via, from: data?.from };
      } catch (e) {
        const err = await functionError(e);
        return { ready: false, reason: err.message };
      }
    },
    async send(req) {
      const { data, error } = await sb.functions.invoke(FUNCTION, { body: req });
      if (error) throw await functionError(error);
      if (data?.error) throw new Error(data.error);
      const sent = ((data?.rows ?? []) as Row[]).map(toNotice);
      return data?.warning ? { sent, warning: String(data.warning) } : { sent };
    },
    async logManual(list, actorId) {
      if (list.length === 0) return [];
      const { data, error } = await sb
        .from("day_notices")
        .insert(
          list.map((m) => ({
            event_id: m.eventId,
            ticket_id: m.ticketId,
            notice_date: m.noticeDate,
            arrival_start: m.arrivalStart,
            arrival_end: m.arrivalEnd,
            to_email: m.to.trim(),
            subject: m.subject,
            body: m.body,
            method: "manual",
            sent_by: actorId,
          })),
        )
        .select(COLUMNS);
      fail(error);
      return (data ?? []).map((r) => toNotice(r as Row));
    },
    async forDay(dateKey) {
      const { data, error } = await sb.from("day_notices").select(COLUMNS).eq("notice_date", dateKey).order("sent_at", { ascending: false });
      fail(error);
      return (data ?? []).map((r) => toNotice(r as Row));
    },
  };
}

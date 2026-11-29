import { EmailNotReadyError, isEmail } from "../email/types";
import type { NoticeBackend, NoticeMessage, SendNoticesRequest, SentNotice } from "./types";

export interface MemoryNoticeOptions {
  /** Pretend the email service is set up (tests); preview mode leaves it off. */
  ready?: boolean;
  /** Called after each logged notice, so preview tickets can show it on their timeline. */
  onLogged?: (n: SentNotice) => void | Promise<void>;
}

/** Day notices kept in memory for preview mode and tests. Same rules as the database. */
export function memoryNotices(opts: MemoryNoticeOptions = {}) {
  const log: SentNotice[] = [];
  const outbox: SendNoticesRequest["notices"] = [];
  let n = 0;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  async function add(list: NoticeMessage[], method: SentNotice["method"], actorId: string | null): Promise<SentNotice[]> {
    for (const m of list) if (!isEmail(m.to)) throw new Error(`${m.to || "A customer"} doesn't look like an email address.`);
    const rows: SentNotice[] = [];
    for (const m of list) {
      const row: SentNotice = {
        id: `notice-${++n}`,
        eventId: m.eventId,
        ticketId: m.ticketId,
        noticeDate: m.noticeDate,
        arrivalStart: m.arrivalStart,
        arrivalEnd: m.arrivalEnd,
        to: m.to.trim(),
        subject: m.subject,
        method,
        sentBy: actorId,
        sentAt: new Date(Date.now() + n).toISOString(),
      };
      log.unshift(row);
      rows.push(row);
      await opts.onLogged?.(row);
    }
    return structuredClone(rows);
  }

  const backend: NoticeBackend = {
    async status() {
      await tick();
      return opts.ready ? { ready: true } : { ready: false, reason: "Preview mode doesn't send email." };
    },
    async send(req, actorId) {
      await tick();
      if (!opts.ready) throw new EmailNotReadyError();
      outbox.push(...structuredClone(req.notices));
      return { sent: await add(req.notices, "sent", actorId) };
    },
    async logManual(list, actorId) {
      await tick();
      return add(list, "manual", actorId);
    },
    async forDay(dateKey) {
      await tick();
      return structuredClone(log.filter((x) => x.noticeDate === dateKey));
    },
  };
  return { backend, log, outbox };
}

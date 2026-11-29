import type { PhotoTag } from "../photos/types";
import { checkCompletion, checkReview, type CompletionBackend, type CompletionReport, type JobScope, type ReviewDecision } from "./types";

interface Options {
  /** The job's checklist; preview builds it from the in-memory estimates and upsells. */
  scope?: (ticketId: string) => Promise<JobScope> | JobScope;
  /** The ticket's photos at completion. */
  photos?: (ticketId: string) => Promise<{ id: string; tag: PhotoTag }[]>;
  /** What complete_job does to the ticket in the database: moves it to Review and logs it. */
  onCompleted?: (report: CompletionReport) => void | Promise<void>;
  /** What review_job does to the ticket: moves it to Invoicing or back to Onsite and logs it. May throw (e.g. not in Review). */
  onReviewed?: (decision: ReviewDecision) => void | Promise<void>;
}

/** Completion reports kept in memory for preview mode and tests (nothing leaves the browser). */
export function memoryCompletion(opts: Options = {}) {
  const reports: CompletionReport[] = [];
  const decisions: ReviewDecision[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const scopeOf = async (ticketId: string): Promise<JobScope> => (opts.scope ? await opts.scope(ticketId) : { source: "", notes: "", items: [] });

  const backend: CompletionBackend = {
    async scope(ticketId) {
      await tick();
      return scopeOf(ticketId);
    },
    async list(ticketId) {
      await tick();
      return reports
        .filter((r) => r.ticketId === ticketId)
        .sort((a, b) => b.number - a.number)
        .map((r) => ({ ...r }));
    },
    async complete(input) {
      await tick();
      const s = await scopeOf(input.ticketId);
      const done = new Set(input.done);
      if (input.done.some((k) => !s.items.some((i) => i.key === k))) throw new Error("The scope changed while you were working. Refresh and try again.");
      const problem = checkCompletion(s.items, done, input.notes);
      if (problem) throw new Error(problem);
      const number = reports.filter((r) => r.ticketId === input.ticketId).length + 1;
      const report: CompletionReport = {
        id: `report-${input.ticketId}-${number}`,
        ticketId: input.ticketId,
        number,
        source: s.source,
        scope: s.items.map((i) => ({ ...i, done: done.has(i.key) })),
        scopeNotes: s.notes,
        notes: input.notes.trim(),
        photos: opts.photos
          ? (await opts.photos(input.ticketId)).map((p) => ({
              id: p.id,
              tag: p.tag,
            }))
          : [],
        completedBy: null,
        completedAt: new Date().toISOString(),
      };
      reports.push(report);
      await opts.onCompleted?.(report);
      return { ...report };
    },
    async reviews(ticketId) {
      await tick();
      return decisions
        .filter((d) => d.ticketId === ticketId)
        .reverse()
        .map((d) => ({ ...d, checked: [...d.checked] }));
    },
    async review(input) {
      await tick();
      const problem = checkReview(input.decision, input.notes);
      if (problem) throw new Error(problem);
      const latest = reports.filter((r) => r.ticketId === input.ticketId).sort((a, b) => b.number - a.number)[0];
      const d: ReviewDecision = {
        id: `review-${input.ticketId}-${decisions.length + 1}`,
        ticketId: input.ticketId,
        reportId: latest?.id ?? null,
        decision: input.decision,
        notes: input.notes.trim(),
        checked: [...input.checked],
        decidedBy: null,
        decidedAt: new Date(Math.max(Date.now(), latest ? Date.parse(latest.completedAt) + 1 : 0)).toISOString(),
      };
      await opts.onReviewed?.(d);
      decisions.push(d);
      return { ...d };
    },
  };
  return { backend, reports, decisions };
}

import type { EstimateInput } from "../estimate/math";
import type { Role } from "../modules";
import type { PhotoTag } from "../photos/types";
import { canEditStage, type Stage } from "../tickets/stages";
import { describeQuantity, type TicketUpsell } from "../upsells/types";

/**
 * Completion reports (chunk M4). When the crew finishes, the tech ticks off the
 * scope (the estimate's lines plus approved onsite upsells), adds notes, and
 * marking the job complete writes the report and moves the ticket to Review.
 * The database (job_scope / complete_job) builds and checks the same scope.
 */

export type ScopeSource = "estimate" | "upsell";

/** One thing the crew was asked to do. Names and quantities only: never prices. */
export interface ScopeItem {
  /** "labor:<line id>", "materials:<line id>", "adders:<line id>" or "upsell:<id>". */
  key: string;
  text: string;
  /** "6 hr", "42.5 sq ft" */
  detail: string;
  source: ScopeSource;
}

export interface JobScope {
  /** Where the checklist came from: "Deck rebuild, version 2", or "" with no estimate. */
  source: string;
  /** The customer-facing scope words. */
  notes: string;
  items: ScopeItem[];
}

export interface ReportItem extends ScopeItem {
  done: boolean;
}

export interface ReportPhoto {
  id: string;
  tag: PhotoTag;
}

export interface CompletionReport {
  id: string;
  ticketId: string;
  /** 1 for the first completion, 2 after a send-back... */
  number: number;
  source: string;
  scope: ReportItem[];
  scopeNotes: string;
  /** The tech's notes. */
  notes: string;
  /** Photos on the ticket when it was marked complete. */
  photos: ReportPhoto[];
  completedBy: string | null;
  completedAt: string;
}

export interface CompleteInput {
  ticketId: string;
  /** Keys of the scope items that were done. */
  done: string[];
  notes: string;
}

/** Where reports live. The live app uses Supabase; preview mode and tests keep them in memory. */
export interface CompletionBackend {
  /** The checklist for a job, built from its estimate and approved upsells. */
  scope(ticketId: string): Promise<JobScope>;
  /** Newest first. */
  list(ticketId: string): Promise<CompletionReport[]>;
  /** Writes the report and moves the ticket to Review. */
  complete(input: CompleteInput): Promise<CompletionReport>;
  /** Review decisions on a ticket (R1), newest first. */
  reviews(ticketId: string): Promise<ReviewDecision[]>;
  /** Approves (Review -> Invoicing) or sends back to the tech (Review -> Onsite). Mirrors review_job. */
  review(input: ReviewInput): Promise<ReviewDecision>;
}

// ---------- review (R1) ----------

export type ReviewOutcome = "approved" | "sent_back";

export interface ReviewDecision {
  id: string;
  ticketId: string;
  reportId: string | null;
  decision: ReviewOutcome;
  notes: string;
  /** Scope item keys the reviewer ticked as checked. */
  checked: string[];
  decidedBy: string | null;
  decidedAt: string;
}

export interface ReviewInput {
  ticketId: string;
  decision: ReviewOutcome;
  notes: string;
  checked: string[];
}

/** Roles that may approve or send back (both ends must be stages the role works in). Mirrors review_job. */
export function canReview(role: Role, stage: Stage, decision: ReviewOutcome): boolean {
  return stage === "review" && canEditStage(role, "review") && canEditStage(role, decision === "approved" ? "invoicing" : "onsite");
}

/** Why a decision can't be saved yet, or "" when it can. */
export function checkReview(decision: ReviewOutcome, notes: string): string {
  if (notes.trim().length > NOTES_MAX) return "The notes are too long (4,000 characters at most).";
  if (decision === "sent_back" && !notes.trim()) return "Tell the tech what to fix in the notes.";
  return "";
}

/** The send-back the tech should act on: the newest decision, when it was a send-back made after the newest report. */
export function openSendBack(reviews: ReviewDecision[], reports: CompletionReport[]): ReviewDecision | null {
  const last = reviews[0];
  if (!last || last.decision !== "sent_back") return null;
  const report = reports[0];
  if (report && report.completedAt > last.decidedAt) return null;
  return last;
}

// ---------- rules ----------

export const NOTES_MAX = 4000;
/** Stages a job can be marked complete from (Scheduled walks through Onsite). Mirrors complete_job. */
export const COMPLETE_FROM: readonly Stage[] = ["scheduled", "onsite"];

/** The role works in the job's stage and in Review, as complete_job checks. */
export function canComplete(role: Role, stage: Stage): boolean {
  return COMPLETE_FROM.includes(stage) && canEditStage(role, stage) && canEditStage(role, "review");
}

/** Same checks as complete_job, so the button says why before the database does. */
export function checkCompletion(scope: ScopeItem[], done: ReadonlySet<string>, notes: string): string | null {
  const clean = notes.trim();
  if (clean.length > NOTES_MAX) return "The notes are too long (4,000 characters at most).";
  if (!scope.length && !clean) return "Write what was done in the notes.";
  if (scope.some((i) => !done.has(i.key)) && !clean) return "Say in the notes why some scope items weren't done.";
  return null;
}

const SECTIONS = ["labor", "materials", "adders"] as const;

/** The checklist from an estimate (its signed or newest version, else the draft) and the approved upsells. */
export function buildScope(
  estimate: {
    title: string;
    lines: EstimateInput;
    notes: string;
    version: number | null;
  } | null,
  upsells: TicketUpsell[],
  ticketScope = "",
): JobScope {
  const items: ScopeItem[] = [];
  if (estimate) {
    for (const section of SECTIONS) {
      estimate.lines[section].forEach((l, i) => {
        items.push({
          key: `${section}:${l.id || i + 1}`,
          text: l.name.trim() || "Unnamed line",
          detail: Number.isFinite(l.quantity) ? describeQuantity(l.quantity, l.unit) : "",
          source: "estimate",
        });
      });
    }
  }
  for (const u of upsells.filter((x) => x.status === "approved")) {
    items.push({
      key: `upsell:${u.id}`,
      text: u.name,
      detail: describeQuantity(u.quantity, u.unit),
      source: "upsell",
    });
  }
  const source = estimate ? `${estimate.title.trim() || "Estimate"}, ${estimate.version !== null ? `version ${estimate.version}` : "draft"}` : "";
  return { source, notes: estimate?.notes.trim() || ticketScope, items };
}

/** "3 of 4 done" */
export function doneSummary(scope: ReportItem[]): string {
  if (!scope.length) return "No scope items";
  return `${scope.filter((i) => i.done).length} of ${scope.length} done`;
}

/** Before and after photos paired up row by row, for showing side by side. */
export function photoPairs<T extends { tag: PhotoTag }>(photos: T[]): [T | null, T | null][] {
  const before = photos.filter((p) => p.tag === "before");
  const after = photos.filter((p) => p.tag === "after");
  return Array.from({ length: Math.max(before.length, after.length) }, (_, i) => [before[i] ?? null, after[i] ?? null]);
}

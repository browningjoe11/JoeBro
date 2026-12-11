/**
 * Payment schedules (I4): how the customer pays for a job, agreed on the estimate.
 *
 * A schedule is a list of parts, for example a 30% deposit on signing, 40% when work starts and
 * the rest on completion. Each part becomes its own invoice when its milestone is reached. The
 * last part is always "the rest", due on completion: it is whatever is left of the job total
 * (including onsite work the customer approved) after the other parts, so the invoices always
 * add up exactly to the job total. No schedule means one invoice for everything on completion.
 *
 * The schedule is saved with the estimate lines (`EstimateInput.schedule`), so every saved
 * version and the signed copy keep the schedule the customer agreed to. The math ignores it.
 */
import type { Stage } from "../tickets/stages";
import { toCents } from "./math";

export type Milestone = "signed" | "start" | "completion";
export type PartKind = "percent" | "amount";

export interface SchedulePart {
  id: string;
  /** "Deposit", "At start", "On completion". */
  label: string;
  milestone: Milestone;
  /** Percent of the estimate total, or a dollar amount. Ignored on the last part (the rest). */
  kind: PartKind;
  value: number;
}

export const MILESTONES: readonly { value: Milestone; label: string; short: string }[] = [
  { value: "signed", label: "When signed", short: "on signing" },
  { value: "start", label: "When work starts", short: "at start" },
  { value: "completion", label: "On completion", short: "on completion" },
];
export const milestoneLabel = (m: Milestone) => MILESTONES.find((x) => x.value === m)?.label ?? m;
export const milestoneShort = (m: Milestone) => MILESTONES.find((x) => x.value === m)?.short ?? m;

const ORDER: Record<Milestone, number> = { signed: 0, start: 1, completion: 2 };

/** Ticket stages from which a milestone counts as reached (mirrors invoices_before_insert). */
export const MILESTONE_STAGES: Record<Milestone, readonly Stage[]> = {
  signed: ["signed", "materials", "scheduling", "scheduled", "onsite", "review", "invoicing"],
  start: ["onsite", "review", "invoicing"],
  completion: ["invoicing"],
};
export const milestoneReached = (m: Milestone, stage: Stage) => MILESTONE_STAGES[m].includes(stage);

export const MAX_PARTS = 6;

let seq = 0;
const partId = () => {
  const c = globalThis.crypto;
  return c && typeof c.randomUUID === "function" ? c.randomUUID() : `p${Date.now().toString(36)}${(++seq).toString(36)}`;
};

/** Ready-made schedules for the builder. */
export const SCHEDULE_PRESETS: readonly { key: string; label: string; make: () => SchedulePart[] }[] = [
  {
    key: "30-40-30",
    label: "30% deposit, 40% at start, 30% on completion",
    make: () => [
      { id: partId(), label: "Deposit", milestone: "signed", kind: "percent", value: 30 },
      { id: partId(), label: "At start", milestone: "start", kind: "percent", value: 40 },
      { id: partId(), label: "On completion", milestone: "completion", kind: "percent", value: 30 },
    ],
  },
  {
    key: "50-50",
    label: "50% deposit, 50% on completion",
    make: () => [
      { id: partId(), label: "Deposit", milestone: "signed", kind: "percent", value: 50 },
      { id: partId(), label: "On completion", milestone: "completion", kind: "percent", value: 50 },
    ],
  },
];

export function newPart(after: SchedulePart | undefined): SchedulePart {
  return { id: partId(), label: "Progress payment", milestone: after?.milestone === "signed" ? "start" : (after?.milestone ?? "start"), kind: "percent", value: 25 };
}

type Raw = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : Number.NaN);

/** Reads a saved schedule back. The last part is always the rest, on completion. */
export function normalizeSchedule(raw: unknown): SchedulePart[] {
  if (!Array.isArray(raw)) return [];
  const parts = raw
    .filter((p): p is Raw => !!p && typeof p === "object")
    .slice(0, MAX_PARTS)
    .map((p) => ({
      id: typeof p.id === "string" && p.id ? p.id : partId(),
      label: typeof p.label === "string" ? p.label : "",
      milestone: (p.milestone === "signed" || p.milestone === "start" ? p.milestone : "completion") as Milestone,
      kind: (p.kind === "amount" ? "amount" : "percent") as PartKind,
      value: num(p.value),
    }));
  if (parts.length < 2) return [];
  return withRest(parts);
}

/** Makes the last part "the rest, on completion". */
export function withRest(parts: SchedulePart[]): SchedulePart[] {
  if (!parts.length) return parts;
  const last = parts[parts.length - 1];
  return [...parts.slice(0, -1), { ...last, milestone: "completion" }];
}

/** Rounds half away from zero to whole cents. */
const pctCents = (baseCents: number, pct: number) => Math.round((baseCents * pct) / 100);

/** One part's planned amount in cents, before the rest is worked out. */
export function partCents(part: SchedulePart, estimateTotalCents: number): number {
  if (!Number.isFinite(part.value)) return 0;
  return part.kind === "percent" ? pctCents(estimateTotalCents, part.value) : toCents(part.value);
}

export interface PlannedPart {
  part: SchedulePart;
  index: number;
  isRest: boolean;
  /** Dollars. */
  amount: number;
  /** Percent of the job total, for display ("30%"). */
  pctOfJob: number;
}

/**
 * The amount of each part. Earlier parts are a percent of the estimate total or a fixed amount;
 * the last part is the job total minus the others. `fixed` holds amounts already invoiced by part
 * id, which win over the plan, so a later change can never make the invoices stop adding up.
 */
export function planSchedule(parts: readonly SchedulePart[], estimateTotal: number, jobTotal: number = estimateTotal, fixed: ReadonlyMap<string, number> = new Map()): PlannedPart[] {
  const base = toCents(estimateTotal);
  const job = toCents(jobTotal);
  const cents = parts.map((p, i) => (fixed.has(p.id) ? toCents(fixed.get(p.id) as number) : i === parts.length - 1 ? 0 : partCents(p, base)));
  const lastId = parts[parts.length - 1]?.id;
  if (parts.length && !fixed.has(lastId)) cents[parts.length - 1] = job - cents.slice(0, -1).reduce((a, b) => a + b, 0);
  return parts.map((part, index) => ({
    part,
    index,
    isRest: index === parts.length - 1,
    amount: cents[index] / 100,
    pctOfJob: job > 0 ? Math.round((cents[index] / job) * 1000) / 10 : 0,
  }));
}

/** "Deposit, 30%" / "At start, $2,000.00" / "On completion, the rest". */
export function partTerms(part: SchedulePart, isRest: boolean): string {
  if (isRest) return "the rest";
  if (part.kind === "percent") return `${Number.isFinite(part.value) ? part.value : "?"}%`;
  return Number.isFinite(part.value) ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(part.value) : "$?";
}

/** Why a schedule can't be used, or null when it's fine. Checked against the estimate total. */
export function checkSchedule(parts: readonly SchedulePart[], estimateTotal: number): string | null {
  if (parts.length === 0) return null;
  if (parts.length < 2) return "A schedule needs at least two parts.";
  if (parts.length > MAX_PARTS) return `Keep it to ${MAX_PARTS} parts or fewer.`;
  for (const [i, p] of parts.entries()) {
    const name = p.label.trim() || `Part ${i + 1}`;
    if (!p.label.trim()) return `Name part ${i + 1}, like “Deposit”.`;
    if (p.label.length > 60) return `Keep “${name.slice(0, 20)}…” under 60 characters.`;
    if (i > 0 && ORDER[p.milestone] < ORDER[parts[i - 1].milestone]) return `“${name}” comes before the part above it. Put the parts in the order they're paid.`;
    if (i === parts.length - 1) continue;
    if (!Number.isFinite(p.value) || p.value <= 0) return `Enter ${p.kind === "percent" ? "a percent" : "an amount"} for “${name}”.`;
    if (p.kind === "percent" && p.value >= 100) return `“${name}” is ${p.value}%, which leaves nothing for the rest.`;
    if (p.kind === "amount" && Math.abs(p.value * 100 - Math.round(p.value * 100)) > 1e-6) return `Use dollars and cents for “${name}”, like 2500.00.`;
  }
  const base = toCents(estimateTotal);
  const before = parts.slice(0, -1).reduce((s, p) => s + partCents(p, base), 0);
  if (before >= base) {
    const pct = parts.slice(0, -1).every((p) => p.kind === "percent") ? ` (${parts.slice(0, -1).reduce((s, p) => s + p.value, 0)}%)` : "";
    return `The parts before the last add up to the whole estimate or more${pct}, so nothing is left for “${parts[parts.length - 1].label.trim() || "the rest"}”.`;
  }
  return null;
}

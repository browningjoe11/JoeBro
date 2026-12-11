import { calculateEstimate, EMPTY_ESTIMATE, lineFromItem, type AdderLine, type EstimateInput, type LaborLine, type MaterialLine } from "../estimate/math";
import type { PriceItem } from "../pricebook/types";
import type { Stage } from "../tickets/stages";

/**
 * Onsite upsells (chunk M2): extra work a tech adds from the price book while
 * onsite. The customer approves it on the tech's device with the same
 * signature box as e-signing (S7), and the approved total is added to the ticket.
 */

/** Estimate sections an upsell can be: multipliers adjust a whole estimate, so they aren't upsells. */
export type UpsellSection = "labor" | "materials" | "adders";
export type UpsellLine = LaborLine | MaterialLine | AdderLine;
export type UpsellStatus = "proposed" | "approved" | "declined";

export interface TicketUpsell {
  id: string;
  ticketId: string;
  priceItemId: string | null;
  section: UpsellSection;
  /** A copy of the price book line, so later price changes never change it. */
  line: UpsellLine;
  name: string;
  unit: string;
  quantity: number;
  /** What the customer pays for it, before tax (from calculateEstimate). */
  amount: number;
  note: string;
  status: UpsellStatus;
  approvalId: string | null;
  addedBy: string | null;
  createdAt: string;
}

/** One item as the customer saw it when approving. */
export interface ApprovedItem {
  name: string;
  unit: string;
  quantity: number;
  amount: number;
}

export interface UpsellApproval {
  id: string;
  ticketId: string;
  signerName: string;
  /** PNG data URL of the drawn signature. */
  signature: string;
  signedAt: string;
  signerIp: string | null;
  signerDevice: string;
  items: ApprovedItem[];
  total: number;
  fingerprint: string;
  takenBy: string | null;
}

export interface TicketUpsells {
  upsells: TicketUpsell[];
  approvals: UpsellApproval[];
}

export interface NewUpsell {
  priceItemId: string | null;
  section: UpsellSection;
  line: UpsellLine;
  note?: string;
}

export interface ApproveInput {
  ticketId: string;
  ids: string[];
  signerName: string;
  signature: string;
  device: string;
}

/** Where upsells live. The live app uses Supabase; preview mode and tests keep them in memory. */
export interface UpsellsBackend {
  list(ticketId: string): Promise<TicketUpsells>;
  add(ticketId: string, upsell: NewUpsell): Promise<TicketUpsell>;
  /** Only work not yet approved can change. */
  setQuantity(upsell: TicketUpsell, quantity: number): Promise<TicketUpsell>;
  setStatus(upsell: TicketUpsell, status: "proposed" | "declined"): Promise<TicketUpsell>;
  remove(upsell: TicketUpsell): Promise<void>;
  /** Records the customer's signed approval and adds the total to the ticket. */
  approve(input: ApproveInput): Promise<UpsellApproval>;
}

// ---------- rules ----------

/** Stages where a crew is on the job (or about to be), so onsite work can be added. Mirrors approve_upsells. */
export const UPSELL_STAGES: readonly Stage[] = ["signed", "materials", "scheduling", "scheduled", "onsite"];
export const canUpsell = (stage: Stage) => UPSELL_STAGES.includes(stage);

export const NOTE_MAX = 500;
export const QUANTITY_MAX = 100000;

function sectionInput(section: UpsellSection, line: UpsellLine): EstimateInput {
  return { ...EMPTY_ESTIMATE, labor: [], materials: [], adders: [], multipliers: [], [section]: [line] };
}

/** What the customer pays for one line, via the one estimate math engine. Null when the numbers make no sense. */
export function upsellAmount(section: UpsellSection, line: UpsellLine): number | null {
  const r = calculateEstimate(sectionInput(section, line));
  return r.issues.length ? null : r.total;
}

/** The customer's price for one unit of a price book item ($75 / hr, a board with markup...). Null for multipliers. */
export function customerUnitPrice(item: PriceItem): number | null {
  if (item.kind === "multiplier" || item.price === null) return null;
  const made = lineFromItem(item, "unit", 1);
  return made.section === "multipliers" ? null : upsellAmount(made.section, made.line);
}

/** A new upsell from a price book item: the item's name, unit and numbers copied onto a line. */
export function upsellFromItem(item: PriceItem, quantity: number, note = ""): NewUpsell | null {
  if (item.kind === "multiplier") return null;
  const made = lineFromItem(item, crypto.randomUUID(), quantity);
  if (made.section === "multipliers") return null;
  return { priceItemId: item.id, section: made.section, line: made.line, note };
}

/** The same line with a new quantity. */
export function withQuantity(line: UpsellLine, quantity: number): UpsellLine {
  return { ...line, quantity };
}

export function checkQuantity(q: number): string | null {
  if (!Number.isFinite(q) || q <= 0) return "Enter a quantity above 0.";
  if (q > QUANTITY_MAX) return "That quantity is too big.";
  if (Math.abs(q * 100 - Math.round(q * 100)) > 1e-6) return "Use at most two decimal places.";
  return null;
}

/** Same checks as approve_upsells, so the button says why before the database does. */
export function checkApproval(name: string, signature: string | null, count: number): string | null {
  if (count === 0) return "Pick the work the customer is approving.";
  const clean = name.trim().replace(/\s+/g, " ");
  if (clean.length < 2 || clean.length > 120) return "Type the customer's full name.";
  if (!signature) return "Have the customer draw their signature in the box.";
  return null;
}

/** Sums in whole cents so the parts always add up exactly. */
export function sumAmounts(list: { amount: number }[]): number {
  return list.reduce((c, u) => c + Math.round(u.amount * 100), 0) / 100;
}

export const pending = (list: TicketUpsell[]) => list.filter((u) => u.status === "proposed");
export const approved = (list: TicketUpsell[]) => list.filter((u) => u.status === "approved");
export const declined = (list: TicketUpsell[]) => list.filter((u) => u.status === "declined");

/** "2 approved · $420.00" for the ticket section header. */
export function upsellSummary(data: TicketUpsells, money: (n: number) => string): string {
  const a = approved(data.upsells);
  const p = pending(data.upsells);
  const parts: string[] = [];
  if (a.length) parts.push(`${a.length} approved · ${money(sumAmounts(a))}`);
  if (p.length) parts.push(`${p.length} waiting for approval`);
  return parts.join(" · ");
}

/** "2 hr", "3 ea", "1 job" */
export function describeQuantity(quantity: number, unit: string): string {
  const q = Number.isInteger(quantity) ? String(quantity) : quantity.toFixed(2).replace(/0$/, "");
  return unit ? `${q} ${unit}` : q;
}

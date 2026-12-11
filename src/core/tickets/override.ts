import type { Role } from "../modules";
import { ALL_STAGES, PIPELINE, type Stage } from "./stages";

/**
 * Who may put a ticket in any stage directly. For now everyone (Joe, 2026-12-10);
 * public.admin_set_stage checks the same: any active user who can see the ticket.
 */
export function canOverrideStage(_role: Role): boolean {
  return true;
}

/** Every stage except the one the ticket is in, in pipeline order with Lost last. */
export function overrideTargets(from: Stage): Stage[] {
  return ALL_STAGES.filter((s) => s !== from);
}

export function overrideNeedsReason(to: Stage): boolean {
  return to === "lost";
}

/**
 * What the usual step would have done that a direct change skips, so the admin
 * knows what to tidy up by hand. Plain sentences, worst first; empty when nothing obvious.
 */
export function overrideCaveats(from: Stage, to: Stage): string[] {
  const out: string[] = [];
  const at = (s: Stage) => PIPELINE.indexOf(s);
  const passes = (s: Stage) => from !== "lost" && to !== "lost" && at(from) < at(s) && at(to) >= at(s);
  const before = (s: Stage) => to !== "lost" && at(to) < at(s) && (from === "lost" || at(from) >= at(s));

  if (to === "paid") out.push("Any invoice with money still owing stays open with that balance, and no review request is sent.");
  if (from === "paid" || from === "invoicing") {
    if (to !== "paid" && to !== "invoicing") out.push("Open invoices stay open. Void them on the invoice page if the job isn't being billed now.");
  }
  if (passes("signed")) out.push("No signed estimate is recorded. The office copy and signing link stay as they are.");
  if (passes("scheduled")) out.push("No crew booking is made. Book the job on the Operations board or calendar.");
  if (passes("review")) out.push("No completion report is made, so the review checklist will be empty.");
  if (passes("invoicing")) out.push("The job skips the review sign-off.");
  if (before("scheduled") && at(from) >= at("scheduling")) out.push("Existing crew bookings stay on the calendar. Remove them there if the job isn't going ahead.");
  if (to === "lost") out.push("Bookings and open invoices stay as they are.");
  return out;
}

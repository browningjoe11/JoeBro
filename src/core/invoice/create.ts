import type { UpsellsBackend } from "../upsells/types";
import { addDaysIso, buildInvoiceLines, invoiceMath, isoDate, type Invoice, type InvoicesBackend } from "./types";

/**
 * The one-click invoice: bills the ticket's signed estimate (else its newest version, else the
 * draft) plus the onsite work the customer approved, due the company's usual number of days out.
 */
export async function createInvoiceFor(
  ticketId: string,
  deps: { invoices: InvoicesBackend; upsells: UpsellsBackend; dueDays: number; actorId: string | null; today?: string },
): Promise<Invoice> {
  const basis = await deps.invoices.basis(ticketId);
  if (!basis) throw new Error("This ticket has no estimate to bill from. Add one in Sales first.");
  if ((basis.lines.schedule ?? []).length >= 2) throw new Error("This estimate has a payment schedule, so it's billed part by part.");
  const { upsells } = await deps.upsells.list(ticketId);
  const approved = upsells.filter((u) => u.status === "approved");
  const lines = buildInvoiceLines(basis.lines, approved);
  const math = invoiceMath(lines);
  if (math.issueCount > 0) {
    throw new Error(
      `${math.issueCount === 1 ? "1 number in the estimate is" : `${math.issueCount} numbers in the estimate are`} blank or not valid. Fix the estimate before invoicing.`,
    );
  }
  const issuedOn = deps.today ?? isoDate();
  return deps.invoices.create(
    {
      ticketId,
      estimateId: basis.estimateId,
      estimateVersion: basis.version,
      title: basis.title.trim() || "Invoice",
      lines,
      upsellIds: approved.map((u) => u.id),
      notes: basis.notes,
      issuedOn,
      dueOn: addDaysIso(issuedOn, deps.dueDays),
      total: math.total,
    },
    deps.actorId,
  );
}

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCurrentUser } from "../../core/currentUser";
import { createInvoiceFor, createPartInvoice, useInvoices } from "../../core/invoice";
import { useSettings } from "../../core/settings";
import type { Stage } from "../../core/tickets";
import { useUpsells } from "../../core/upsells";

/** The one-click "Create invoice" (whole job) and "Bill <part>" (I4): bills the ticket and opens the new invoice. */
export function useCreateInvoice() {
  const invoices = useInvoices();
  const upsells = useUpsells();
  const { company } = useSettings();
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ ticketId: string; text: string } | null>(null);

  async function run(ticketId: string, make: () => Promise<{ number: number }>) {
    setBusy(ticketId);
    setError(null);
    try {
      const inv = await make();
      navigate(`/invoicing/${inv.number}`);
    } catch (e) {
      setError({ ticketId, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }
  const create = (ticketId: string) => run(ticketId, () => createInvoiceFor(ticketId, { invoices, upsells, dueDays: company.invoiceDueDays, actorId: user.id }));
  const createPart = (ticketId: string, partKey: string, stage: Stage) =>
    run(ticketId, () => createPartInvoice(ticketId, partKey, { invoices, upsells, stage, dueDays: company.invoiceDueDays, actorId: user.id }));
  return { create, createPart, busy, error };
}

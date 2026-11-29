import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCurrentUser } from "../../core/currentUser";
import { createInvoiceFor, useInvoices } from "../../core/invoice";
import { useSettings } from "../../core/settings";
import { useUpsells } from "../../core/upsells";

/** The one-click "Create invoice": bills the ticket and opens the new invoice. */
export function useCreateInvoice() {
  const invoices = useInvoices();
  const upsells = useUpsells();
  const { company } = useSettings();
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ ticketId: string; text: string } | null>(null);

  async function create(ticketId: string) {
    setBusy(ticketId);
    setError(null);
    try {
      const inv = await createInvoiceFor(ticketId, { invoices, upsells, dueDays: company.invoiceDueDays, actorId: user.id });
      navigate(`/invoicing/${inv.number}`);
    } catch (e) {
      setError({ ticketId, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }
  return { create, busy, error };
}

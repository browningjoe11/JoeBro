import type { SupabaseClient } from "@supabase/supabase-js";
import { checkQuantity, upsellAmount, withQuantity, type ApprovedItem, type TicketUpsell, type UpsellApproval, type UpsellLine, type UpsellSection, type UpsellsBackend } from "./types";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const COLUMNS = "id, ticket_id, price_item_id, section, line, name, unit, quantity, amount, note, status, approval_id, added_by, created_at";
const APPROVAL_COLUMNS = "id, ticket_id, signer_name, signature, signed_at, signer_ip, signer_device, items, total, fingerprint, taken_by";

function fail(error: { message: string } | null): void {
  if (!error) return;
  const m = error.message;
  if (/row-level security|permission denied/i.test(m)) throw new Error("You can't add work to this ticket.");
  if (/ticket_upsells_quantity_positive/.test(m)) throw new Error("Enter a quantity above 0.");
  if (/ticket_upsells_note_short/.test(m)) throw new Error("The note is too long.");
  throw new Error(m);
}

const toUpsell = (r: Row): TicketUpsell => ({
  id: s(r.id),
  ticketId: s(r.ticket_id),
  priceItemId: (r.price_item_id as string | null) ?? null,
  section: s(r.section) as UpsellSection,
  line: r.line as UpsellLine,
  name: s(r.name),
  unit: s(r.unit),
  quantity: Number(r.quantity),
  amount: Number(r.amount),
  note: s(r.note),
  status: s(r.status) as TicketUpsell["status"],
  approvalId: (r.approval_id as string | null) ?? null,
  addedBy: (r.added_by as string | null) ?? null,
  createdAt: s(r.created_at),
});

const toApproval = (r: Row): UpsellApproval => ({
  id: s(r.id),
  ticketId: s(r.ticket_id),
  signerName: s(r.signer_name),
  signature: s(r.signature),
  signedAt: s(r.signed_at),
  signerIp: (r.signer_ip as string | null) ?? null,
  signerDevice: s(r.signer_device),
  items: ((r.items as ApprovedItem[] | null) ?? []).map((i) => ({ ...i, quantity: Number(i.quantity), amount: Number(i.amount) })),
  total: Number(r.total),
  fingerprint: s(r.fingerprint),
  takenBy: (r.taken_by as string | null) ?? null,
});

/** Upsells in Supabase. Approving goes through approve_upsells, which also adds the total to the ticket. */
export function supabaseUpsells(sb: SupabaseClient): UpsellsBackend {
  const one = async (id: string, patch: Row) => {
    const { data, error } = await sb.from("ticket_upsells").update(patch).eq("id", id).select(COLUMNS).maybeSingle();
    fail(error);
    if (!data) throw new Error("That work was already removed.");
    return toUpsell(data as Row);
  };
  return {
    async list(ticketId) {
      const [u, a] = await Promise.all([
        sb.from("ticket_upsells").select(COLUMNS).eq("ticket_id", ticketId).order("created_at"),
        sb.from("upsell_approvals").select(APPROVAL_COLUMNS).eq("ticket_id", ticketId).order("signed_at"),
      ]);
      fail(u.error);
      fail(a.error);
      return { upsells: (u.data ?? []).map((r) => toUpsell(r as Row)), approvals: (a.data ?? []).map((r) => toApproval(r as Row)) };
    },
    async add(ticketId, input) {
      const problem = checkQuantity(input.line.quantity);
      if (problem) throw new Error(problem);
      const amount = upsellAmount(input.section, input.line);
      if (amount === null) throw new Error("That item's numbers don't add up. Check it in the price book.");
      const { data, error } = await sb
        .from("ticket_upsells")
        .insert({
          ticket_id: ticketId,
          price_item_id: input.priceItemId,
          section: input.section,
          line: input.line,
          name: input.line.name,
          unit: input.line.unit,
          quantity: input.line.quantity,
          amount,
          note: input.note?.trim() || null,
        })
        .select(COLUMNS)
        .single();
      fail(error);
      return toUpsell(data as Row);
    },
    async setQuantity(upsell, quantity) {
      const problem = checkQuantity(quantity);
      if (problem) throw new Error(problem);
      const line = withQuantity(upsell.line, quantity);
      const amount = upsellAmount(upsell.section, line);
      if (amount === null) throw new Error("That quantity doesn't work.");
      return one(upsell.id, { line, quantity, amount });
    },
    setStatus: (upsell, status) => one(upsell.id, { status }),
    async remove(upsell) {
      const { error } = await sb.from("ticket_upsells").delete().eq("id", upsell.id);
      fail(error);
    },
    async approve(input) {
      const { data, error } = await sb.rpc("approve_upsells", {
        p_ticket: input.ticketId,
        p_ids: input.ids,
        p_name: input.signerName,
        p_signature: input.signature,
        p_device: input.device,
      });
      fail(error);
      const id = s((data as Row | null)?.id);
      const { data: row, error: readError } = await sb.from("upsell_approvals").select(APPROVAL_COLUMNS).eq("id", id).single();
      fail(readError);
      return toApproval(row as Row);
    },
  };
}

import { checkApproval, checkQuantity, upsellAmount, withQuantity, sumAmounts, type TicketUpsell, type UpsellApproval, type UpsellsBackend } from "./types";

interface Options {
  seed?: TicketUpsell[];
  /** What approve_upsells does to the ticket in the database: adds the total and logs it on the timeline. */
  onApproved?: (approval: UpsellApproval) => void | Promise<void>;
}

/** Upsells kept in memory for preview mode and tests (nothing leaves the browser). */
export function memoryUpsells(opts: Options = {}) {
  const upsells = new Map((opts.seed ?? []).map((u) => [u.id, { ...u }]));
  const approvals = new Map<string, UpsellApproval>();
  let n = 0;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const editable = (id: string) => {
    const cur = upsells.get(id);
    if (!cur) throw new Error("That work was already removed.");
    if (cur.status === "approved") throw new Error("An approved upsell is part of the job and can't be changed.");
    return cur;
  };

  const backend: UpsellsBackend = {
    async list(ticketId) {
      await tick();
      return {
        upsells: [...upsells.values()].filter((u) => u.ticketId === ticketId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((u) => ({ ...u })),
        approvals: [...approvals.values()].filter((a) => a.ticketId === ticketId).sort((a, b) => a.signedAt.localeCompare(b.signedAt)).map((a) => ({ ...a })),
      };
    },
    async add(ticketId, input) {
      await tick();
      const problem = checkQuantity(input.line.quantity);
      if (problem) throw new Error(problem);
      const amount = upsellAmount(input.section, input.line);
      if (amount === null) throw new Error("That item's numbers don't add up. Check it in the price book.");
      n += 1;
      const u: TicketUpsell = {
        id: `upsell-${n}`,
        ticketId,
        priceItemId: input.priceItemId,
        section: input.section,
        line: { ...input.line },
        name: input.line.name,
        unit: input.line.unit,
        quantity: input.line.quantity,
        amount,
        note: (input.note ?? "").trim(),
        status: "proposed",
        approvalId: null,
        addedBy: null,
        createdAt: new Date(Date.now() + n).toISOString(),
      };
      upsells.set(u.id, u);
      return { ...u };
    },
    async setQuantity(upsell, quantity) {
      await tick();
      const cur = editable(upsell.id);
      const problem = checkQuantity(quantity);
      if (problem) throw new Error(problem);
      const line = withQuantity(cur.line, quantity);
      const next = { ...cur, line, quantity, amount: upsellAmount(cur.section, line) ?? cur.amount };
      upsells.set(cur.id, next);
      return { ...next };
    },
    async setStatus(upsell, status) {
      await tick();
      const next = { ...editable(upsell.id), status };
      upsells.set(next.id, next);
      return { ...next };
    },
    async remove(upsell) {
      await tick();
      editable(upsell.id);
      upsells.delete(upsell.id);
    },
    async approve(input) {
      await tick();
      const problem = checkApproval(input.signerName, input.signature, input.ids.length);
      if (problem) throw new Error(problem);
      const picked = input.ids.map((id) => upsells.get(id));
      if (picked.some((u) => !u || u.ticketId !== input.ticketId || u.status !== "proposed")) {
        throw new Error("Some of that work was changed or already approved. Refresh and try again.");
      }
      const list = picked as TicketUpsell[];
      n += 1;
      const a: UpsellApproval = {
        id: `approval-${n}`,
        ticketId: input.ticketId,
        signerName: input.signerName.trim().replace(/\s+/g, " "),
        signature: input.signature,
        signedAt: new Date().toISOString(),
        signerIp: null,
        signerDevice: input.device,
        items: list.map((u) => ({ name: u.name, unit: u.unit, quantity: u.quantity, amount: u.amount })),
        total: sumAmounts(list),
        fingerprint: "preview".padEnd(64, "0"),
        takenBy: null,
      };
      approvals.set(a.id, a);
      for (const u of list) upsells.set(u.id, { ...u, status: "approved", approvalId: a.id });
      await opts.onApproved?.(a);
      return { ...a };
    },
  };
  return { backend, upsells, approvals };
}

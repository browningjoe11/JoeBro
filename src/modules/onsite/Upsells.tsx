import { useCallback, useEffect, useMemo, useState } from "react";
import { describeQuantity, approved, canUpsell, checkApproval, checkQuantity, customerUnitPrice, declined, pending, sumAmounts, upsellAmount, upsellFromItem, upsellSummary, useUpsells, type TicketUpsell, type TicketUpsells, type UpsellApproval } from "../../core/upsells";
import { findItems, formatMoney, usePriceBook, type PriceItem } from "../../core/pricebook";
import type { Stage } from "../../core/tickets";
import { Badge, Button, Section, Sheet, SignaturePad, TextAreaField, TextField } from "../../ui";
import "./upsells.css";

const WHEN = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const money = (n: number) => formatMoney(n);

interface BoardProps {
  ticketId: string;
  stage: Stage;
  /** The customer's name, filled in on the approval form. */
  customer?: string;
  trade?: string;
  /** Called after the customer approves, so the ticket's total can be shown again. */
  onApproved?: (approval: UpsellApproval) => void;
  onChange?: (data: TicketUpsells) => void;
}

/** Onsite upsells on the ticket screen, in a collapsible section. */
export function TicketUpsellsSection(props: BoardProps) {
  const [summary, setSummary] = useState<string | undefined>();
  return (
    <Section
      title="Added work"
      storageKey="tickets.upsells"
      summary={summary}
      info="Extra work the crew added onsite from the price book. The customer approves it with a signature on the tech's phone, and the approved total is added to the job."
    >
      <UpsellBoard {...props} onChange={(d) => setSummary(upsellSummary(d, money) || undefined)} />
    </Section>
  );
}

/**
 * Onsite upsells for one ticket (chunk M2): the tech adds work from the price
 * book, then hands the phone to the customer, who approves it with the same
 * signature box as e-signing. Approved work is locked and added to the job total.
 */
export function UpsellBoard({ ticketId, stage, customer = "", trade, onApproved, onChange }: BoardProps) {
  const backend = useUpsells();
  const [data, setData] = useState<TicketUpsells | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [approving, setApproving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await backend.list(ticketId));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [backend, ticketId]);

  useEffect(() => {
    setData(null);
    void load();
  }, [load]);

  useEffect(() => {
    if (data) onChange?.(data);
    // onChange is a fresh function each render; only report real changes.
  }, [data]);

  const act = async (u: TicketUpsell, fn: () => Promise<unknown>) => {
    setBusyId(u.id);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const open = canUpsell(stage);
  if (!data) {
    return error ? (
      <p className="settings-error" role="alert">
        Couldn't load added work: {error}
      </p>
    ) : (
      <p className="settings-help">Loading added work…</p>
    );
  }

  const waiting = pending(data.upsells);
  const no = declined(data.upsells);
  const waitingTotal = sumAmounts(waiting);
  const approvedTotal = sumAmounts(approved(data.upsells));

  return (
    <div className="upsells">
      {data.approvals.map((a) => (
        <ApprovalCard key={a.id} approval={a} />
      ))}

      {waiting.length > 0 && (
        <section className="upsells-group" aria-label="Waiting for the customer's approval">
          <h4 className="upsells-head">
            Waiting for approval <span className="upsells-sum">{money(waitingTotal)}</span>
          </h4>
          <ul className="upsells-list">
            {waiting.map((u) => (
              <li key={u.id} className="upsells-row">
                <div className="upsells-what">
                  <span className="upsells-name">{u.name}</span>
                  {u.note && <span className="upsells-note">{u.note}</span>}
                </div>
                {open ? (
                  <QuantityStepper upsell={u} disabled={busyId === u.id} onSet={(q) => act(u, () => backend.setQuantity(u, q))} />
                ) : (
                  <span className="upsells-qty">{describeQuantity(u.quantity, u.unit)}</span>
                )}
                <span className="upsells-amount">{money(u.amount)}</span>
                {open && (
                  <span className="upsells-rowacts">
                    <Button size="sm" variant="ghost" disabled={busyId === u.id} onClick={() => void act(u, () => backend.setStatus(u, "declined"))}>
                      Customer said no
                    </Button>
                    <Button size="sm" variant="ghost" className="btn--danger-text" disabled={busyId === u.id} aria-label={`Remove ${u.name}`} onClick={() => void act(u, () => backend.remove(u))}>
                      Remove
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {no.length > 0 && (
        <section className="upsells-group" aria-label="Declined by the customer">
          <h4 className="upsells-head">Declined</h4>
          <ul className="upsells-list">
            {no.map((u) => (
              <li key={u.id} className="upsells-row upsells-row--declined">
                <div className="upsells-what">
                  <span className="upsells-name">{u.name}</span>
                </div>
                <span className="upsells-qty">{describeQuantity(u.quantity, u.unit)}</span>
                <span className="upsells-amount">{money(u.amount)}</span>
                {open && (
                  <span className="upsells-rowacts">
                    <Button size="sm" variant="ghost" disabled={busyId === u.id} onClick={() => void act(u, () => backend.setStatus(u, "proposed"))}>
                      Offer again
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.upsells.length === 0 && (
        <p className="upsells-none">{open ? "No added work yet. If the customer asks for more, add it from the price book." : "No work was added onsite."}</p>
      )}

      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}

      {open ? (
        <div className="upsells-actions">
          <Button size="lg" onClick={() => setAdding(true)}>
            Add work from the price book
          </Button>
          {waiting.length > 0 && (
            <Button size="lg" variant="primary" onClick={() => setApproving(true)}>
              Get customer approval · {money(waitingTotal)}
            </Button>
          )}
        </div>
      ) : (
        data.upsells.length === 0 || <p className="settings-help">Work can be added while the job is signed, scheduled or onsite.</p>
      )}

      {approvedTotal > 0 && (
        <p className="upsells-total">
          Approved added work: <strong>{money(approvedTotal)}</strong> (included in the job total)
        </p>
      )}

      {adding && (
        <AddWorkSheet
          trade={trade}
          onClose={() => setAdding(false)}
          onAdd={async (item, quantity, note) => {
            const made = upsellFromItem(item, quantity, note);
            if (!made) throw new Error("Multipliers can't be added as work.");
            await backend.add(ticketId, made);
            await load();
          }}
        />
      )}

      {approving && waiting.length > 0 && (
        <ApproveSheet
          items={waiting}
          customer={customer}
          onClose={() => setApproving(false)}
          onApprove={async (signerName, signature) => {
            const a = await backend.approve({
              ticketId,
              ids: waiting.map((u) => u.id),
              signerName,
              signature,
              device: typeof navigator === "undefined" ? "" : navigator.userAgent,
            });
            setApproving(false);
            await load();
            onApproved?.(a);
          }}
        />
      )}
    </div>
  );
}

function QuantityStepper({ upsell, disabled, onSet }: { upsell: TicketUpsell; disabled: boolean; onSet: (q: number) => void }) {
  const step = (d: number) => {
    const q = Math.round((upsell.quantity + d) * 100) / 100;
    if (q > 0) onSet(q);
  };
  return (
    <span className="upsells-stepper" role="group" aria-label={`Quantity of ${upsell.name}`}>
      <Button size="sm" aria-label={`One less ${upsell.unit || ""}`.trim()} disabled={disabled || upsell.quantity <= 1} onClick={() => step(-1)}>
        −
      </Button>
      <span className="upsells-qty">{describeQuantity(upsell.quantity, upsell.unit)}</span>
      <Button size="sm" aria-label={`One more ${upsell.unit || ""}`.trim()} disabled={disabled} onClick={() => step(1)}>
        +
      </Button>
    </span>
  );
}

function ApprovalCard({ approval: a }: { approval: UpsellApproval }) {
  return (
    <section className="upsells-approval" aria-label={`Approved by ${a.signerName}`}>
      <header className="upsells-approval-head">
        <Badge tone="good">Approved</Badge>
        <span>
          by <strong>{a.signerName}</strong> · {WHEN.format(new Date(a.signedAt))}
        </span>
        <span className="upsells-sum">{money(a.total)}</span>
      </header>
      <ul className="upsells-list">
        {a.items.map((i, n) => (
          <li key={n} className="upsells-row">
            <div className="upsells-what">
              <span className="upsells-name">{i.name}</span>
            </div>
            <span className="upsells-qty">{describeQuantity(i.quantity, i.unit)}</span>
            <span className="upsells-amount">{money(i.amount)}</span>
          </li>
        ))}
      </ul>
      <div className="upsells-sig">
        <img src={a.signature} alt={`Signature of ${a.signerName}`} />
        <span className="upsells-fp" title="SHA-256 fingerprint of the approval record">
          {a.signerIp ? `IP ${a.signerIp} · ` : ""}Record {a.fingerprint.slice(0, 12)}…
        </span>
      </div>
    </section>
  );
}

/** Search the price book (customer prices only: no costs or markup on screen) and add an item with a quantity. */
function AddWorkSheet({ trade, onClose, onAdd }: { trade?: string; onClose: () => void; onAdd: (item: PriceItem, quantity: number, note: string) => Promise<void> }) {
  const { items, error: loadError } = usePriceBook();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<PriceItem | null>(null);
  const [qty, setQty] = useState("1");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const matches = useMemo(
    () =>
      findItems(items ?? [], { query })
        .filter((i) => i.kind !== "multiplier")
        // The job's trade first, then everything else.
        .sort((a, b) => Number(!!trade && b.trade === trade) - Number(!!trade && a.trade === trade))
        .slice(0, 15),
    [items, query, trade],
  );
  const quantity = Number(qty);
  const qtyProblem = checkQuantity(quantity);
  const unit = picked ? customerUnitPrice(picked) : null;
  const made = picked && !qtyProblem ? upsellFromItem(picked, quantity) : null;
  const lineTotal = made ? upsellAmount(made.section, made.line) : null;

  const add = async () => {
    if (!picked || qtyProblem) return;
    setBusy(true);
    setError("");
    try {
      await onAdd(picked, quantity, note);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={picked ? `Add ${picked.name}` : "Add work from the price book"}
      footer={
        picked ? (
          <>
            <Button variant="ghost" onClick={() => setPicked(null)} disabled={busy}>
              Back
            </Button>
            <Button variant="primary" onClick={() => void add()} disabled={busy || !!qtyProblem}>
              {busy ? "Adding…" : `Add${lineTotal !== null ? ` · ${money(lineTotal)}` : ""}`}
            </Button>
          </>
        ) : (
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        )
      }
    >
      {picked ? (
        <div className="upsells-form">
          <p className="upsells-pickedprice">
            {unit !== null ? `${money(unit)} per ${picked.unit || "unit"}` : ""}
            {picked.description && <span className="settings-help"> · {picked.description}</span>}
          </p>
          <TextField
            label={`How many${picked.unit ? ` (${picked.unit})` : ""}`}
            type="number"
            inputMode="decimal"
            min="0.01"
            step="any"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            error={qty !== "" && qtyProblem ? qtyProblem : undefined}
          />
          <TextAreaField label="Note for the customer (optional)" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} hint="For example: where, or why it's needed." />
          {error && (
            <p className="settings-error" role="alert">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="upsells-form">
          <TextField label="Find work or materials" type="search" placeholder="Type a name, trade or unit" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
          {loadError ? (
            <p className="settings-error" role="alert">
              Couldn't load the price book: {loadError}
            </p>
          ) : items === null ? (
            <p className="picker-empty">Loading…</p>
          ) : matches.length === 0 ? (
            <p className="picker-empty">{query ? "Nothing matches. Try another word." : "The price book is empty. An admin can add items in Price book."}</p>
          ) : (
            <ul className="picker-list" aria-label="Price book items">
              {matches.map((i) => {
                const p = customerUnitPrice(i);
                return (
                  <li key={i.id}>
                    <button type="button" className="picker-item" onClick={() => setPicked(i)}>
                      <span className="picker-name">{i.name}</span>
                      <span className="picker-meta">
                        {p !== null ? `${money(p)} / ${i.unit || "unit"}` : ""}
                        {i.trade && ` · ${i.trade}`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** What the customer sees when the tech hands them the phone: the work, the total, their name and signature. */
function ApproveSheet({ items, customer, onClose, onApprove }: { items: TicketUpsell[]; customer: string; onClose: () => void; onApprove: (name: string, signature: string) => Promise<void> }) {
  const [name, setName] = useState(customer);
  const [signature, setSignature] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const total = sumAmounts(items);
  const problem = checkApproval(name, signature, items.length);

  const approve = async () => {
    setTried(true);
    if (problem || !signature) return;
    setBusy(true);
    setError("");
    try {
      await onApprove(name, signature);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title="Approve added work"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" size="lg" onClick={() => void approve()} disabled={busy}>
            {busy ? "Saving…" : `Approve ${money(total)}`}
          </Button>
        </>
      }
    >
      <div className="upsells-form upsells-customer">
        <p className="upsells-handoff">Please check the added work below, then type your name and sign.</p>
        <ul className="upsells-list">
          {items.map((u) => (
            <li key={u.id} className="upsells-row">
              <div className="upsells-what">
                <span className="upsells-name">{u.name}</span>
                {u.note && <span className="upsells-note">{u.note}</span>}
              </div>
              <span className="upsells-qty">{describeQuantity(u.quantity, u.unit)}</span>
              <span className="upsells-amount">{money(u.amount)}</span>
            </li>
          ))}
        </ul>
        <p className="upsells-grand">
          Added to your job: <strong>{money(total)}</strong>
        </p>
        <TextField label="Your full name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={tried && problem === "Type the customer's full name." ? "Type your full name." : undefined} />
        <SignaturePad label="Sign here" onChange={setSignature} disabled={busy} />
        {tried && !signature && <p className="settings-error">Draw your signature in the box.</p>}
        <p className="settings-help">
          By signing, I approve the added work above for {money(total)}, added to my job total, and agree my electronic signature is as binding as signing on paper.
        </p>
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

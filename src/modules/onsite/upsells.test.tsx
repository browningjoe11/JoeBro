import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { CurrentUserProvider } from "../../core/currentUser";
import { memoryPriceBook, PriceBookProvider } from "../../core/pricebook";
import { memoryTickets } from "../../core/tickets";
import { canUpsell, checkApproval, checkQuantity, customerUnitPrice, memoryUpsells, sumAmounts, upsellAmount, upsellFromItem, UpsellsProvider } from "../../core/upsells";
import { UpsellBoard } from "./Upsells";

// jsdom has no canvas: stand in a pad that "draws" on click.
vi.mock("../../ui/SignaturePad", () => ({
  SignaturePad: ({ onChange }: { onChange: (png: string | null) => void }) => (
    <button type="button" onClick={() => onChange("data:image/png;base64," + "iVBORw0KGgo".repeat(30))}>
      Draw test signature
    </button>
  ),
}));

beforeEach(() => localStorage.clear());

describe("upsell rules", () => {
  it("prices work with the estimate engine: labor by the hour, materials with markup, flat adders", async () => {
    const items = await memoryPriceBook().backend.list();
    const byName = (n: string) => items.find((i) => i.name === n)!;
    expect(customerUnitPrice(byName("Carpenter"))).toBe(75);
    expect(customerUnitPrice(byName("Composite deck board 16 ft"))).toBe(62.4);
    expect(customerUnitPrice(byName("Building permit"))).toBe(150);
    expect(customerUnitPrice(byName("Rush job"))).toBeNull();
    const boards = upsellFromItem(byName("Composite deck board 16 ft"), 3)!;
    expect(boards.section).toBe("materials");
    expect(upsellAmount(boards.section, boards.line)).toBe(187.2);
    expect(upsellFromItem(byName("Rush job"), 1)).toBeNull();
  });

  it("checks quantities and the approval the way the database does", () => {
    expect(checkQuantity(2.5)).toBeNull();
    expect(checkQuantity(0)).toMatch(/above 0/);
    expect(checkQuantity(1.234)).toMatch(/two decimal/);
    expect(checkApproval("Pat Lee", "data:x", 1)).toBeNull();
    expect(checkApproval("P", "data:x", 1)).toMatch(/full name/);
    expect(checkApproval("Pat Lee", null, 1)).toMatch(/signature/);
    expect(checkApproval("Pat Lee", "data:x", 0)).toMatch(/Pick the work/);
    expect(sumAmounts([{ amount: 0.1 }, { amount: 0.2 }])).toBe(0.3);
  });

  it("only takes work while the job is signed, scheduled or onsite", () => {
    expect(["signed", "scheduling", "scheduled", "onsite"].every((s) => canUpsell(s as never))).toBe(true);
    expect(canUpsell("estimating")).toBe(false);
    expect(canUpsell("review")).toBe(false);
  });
});

function renderBoard(stage: "onsite" | "review" = "onsite") {
  const upsells = memoryUpsells();
  const onApproved = vi.fn();
  render(
    <CurrentUserProvider user={{ id: null, name: "Tech", role: "technician" }}>
      <PriceBookProvider backend={memoryPriceBook().backend}>
        <UpsellsProvider backend={upsells.backend}>
          <UpsellBoard ticketId="t3" stage={stage} customer="Pat Lee" onApproved={onApproved} />
        </UpsellsProvider>
      </PriceBookProvider>
    </CurrentUserProvider>,
  );
  return { upsells, onApproved };
}

async function addWork(user: ReturnType<typeof userEvent.setup>, search: string, item: RegExp, qty: string) {
  await user.click(await screen.findByRole("button", { name: "Add work from the price book" }));
  const sheet = await screen.findByRole("dialog", { name: "Add work from the price book" });
  await user.type(within(sheet).getByRole("searchbox", { name: "Find work or materials" }), search);
  await user.click(within(sheet).getByRole("button", { name: item }));
  const form = await screen.findByRole("dialog", { name: /^Add / });
  const field = within(form).getByRole("spinbutton");
  await user.clear(field);
  await user.type(field, qty);
  await user.click(within(form).getByRole("button", { name: /^Add · / }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}

describe("adding work onsite", () => {
  it("shows customer prices only, adds work, and the customer approves it with a signature", async () => {
    const user = userEvent.setup();
    const { upsells, onApproved } = renderBoard();
    await screen.findByText(/No added work yet/);

    await user.click(screen.getByRole("button", { name: "Add work from the price book" }));
    const sheet = await screen.findByRole("dialog", { name: "Add work from the price book" });
    // The deck board shows its price with markup, never the cost.
    expect(within(sheet).getByRole("button", { name: /Composite deck board 16 ft/ })).toHaveTextContent("$62.40 / ea");
    expect(within(sheet).queryByText(/markup|cost/i)).not.toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: /Rush job/ })).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));

    await addWork(user, "carp", /Carpenter/, "2");
    await addWork(user, "deck board", /Composite deck board/, "3");

    const waiting = screen.getByRole("region", { name: "Waiting for the customer's approval" });
    expect(within(waiting).getByText("Carpenter")).toBeInTheDocument();
    expect(within(waiting).getByText("$187.20")).toBeInTheDocument();
    expect(within(waiting).getByText("$337.20")).toBeInTheDocument();

    // One more hour of carpentry.
    await user.click(within(waiting).getAllByRole("button", { name: "One more hr" })[0]);
    await waitFor(() => expect(within(waiting).getByText("3 hr")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Get customer approval · $412.20" }));
    const approve = await screen.findByRole("dialog", { name: "Approve added work" });
    expect(within(approve).getByRole("textbox", { name: "Your full name" })).toHaveValue("Pat Lee");
    // Without a signature it says why.
    await user.click(within(approve).getByRole("button", { name: "Approve $412.20" }));
    expect(within(approve).getByText("Draw your signature in the box.")).toBeInTheDocument();
    await user.click(within(approve).getByRole("button", { name: "Draw test signature" }));
    await user.click(within(approve).getByRole("button", { name: "Approve $412.20" }));

    const card = await screen.findByRole("region", { name: "Approved by Pat Lee" });
    expect(within(card).getByText("$412.20")).toBeInTheDocument();
    expect(within(card).getByRole("img", { name: "Signature of Pat Lee" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Waiting for the customer's approval" })).not.toBeInTheDocument();
    expect(onApproved).toHaveBeenCalledWith(expect.objectContaining({ total: 412.2, signerName: "Pat Lee" }));
    expect([...upsells.upsells.values()].every((u) => u.status === "approved")).toBe(true);
  });

  it("marks work the customer turned down, and can offer it again", async () => {
    const user = userEvent.setup();
    renderBoard();
    await addWork(user, "permit", /Building permit/, "1");
    await user.click(screen.getByRole("button", { name: "Customer said no" }));
    const no = await screen.findByRole("region", { name: "Declined by the customer" });
    expect(within(no).getByText("Building permit")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Get customer approval/ })).not.toBeInTheDocument();
    await user.click(within(no).getByRole("button", { name: "Offer again" }));
    expect(await screen.findByRole("button", { name: "Get customer approval · $150.00" })).toBeInTheDocument();
  });

  it("doesn't take new work once the job has gone to review", async () => {
    renderBoard("review");
    expect(await screen.findByText("No work was added onsite.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add work from the price book" })).not.toBeInTheDocument();
  });
});

describe("on the ticket", () => {
  it("adds approved work to the job total and the timeline", async () => {
    const user = userEvent.setup();
    const tickets = memoryTickets();
    const t = (await tickets.backend.list()).find((x) => x.number === 1003)!;
    await tickets.backend.move(t.id, "scheduled");
    render(
      <MemoryRouter initialEntries={["/tickets/1003"]}>
        <App initialRole="operations" tickets={tickets.backend} priceBook={memoryPriceBook().backend} upsells={memoryUpsells({ onApproved: (a) => tickets.logUpsell(a.ticketId, a.total, { signer: a.signerName, items: a.items }, null) }).backend} />
      </MemoryRouter>,
    );
    const section = (await screen.findByRole("heading", { name: "Added work" })).closest("section")!;
    expect(await within(section).findByText(/No added work yet/)).toBeInTheDocument();
    await addWork(user, "dump", /Dump trailer load/, "1");
    await user.click(screen.getByRole("button", { name: "Get customer approval · $225.00" }));
    const approve = await screen.findByRole("dialog", { name: "Approve added work" });
    await user.click(within(approve).getByRole("button", { name: "Draw test signature" }));
    await user.click(within(approve).getByRole("button", { name: "Approve $225.00" }));

    await screen.findByRole("region", { name: /Approved by/ });
    // $6,850 estimate + $225 added onsite.
    await waitFor(() => expect(screen.getAllByText("$7,075").length).toBeGreaterThan(0));
    expect(await screen.findByText(/added work onsite \(\$225\), approved and signed by/)).toBeInTheDocument();
  });
});

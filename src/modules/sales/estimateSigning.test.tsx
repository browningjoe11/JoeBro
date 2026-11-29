import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { App } from "../../App";
import { memoryEmail } from "../../core/email";
import { memorySigning } from "../../core/esign";
import { buildEstimateDocument, EMPTY_LINES, memoryEstimates } from "../../core/estimate";
import { memoryPriceBook } from "../../core/pricebook";
import { memorySettings } from "../../core/settings";
import { DEFAULT_COMPANY } from "../../core/settings/types";
import { fakeAuth } from "../../core/auth/fakeAuth";
import { memoryTickets } from "../../core/tickets";

vi.mock("../../core/estimate/pdf", async (orig) => ({
  ...(await orig<typeof import("../../core/estimate/pdf")>()),
  estimatePdf: async () => new Blob(["%PDF-1.3 test"], { type: "application/pdf" }),
  downloadEstimatePdf: async () => {},
}));
vi.mock("../../core/esign/signedPdf", async (orig) => ({
  ...(await orig<typeof import("../../core/esign/signedPdf")>()),
  signedEstimatePdf: async () => new Blob(["%PDF-1.4 signed copy"], { type: "application/pdf" }),
}));
// jsdom has no canvas: stand in a pad that "draws" on click.
vi.mock("../../ui/SignaturePad", () => ({
  SignaturePad: ({ onChange }: { onChange: (png: string | null) => void }) => (
    <button type="button" onClick={() => onChange("data:image/png;base64," + "iVBORw0KGgo".repeat(30))}>
      Draw test signature
    </button>
  ),
}));

const lines = { ...EMPTY_LINES, adders: [{ id: "a1", name: "Vinyl siding, front and side walls", unit: "job", quantity: 1, price: 9800 }] };

async function setupOffice() {
  const tickets = memoryTickets();
  const estimates = memoryEstimates();
  const signing = memorySigning();
  const settings = memorySettings({ company: { phone: "(302) 555-0100" } });
  const t = (await tickets.backend.list()).find((x) => x.number === 1002)!;
  await tickets.backend.move(t.id, "estimating");
  const id = await estimates.backend.create({ ticketId: t.id, title: "Siding replacement" }, null);
  await estimates.backend.saveVersion(id, { title: "Siding replacement", lines, notes: "New vinyl siding.", internalNotes: "", total: 9800, label: "" }, null);
  render(
    <MemoryRouter initialEntries={[`/sales/estimates/${id}/document`]}>
      <App initialRole="sales" tickets={tickets.backend} estimates={estimates.backend} priceBook={memoryPriceBook().backend} settings={settings.backend} email={memoryEmail({ ready: false }).backend} signing={signing} />
    </MemoryRouter>,
  );
  return { signing, ticketId: t.id, estimateId: id };
}

beforeEach(() => localStorage.clear());

describe("E-signature, office side", () => {
  it("puts this version's private signing link in the estimate email", async () => {
    const { signing } = await setupOffice();
    await userEvent.click(await screen.findByRole("button", { name: "Email customer" }));
    const sheet = await screen.findByRole("dialog", { name: /Email estimate to/ });
    const message = (await within(sheet).findByRole("textbox", { name: /Message/ })) as HTMLTextAreaElement;
    await waitFor(() => expect(message.value).toMatch(/review and sign the estimate online here: http:\/\/localhost(:\d+)?\/sign\/[0-9a-f]{64}/));
    expect(signing.rows).toHaveLength(1);
    expect(signing.rows[0]).toMatchObject({ version: 1, total: 9800, status: "open" });
    // Opening the email again reuses the same link.
    await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Email customer" }));
    await waitFor(() => expect(signing.rows).toHaveLength(1));
  });

  it("makes a link from the Customer signature section", async () => {
    const { signing } = await setupOffice();
    await userEvent.click(await screen.findByRole("button", { name: "Make signing link" }));
    await waitFor(() => expect(signing.rows).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Copy link" })).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`/sign/${signing.rows[0].token}`))).toBeInTheDocument();
  });
});

describe("E-signature, customer side", () => {
  async function setupCustomer(onSigned = vi.fn(async () => true)) {
    const signing = memorySigning({ onSigned });
    const doc = buildEstimateDocument({
      title: "Siding replacement",
      lines,
      notes: "Remove the storm-damaged siding and install new vinyl siding to match.",
      version: 2,
      date: "2026-11-20T15:00:00Z",
      ticket: { number: 1002, customer: "Marcus Reyes", site: "44 Mill St, Milford" },
      company: { ...DEFAULT_COMPANY, name: "Joebros Contracting Services", phone: "(302) 555-0100" },
      detail: "summary",
    });
    const req = await signing.create({ ticketId: "t-1002", estimateId: "e-1", version: 2, document: doc, total: doc.total, customerEmail: "mreyes@example.com" });
    render(
      <MemoryRouter initialEntries={[`/sign/${req.token}`]}>
        <App auth={fakeAuth([]).client} signing={signing} />
      </MemoryRouter>,
    );
    return { signing, token: req.token, onSigned };
  }

  it("shows the estimate with no login, needs name, signature and agreement, then records and locks it", async () => {
    const { signing, onSigned } = await setupCustomer();
    expect(await screen.findByRole("heading", { name: "Review and sign your estimate" })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: /Customer estimate: Siding replacement/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Sign estimate" }));
    expect(screen.getByText("Type your full name.")).toBeInTheDocument();
    expect(screen.getByText("Draw your signature in the box.")).toBeInTheDocument();
    expect(screen.getByText("Tick the box to agree.")).toBeInTheDocument();
    expect(signing.rows[0].status).toBe("open");

    await userEvent.type(screen.getByRole("textbox", { name: "Your full name" }), "Marcus  Reyes");
    await userEvent.click(screen.getByRole("button", { name: "Draw test signature" }));
    await userEvent.click(screen.getByRole("checkbox", { name: /I agree to this estimate/ }));
    await userEvent.click(screen.getByRole("button", { name: "Sign estimate" }));

    expect(await screen.findByRole("heading", { name: "Thank you, Marcus. Your estimate is signed." })).toBeInTheDocument();
    expect(onSigned).toHaveBeenCalledWith("t-1002");
    const row = signing.rows[0];
    expect(row.status).toBe("signed");
    expect(row.signed).toMatchObject({ signerName: "Marcus Reyes" });
    expect(row.signed?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(row.pdfSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(screen.getByRole("button", { name: "Download signed copy (PDF)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign estimate" })).not.toBeInTheDocument();

    // The locked PDF verifies; any other bytes don't.
    expect(await signing.verify(row.pdfSha256!)).toMatchObject({ signerName: "Marcus Reyes" });
    expect(await signing.verify("0".repeat(64))).toBeNull();
    await expect(signing.attachPdf(row.token, btoa("%PDF-1.4 changed"))).rejects.toThrow(/already locked/);
  });

  it("explains a wrong link", async () => {
    render(
      <MemoryRouter initialEntries={["/sign/abc"]}>
        <App signing={memorySigning()} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("heading", { name: "This link doesn't work" })).toBeInTheDocument();
  });
});

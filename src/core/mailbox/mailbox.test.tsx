import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { App } from "../../App";
import { fakeAuth } from "../auth/fakeAuth";
import { CurrentUserProvider } from "../currentUser";
import type { Role } from "../modules";
import { ConnectGmail, FirstRunSetup, GoogleCallbackPage, MailboxProvider, memoryMailbox, rememberReturn, SendingFrom, setupDone, type MailAccount } from ".";

const ACCOUNT: MailAccount = { email: "sam@gmail.com", provider: "google", connectedAt: "2026-11-29T12:00:00Z", lastUsedAt: null, lastError: null };

function Where() {
  const { pathname } = useLocation();
  return <p data-testid="where">{pathname}</p>;
}

function renderSetup(opts: { role?: Role; configured?: boolean; account?: MailAccount | null; path?: string } = {}) {
  const mailbox = memoryMailbox({ configured: opts.configured ?? true, account: opts.account ?? null, connects: "sam@gmail.com" });
  const go = vi.fn();
  render(
    <MemoryRouter initialEntries={[opts.path ?? "/"]}>
      <CurrentUserProvider user={{ id: "u1", name: "Sam Seller", role: opts.role ?? "sales" }}>
        <MailboxProvider backend={mailbox.backend}>
          <FirstRunSetup userId="u1" role={opts.role ?? "sales"} name="Sam Seller" go={go}>
            <Routes>
              <Route path="/connect/google" element={<GoogleCallbackPage />} />
              <Route path="*" element={<Where />} />
            </Routes>
          </FirstRunSetup>
        </MailboxProvider>
      </CurrentUserProvider>
    </MemoryRouter>,
  );
  return { mailbox, go };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("first-login setup", () => {
  it("asks people who email customers to connect Gmail, and sends them to Google", async () => {
    const { go } = renderSetup();
    expect(await screen.findByRole("heading", { name: "Welcome, Sam" })).toBeInTheDocument();
    expect(screen.queryByTestId("where")).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: /Connect Gmail/ }));
    await waitFor(() => expect(go).toHaveBeenCalledWith(`${window.location.origin}/connect/google?code=memory-code&state=memory-state`));
  });

  it("can be skipped, and isn't asked again on this browser", async () => {
    renderSetup();
    await userEvent.click(await screen.findByRole("button", { name: "Skip for now" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/");
    expect(setupDone("u1")).toBe(true);
  });

  it("doesn't show for technicians", async () => {
    renderSetup({ role: "technician" });
    expect(await screen.findByTestId("where")).toBeInTheDocument();
  });

  it("doesn't show when Google sign-in isn't set up", async () => {
    renderSetup({ configured: false });
    expect(await screen.findByTestId("where")).toBeInTheDocument();
    expect(setupDone("u1")).toBe(false);
  });

  it("doesn't show once Gmail is connected", async () => {
    renderSetup({ account: ACCOUNT });
    expect(await screen.findByTestId("where")).toBeInTheDocument();
    expect(setupDone("u1")).toBe(true);
  });
});

describe("Google callback", () => {
  it("finishes the connection and goes back where the person started", async () => {
    rememberReturn("/signature");
    const { mailbox } = renderSetup({ path: "/connect/google?code=memory-code&state=memory-state" });
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/signature"));
    expect((await mailbox.backend.status()).account?.email).toBe("sam@gmail.com");
    expect(setupDone("u1")).toBe(true);
  });

  it("explains when Google wasn't given permission", async () => {
    renderSetup({ path: "/connect/google?error=access_denied" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Google wasn't given permission");
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/signature");
  });

  it("refuses a sign-in that wasn't started here", async () => {
    renderSetup({ path: "/connect/google?code=other&state=forged" });
    expect(await screen.findByRole("alert")).toHaveTextContent("wasn't started here");
  });
});

describe("ConnectGmail", () => {
  function renderPanel(account: MailAccount | null) {
    const mailbox = memoryMailbox({ configured: true, account });
    render(
      <MemoryRouter>
        <MailboxProvider backend={mailbox.backend}>
          <ConnectGmail />
        </MailboxProvider>
      </MemoryRouter>,
    );
    return mailbox;
  }

  it("sends a test email and disconnects", async () => {
    const mailbox = renderPanel(ACCOUNT);
    expect(await screen.findByText("sam@gmail.com")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send a test email" }));
    expect(await screen.findByText(/Test email sent to sam@gmail.com/)).toBeInTheDocument();
    expect(mailbox.sentTests).toEqual(["sam@gmail.com"]);
    await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("button", { name: /Connect Gmail/ })).toBeInTheDocument();
  });

  it("shows the last sending problem and offers to connect again", async () => {
    renderPanel({ ...ACCOUNT, lastError: "Google no longer accepts the connection." });
    expect(await screen.findByRole("alert")).toHaveTextContent("Google no longer accepts the connection.");
    expect(screen.getByRole("button", { name: "Connect again" })).toBeInTheDocument();
  });
});

describe("SendingFrom", () => {
  const show = (status: Parameters<typeof SendingFrom>[0]["status"]) =>
    render(
      <MemoryRouter>
        <SendingFrom status={status} />
      </MemoryRouter>,
    );

  it("names the sender's Gmail", () => {
    show({ ready: true, via: "gmail", from: "sam@gmail.com" });
    expect(screen.getByText(/Sending from your Gmail/)).toHaveTextContent("sam@gmail.com");
  });

  it("offers to connect Gmail otherwise", () => {
    show({ ready: true, via: "resend", from: "estimates@joebros.com" });
    expect(screen.getByText(/company address/)).toHaveTextContent("estimates@joebros.com");
    expect(screen.getByRole("link", { name: "Connect your Gmail" })).toHaveAttribute("href", "/signature");
  });
});

describe("in the app", () => {
  it("shows the setup after a salesperson signs in", async () => {
    const fake = fakeAuth([{ email: "sam@joebros.com", password: "pw-123456", role: "sales", fullName: "Sam Seller" }], "sam@joebros.com");
    const mailbox = memoryMailbox({ configured: true });
    render(
      <MemoryRouter initialEntries={["/"]}>
        <App auth={fake.client} mailbox={mailbox.backend} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("heading", { name: "Welcome, Sam" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(await screen.findByRole("navigation")).toBeInTheDocument();
  });
});

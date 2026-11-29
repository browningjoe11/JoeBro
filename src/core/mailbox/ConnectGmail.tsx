import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Button } from "../../ui";
import { useCurrentUser } from "../currentUser";
import type { Role } from "../modules";
import { useMailbox } from "./MailboxProvider";
import {
  GOOGLE_CALLBACK_PATH,
  googleRedirectUri,
  MAIL_SENDER_ROLES,
  markSetupDone,
  rememberReturn,
  setupDone,
  takeReturn,
  type MailboxStatus,
} from "./types";
import "./mailbox.css";

type Note = { tone: "ok" | "bad"; text: string } | null;

interface ConnectGmailProps {
  /** Where to come back to after Google's sign-in page. */
  returnTo?: string;
  /** Opens Google's sign-in page. Tests pass their own. */
  go?: (url: string) => void;
  /** Called whenever the status loads or changes. */
  onStatus?: (s: MailboxStatus) => void;
}

/** Connect, test or disconnect the signed-in person's own Gmail. */
export function ConnectGmail({ returnTo = "/signature", go = (url) => window.location.assign(url), onStatus }: ConnectGmailProps) {
  const mailbox = useMailbox();
  const [status, setStatus] = useState<MailboxStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const report = useRef(onStatus);
  report.current = onStatus;

  const load = () =>
    mailbox.status().then((s) => {
      setStatus(s);
      report.current?.(s);
    });
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mailbox]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNote(null);
    try {
      await action();
    } catch (e) {
      setNote({ tone: "bad", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const connect = () =>
    run(async () => {
      const url = await mailbox.startConnect(googleRedirectUri());
      rememberReturn(returnTo);
      go(url);
    });
  const test = () =>
    run(async () => {
      const to = await mailbox.sendTest();
      setNote({ tone: "ok", text: `Test email sent to ${to}. Check that inbox.` });
      await load();
    });
  const disconnect = () =>
    run(async () => {
      await mailbox.disconnect();
      setNote({ tone: "ok", text: "Gmail disconnected. Emails will use the company address, or your own email app." });
      await load();
    });

  if (!status) return <p className="settings-help">Checking your Gmail connection…</p>;
  const account = status.account;
  return (
    <div className="mailbox">
      {account ? (
        <>
          <p className="mailbox-state">
            <span className="mailbox-dot mailbox-dot--on" aria-hidden="true" /> Sending from <strong>{account.email}</strong>
          </p>
          <p className="settings-help">Customer emails you send from the app come from this Gmail and show in its Sent folder.</p>
          {account.lastError && (
            <p className="mailbox-note mailbox-note--bad" role="alert">
              Last try: {account.lastError}
            </p>
          )}
          <div className="mailbox-actions">
            <Button onClick={test} disabled={busy || !status.configured}>
              Send a test email
            </Button>
            {account.lastError && status.configured && (
              <Button onClick={connect} disabled={busy}>
                Connect again
              </Button>
            )}
            <Button variant="ghost" onClick={disconnect} disabled={busy}>
              Disconnect
            </Button>
          </div>
        </>
      ) : status.configured ? (
        <>
          <p className="settings-help">
            Connect your Gmail so estimates, visit confirmations and day notices go out from your own address and show in your Sent folder. Google asks once for permission to
            send email for you; the app can't read your inbox.
          </p>
          <div className="mailbox-actions">
            <Button variant="primary" onClick={connect} disabled={busy} icon={<GoogleMark />}>
              {busy ? "Opening Google…" : "Connect Gmail"}
            </Button>
          </div>
        </>
      ) : (
        <p className="settings-help">
          Connecting Gmail isn't switched on yet{status.reason ? `: ${status.reason}` : "."} Until then, emails use the company address or your own email app.
        </p>
      )}
      {note && (
        <p className={`mailbox-note mailbox-note--${note.tone}`} role={note.tone === "bad" ? "alert" : "status"}>
          {note.text}
        </p>
      )}
    </div>
  );
}

function GoogleMark() {
  return (
    <span className="mailbox-g" aria-hidden="true">
      G
    </span>
  );
}

function SetupFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-screen" id="main">
      <div className="auth-card mailbox-setup">
        <div className="auth-brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">
            Joebros<small>Contracting Services</small>
          </span>
        </div>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** Where Google sends people back after "Connect Gmail". Finishes the connection, then returns where they started. */
export function GoogleCallbackPage() {
  const userId = useCurrentUser().id;
  const mailbox = useMailbox();
  const navigate = useNavigate();
  const { search } = useLocation();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const q = new URLSearchParams(search);
    const denied = q.get("error");
    const code = q.get("code");
    const state = q.get("state");
    if (denied || !code || !state) {
      setError(denied === "access_denied" ? "Google wasn't given permission, so Gmail isn't connected." : "Google didn't finish the sign-in, so Gmail isn't connected.");
      return;
    }
    mailbox.finishConnect({ code, state, redirectUri: googleRedirectUri() }).then(
      () => {
        if (userId) markSetupDone(userId);
        navigate(takeReturn(), { replace: true });
      },
      (e: Error) => setError(e.message),
    );
  }, [mailbox, navigate, search, userId]);

  return (
    <SetupFrame title={error ? "Gmail isn't connected" : "Connecting Gmail…"}>
      {error ? (
        <>
          <p className="auth-error" role="alert">
            {error}
          </p>
          <div className="auth-actions">
            <Link className="btn btn--primary btn--md" to="/signature">
              Try again
            </Link>
            <Link className="btn btn--ghost btn--md" to="/">
              Go to the app
            </Link>
          </div>
        </>
      ) : (
        <p className="auth-loading">Finishing the Google sign-in…</p>
      )}
    </SetupFrame>
  );
}

interface FirstRunSetupProps {
  userId: string | null;
  role: Role;
  name?: string;
  children: ReactNode;
  go?: (url: string) => void;
}

/**
 * The first-login setup: people who email customers (admin, sales, operations) are asked
 * once to connect their Gmail before they start. Shows only when Google sign-in is set up
 * and they haven't connected or skipped it on this browser.
 */
export function FirstRunSetup({ userId, role, name, children, go }: FirstRunSetupProps) {
  const mailbox = useMailbox();
  const { pathname } = useLocation();
  const asks = !!userId && (MAIL_SENDER_ROLES as readonly Role[]).includes(role) && !setupDone(userId);
  const [show, setShow] = useState<boolean | null>(asks ? null : false);

  useEffect(() => {
    if (!asks) return setShow(false);
    let live = true;
    mailbox.status().then(
      (s) => {
        if (!live) return;
        if (s.account) markSetupDone(userId!);
        setShow(s.configured && !s.account);
      },
      () => live && setShow(false),
    );
    return () => {
      live = false;
    };
  }, [asks, mailbox, userId]);

  if (pathname === GOOGLE_CALLBACK_PATH || show === false) return <>{children}</>;
  if (show === null) {
    return (
      <main className="auth-screen" id="main" aria-busy="true">
        <p className="auth-loading">Loading…</p>
      </main>
    );
  }
  const skip = () => {
    markSetupDone(userId!);
    setShow(false);
  };
  const first = (name ?? "").trim().split(/\s+/)[0];
  return (
    <SetupFrame title={first ? `Welcome, ${first}` : "Welcome"}>
      <p className="auth-text">One quick step before you start: connect the Gmail you email customers from.</p>
      <ConnectGmail returnTo={pathname === "/" ? "/" : pathname} go={go} />
      <p className="auth-switch">
        You can connect it later on the Email signature page.{" "}
        <button type="button" className="mailbox-skip" onClick={skip}>
          Skip for now
        </button>
      </p>
    </SetupFrame>
  );
}

/** One line in a compose sheet: which address the email goes out from, or how to connect Gmail. */
export function SendingFrom({ status }: { status: { ready: boolean; via?: "gmail" | "resend"; from?: string } | null }) {
  if (!status) return null;
  if (status.ready && status.via === "gmail") {
    return (
      <p className="mailbox-from">
        Sending from your Gmail, <strong>{status.from}</strong>.
      </p>
    );
  }
  return (
    <p className="mailbox-from">
      {status.ready && status.from ? (
        <>
          Sending from the company address, <strong>{status.from}</strong>.{" "}
        </>
      ) : null}
      <Link to="/signature">Connect your Gmail</Link> to send from your own address.
    </p>
  );
}

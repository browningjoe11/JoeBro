import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AccountPendingScreen, AuthProvider, LoadingScreen, LoginPage, useAuth, type AuthClient } from "./core/auth";
import { Layout, type Account } from "./core/Layout";
import { ContactsProvider, memoryContacts, type ContactsBackend } from "./core/contacts";
import { CurrentUserProvider, type CurrentUser } from "./core/currentUser";
import type { Role } from "./core/modules";
import { memoryPriceBook, PriceBookProvider, type PriceBookBackend } from "./core/pricebook";
import { memorySettings, modulesOffFor, SettingsProvider, useSettings, type SettingsBackend } from "./core/settings";
import { memoryTickets, TicketsProvider, type TicketsBackend } from "./core/tickets";
import { CalendarProvider, memoryCalendar, type CalendarBackend } from "./core/calendar";
import { CrewsProvider, memoryCrews, type CrewsBackend } from "./core/crews";
import { GeoProvider, memoryGeo, type GeoBackend } from "./core/map";
import { ImportProvider, memoryImport, type ImportBackend } from "./core/import";
import { EstimatesProvider, memoryEstimates, type EstimatesBackend } from "./core/estimate";
import { memorySignatures, SignaturesProvider, type SignatureBackend } from "./core/signature";
import { memoryPhotos, PhotosProvider, type PhotosBackend } from "./core/photos";
import { memoryUpsells, UpsellsProvider, type UpsellsBackend } from "./core/upsells";
import { EmailProvider, memoryEmail, type EmailBackend } from "./core/email";
import { memorySigning, SigningProvider, type SigningBackend } from "./core/esign";
import { SignEstimatePage } from "./modules/sales/SignEstimatePage";
import { FirstRunSetup, GoogleCallbackPage, MailboxProvider, memoryMailbox, type MailboxBackend } from "./core/mailbox";
import { memoryNotices, NoticeProvider, type NoticeBackend } from "./core/notice";
import { buildScope, CompletionProvider, memoryCompletion, type CompletionBackend } from "./core/completion";
import { InvoicesProvider, memoryInvoices, type InvoicesBackend } from "./core/invoice";
import { MODULES, modulesFor } from "./modules/registry";
import { clearOfflineDays } from "./core/onsite";

interface AppProps {
  /** Sign-in service. Without one the app runs in preview mode: no sign-in, pick a role to look around. */
  auth?: AuthClient | null;
  /** Starting role for preview mode. */
  initialRole?: Role;
  /** Where company settings and dropdown lists live. Preview mode keeps them in memory. */
  settings?: SettingsBackend;
  /** Where tickets live. Preview mode uses in-memory sample tickets. */
  tickets?: TicketsBackend;
  /** Where customers and their properties live. Preview mode uses in-memory sample customers. */
  contacts?: ContactsBackend;
  /** Where calendar bookings live. Preview mode uses in-memory sample bookings. */
  calendar?: CalendarBackend;
  /** Where the price book lives. Preview mode uses in-memory sample items. */
  priceBook?: PriceBookBackend;
  /** Where an old-CRM import is checked and saved. Preview mode keeps it in memory. */
  crmImport?: ImportBackend;
  /** Where crews and technicians live. Preview mode uses in-memory sample crews. */
  crews?: CrewsBackend;
  /** Turns job-site addresses into map positions. Preview mode uses fixed sample positions. */
  geo?: GeoBackend;
  /** Where estimates and their saved versions live. Preview mode keeps them in memory. */
  estimates?: EstimatesBackend;
  /** Where email signatures live. Preview mode keeps them in memory. */
  signatures?: SignatureBackend;
  /** Where before and after photos live. Preview mode keeps them in memory. */
  photos?: PhotosBackend;
  /** Onsite upsells and the customer's approvals. Preview mode keeps them in memory. */
  upsells?: UpsellsBackend;
  /** Email templates, the estimate email log and the send service. Preview mode keeps them in memory and doesn't send. */
  email?: EmailBackend;
  /** Signing links and signed estimates; also serves the customer's /sign/:token page, which needs no login. Preview mode keeps them in memory. */
  signing?: SigningBackend;
  /** Day notices (O5): the log and the send service. Preview mode keeps them in memory and doesn't send. */
  notices?: NoticeBackend;
  /** Completion reports (M4). Preview mode keeps them in memory. */
  completion?: CompletionBackend;
  /** The signed-in person's own Gmail connection. Preview mode pretends Google isn't set up. */
  mailbox?: MailboxBackend;
  /** Invoices (I1) and their payments. Preview mode keeps them in memory. */
  invoices?: InvoicesBackend;
}

type Backends = {
  settings?: SettingsBackend;
  tickets?: TicketsBackend;
  contacts?: ContactsBackend;
  calendar?: CalendarBackend;
  priceBook?: PriceBookBackend;
  crmImport?: ImportBackend;
  crews?: CrewsBackend;
  geo?: GeoBackend;
  estimates?: EstimatesBackend;
  signatures?: SignatureBackend;
  photos?: PhotosBackend;
  upsells?: UpsellsBackend;
  email?: EmailBackend;
  notices?: NoticeBackend;
  completion?: CompletionBackend;
  mailbox?: MailboxBackend;
  invoices?: InvoicesBackend;
};

export function App({ auth = null, initialRole = "admin", settings, tickets, contacts, calendar, priceBook, crmImport, crews, geo, estimates, signatures, photos, upsells, email, notices, signing, completion, mailbox, invoices }: AppProps) {
  const backends = { settings, tickets, contacts, calendar, priceBook, crmImport, crews, geo, estimates, signatures, photos, upsells, email, notices, completion, mailbox, invoices };
  const [previewSigning] = useState(() => memorySigning());
  const main = !auth ? (
    <PreviewApp initialRole={initialRole} backends={backends} />
  ) : (
    <AuthProvider client={auth}>
      <SignedInApp backends={backends} />
    </AuthProvider>
  );
  return (
    <SigningProvider backend={signing ?? previewSigning}>
      <Routes>
        {/* The customer's signing page: no login, the private link is the key. */}
        <Route path="/sign/:token" element={<SignEstimatePage />} />
        <Route path="/*" element={main} />
      </Routes>
    </SigningProvider>
  );
}

/** Shows the sign-in screen until someone signs in, then the modules their role allows. */
function SignedInApp({ backends }: { backends: Backends }) {
  const { status, profile, session, signOut } = useAuth();
  if (status === "loading") return <LoadingScreen />;
  if (status === "signed-out") return <LoginPage />;
  if (!profile?.active) return <AccountPendingScreen />;
  const account: Account = {
    name: profile.fullName,
    email: profile.email ?? session?.email ?? null,
    role: profile.role,
    onSignOut: () => {
      // Saved My Day copies hold customer details: they go with the login.
      clearOfflineDays();
      void signOut();
    },
  };
  return (
    <WithData
      backends={backends}
      user={{
        id: profile.id,
        name: profile.fullName || account.email || "",
        email: account.email,
        role: profile.role,
      }}
    >
      <FirstRunSetup userId={profile.id} role={profile.role} name={profile.fullName}>
        <AppRoutes role={profile.role} account={account} hidden={profile.hiddenModules} />
      </FirstRunSetup>
    </WithData>
  );
}

function PreviewApp({ initialRole, backends }: { initialRole: Role; backends: Backends }) {
  const [role, setRole] = useState<Role>(initialRole);
  return (
    <WithData backends={backends} user={{ id: null, name: "Preview", role }}>
      <AppRoutes role={role} preview={{ role, onRoleChange: setRole }} />
    </WithData>
  );
}

/** Data the screens share once someone is in. Without real backends (preview) everything lives in memory. */
function WithData({ backends, user, children }: { backends: Backends; user: CurrentUser; children: ReactNode }) {
  const [fallback] = useState(() => {
    // Tickets read customer details from the contacts store, as the database joins them, so edits show everywhere.
    const contacts = memoryContacts().backend;
    const mem = memoryTickets({ contacts });
    const tickets = mem.backend;
    // Saving a version sets the ticket's estimated value, as the database does.
    const estimates = memoryEstimates({ onVersion: (ticketId, total) => tickets.update(ticketId, { estimatedValue: total }) }).backend;
    const photos = memoryPhotos().backend;
    // Approving adds the total to the ticket and its timeline, as approve_upsells does.
    const upsells = memoryUpsells({
      onApproved: (a) => mem.logUpsell(a.ticketId, a.total, { signer: a.signerName, items: a.items, approval: a.id }, a.takenBy),
    }).backend;
    return {
      settings: memorySettings().backend,
      tickets,
      estimates,
      // The checklist comes from the newest estimate (its newest version, else the draft) plus approved upsells, as job_scope does.
      completion: memoryCompletion({
        scope: async (ticketId) => {
          const [est] = await estimates.list({ ticketId });
          const [ver] = est ? await estimates.versions(est.id) : [];
          const source = ver ? { ...ver, version: ver.version } : est ? { ...est, version: null } : null;
          return buildScope(source, (await upsells.list(ticketId)).upsells);
        },
        photos: (ticketId) => photos.list(ticketId),
        onCompleted: (r) => {
          const done = r.scope.filter((i) => i.done).length;
          const before = r.photos.filter((p) => p.tag === "before").length;
          return mem.logCompleted(r.ticketId, { report: r.id, number: r.number, done, total: r.scope.length, before, after: r.photos.length - before }, r.completedBy);
        },
        onReviewed: (d) => mem.logReviewed(d.ticketId, { decision: d.decision, notes: d.notes, report: d.reportId }, d.decidedBy),
      }).backend,
      // Bills the newest estimate (its newest version, else the draft), as invoice_basis does; only Invoicing tickets.
      invoices: memoryInvoices({
        basis: async (ticketId) => {
          const [est] = await estimates.list({ ticketId });
          if (!est) return null;
          const [ver] = await estimates.versions(est.id);
          const src = ver ?? est;
          return { estimateId: est.id, version: ver ? ver.version : null, title: src.title, notes: src.notes, lines: src.lines };
        },
        stageOf: async (ticketId) => (await tickets.list()).find((t) => t.id === ticketId)?.stage ?? null,
        // The last payment closes the job (and removing one reopens it), as invoice_payments_settle_job does.
        moveTicket: (ticketId, to) => tickets.move(ticketId, to),
        onLogged: (ticketId, data, actorId) => mem.logInvoice(ticketId, data, actorId),
      }).backend,
      contacts,
      calendar: memoryCalendar().backend,
      priceBook: memoryPriceBook().backend,
      crmImport: memoryImport().backend,
      crews: memoryCrews().backend,
      geo: memoryGeo().backend,
      signatures: memorySignatures().backend,
      mailbox: memoryMailbox().backend,
      photos,
      upsells,
      // Logged emails show on the ticket's timeline, as the database trigger does.
      email: memoryEmail({
        stageOf: async (ticketId) => (await tickets.list()).find((t) => t.id === ticketId)?.stage ?? null,
        onReviewLogged: (e) => {
          mem.logEmail(e.ticketId, { type: "review_request", to: e.to, subject: e.subject, auto: e.auto, method: e.method }, e.sentBy);
        },
        onLogged: (e) => {
          mem.logEmail(e.ticketId, { to: e.to, subject: e.subject, version: e.version, total: e.total, method: e.method }, e.sentBy);
        },
        onVisitLogged: (e) => {
          mem.logEmail(e.ticketId, { type: "site_visit", to: e.to, subject: e.subject, visit_start: e.visitStart, method: e.method }, e.sentBy);
        },
        onInvoiceLogged: (e) => {
          mem.logInvoice(
            e.ticketId,
            { action: e.kind === "reminder" ? "reminded" : "emailed", invoice: e.invoiceId, number: e.invoiceNumber, amount_due: e.amountDue, due_on: e.dueOn, days_past_due: e.daysPastDue, to: e.to, subject: e.subject, method: e.method },
            e.sentBy,
          );
        },
      }).backend,
      notices: memoryNotices({
        onLogged: (n) => {
          mem.logEmail(n.ticketId, { notice: "day", to: n.to, subject: n.subject, day: n.noticeDate, arrival_start: n.arrivalStart, arrival_end: n.arrivalEnd, method: n.method }, n.sentBy);
        },
      }).backend,
    };
  });
  return (
    <CurrentUserProvider user={user}>
      <SettingsProvider backend={backends.settings ?? fallback.settings} catalog={MODULES}>
        <TicketsProvider backend={backends.tickets ?? fallback.tickets}>
          <ContactsProvider backend={backends.contacts ?? fallback.contacts}>
            <PriceBookProvider backend={backends.priceBook ?? fallback.priceBook}>
              <CrewsProvider backend={backends.crews ?? fallback.crews}>
                <CalendarProvider backend={backends.calendar ?? fallback.calendar}>
                  <GeoProvider backend={backends.geo ?? fallback.geo}>
                    <ImportProvider backend={backends.crmImport ?? fallback.crmImport}>
                      <EstimatesProvider backend={backends.estimates ?? fallback.estimates}>
                        <SignaturesProvider backend={backends.signatures ?? fallback.signatures}>
                          <MailboxProvider backend={backends.mailbox ?? fallback.mailbox}>
                          <PhotosProvider backend={backends.photos ?? fallback.photos}>
                            <UpsellsProvider backend={backends.upsells ?? fallback.upsells}>
                              <EmailProvider backend={backends.email ?? fallback.email}>
                                <NoticeProvider backend={backends.notices ?? fallback.notices}>
                                  <CompletionProvider backend={backends.completion ?? fallback.completion}>
                                    <InvoicesProvider backend={backends.invoices ?? fallback.invoices}>{children}</InvoicesProvider>
                                  </CompletionProvider>
                                </NoticeProvider>
                              </EmailProvider>
                            </UpsellsProvider>
                          </PhotosProvider>
                          </MailboxProvider>
                        </SignaturesProvider>
                      </EstimatesProvider>
                    </ImportProvider>
                  </GeoProvider>
                </CalendarProvider>
              </CrewsProvider>
            </PriceBookProvider>
          </ContactsProvider>
        </TicketsProvider>
      </SettingsProvider>
    </CurrentUserProvider>
  );
}

/** Routes are generated from the module registry, filtered by role. */
function AppRoutes({
  role,
  account,
  preview,
  hidden,
}: {
  role: Role;
  account?: Account;
  preview?: { role: Role; onRoleChange: (r: Role) => void };
  /** Modules an admin hid from this person's menu (Settings > Team). */
  hidden?: readonly string[];
}) {
  const { company } = useSettings();
  const hiddenKey = (hidden ?? []).join();
  const modules = useMemo(
    () => modulesFor(role, MODULES, modulesOffFor(company.disabledModules, hiddenKey ? hiddenKey.split(",") : [])),
    [role, company.disabledModules, hiddenKey],
  );

  useEffect(() => {
    document.title = company.name;
  }, [company.name]);
  const landing = modules.find((m) => m.homeFor?.includes(role)) ?? modules[0];
  // Opened from the home-screen icon (L2c): go straight to My Day when the role has it.
  // Only on launch: the start URL carries ?launch=app, which the redirect drops, so the logo still goes to the usual home.
  const { search } = useLocation();
  const myDay = new URLSearchParams(search).get("launch") === "app" ? modules.find((m) => m.id === "onsite") : undefined;
  const home = myDay ? "/onsite" : landing ? `/${landing.id}` : "/";

  return (
    <Routes>
      {/* Google sends people back here after "Connect Gmail". */}
      <Route path="connect/google" element={<GoogleCallbackPage />} />
      <Route element={<Layout modules={modules} account={account} preview={preview} company={company} />}>
        <Route index element={<Navigate to={home} replace />} />
        {modules.map(({ id, Page }) => (
          <Route key={id} path={`${id}/*`} element={<Page />} />
        ))}
        <Route path="*" element={<NotFound home={home} />} />
      </Route>
    </Routes>
  );
}

function NotFound({ home }: { home: string }) {
  return (
    <section className="page">
      <header className="page-head">
        <h1>Page not available</h1>
        <p>
          This page doesn't exist or your role can't open it. <a href={home}>Go to your home page</a>.
        </p>
      </header>
    </section>
  );
}

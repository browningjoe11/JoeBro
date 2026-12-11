import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { supabaseAuth } from "./core/auth";
import { supabaseCalendar } from "./core/calendar";
import { supabaseContacts } from "./core/contacts";
import { supabaseCrews } from "./core/crews";
import { supabasePriceBook } from "./core/pricebook";
import { supabaseSettings } from "./core/settings";
import { supabaseTickets } from "./core/tickets";
import { supabaseImport } from "./core/import";
import { nominatimLocator, supabaseGeo } from "./core/map";
import { orsDriveTimes } from "./core/route";
import { supabaseEstimates } from "./core/estimate";
import { supabaseSignatures } from "./core/signature";
import { supabasePhotos } from "./core/photos";
import { supabaseUpsells } from "./core/upsells";
import { supabaseCompletion } from "./core/completion";
import { supabaseEmail } from "./core/email";
import { supabaseSigning } from "./core/esign";
import { supabaseNotices } from "./core/notice";
import { supabaseMailbox } from "./core/mailbox";
import { supabaseInvoices } from "./core/invoice";
import { getSupabase } from "./lib/supabase";
import { listenForInstallPrompt, registerServiceWorker, UpdateBanner } from "./core/pwa";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/components.css";

// Installable app (L2c): save the app on the phone so it opens with weak or no signal.
listenForInstallPrompt();
if (import.meta.env.PROD) registerServiceWorker();

const supabase = getSupabase();
const auth = supabase ? supabaseAuth(supabase) : null;
const settings = supabase ? supabaseSettings(supabase) : undefined;
const tickets = supabase ? supabaseTickets(supabase) : undefined;
const contacts = supabase ? supabaseContacts(supabase) : undefined;
const calendar = supabase ? supabaseCalendar(supabase) : undefined;
const priceBook = supabase ? supabasePriceBook(supabase) : undefined;
const crmImport = supabase ? supabaseImport(supabase) : undefined;
const crews = supabase ? supabaseCrews(supabase) : undefined;
const geo = supabase ? supabaseGeo(supabase, nominatimLocator(), orsDriveTimes(import.meta.env.VITE_ORS_API_KEY)) : undefined;
const estimates = supabase ? supabaseEstimates(supabase) : undefined;
const signatures = supabase ? supabaseSignatures(supabase) : undefined;
const photos = supabase ? supabasePhotos(supabase) : undefined;
const upsells = supabase ? supabaseUpsells(supabase) : undefined;
const email = supabase ? supabaseEmail(supabase) : undefined;
const signing = supabase ? supabaseSigning(supabase) : undefined;
const notices = supabase ? supabaseNotices(supabase) : undefined;
const completion = supabase ? supabaseCompletion(supabase) : undefined;
const mailbox = supabase ? supabaseMailbox(supabase) : undefined;
const invoices = supabase ? supabaseInvoices(supabase) : undefined;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App auth={auth} settings={settings} tickets={tickets} contacts={contacts} calendar={calendar} priceBook={priceBook} crmImport={crmImport} crews={crews} geo={geo} estimates={estimates} signatures={signatures} photos={photos} upsells={upsells} email={email} notices={notices} signing={signing} completion={completion} mailbox={mailbox} invoices={invoices} />
    </BrowserRouter>
    <UpdateBanner />
  </StrictMode>,
);

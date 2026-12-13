import type { Role } from "../modules";

export interface CompanySettings {
  name: string;
  licenseNumber: string;
  phone: string;
  email: string;
  website: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  /** Small inline image (data: URL), or null for the built-in mark. */
  logoDataUrl: string | null;
  /**
   * Public web address of the same logo, for emails (Gmail and Outlook block
   * images stored inside an email). Set by publishLogo when an admin saves.
   */
  emailLogoUrl: string | null;
  /** Printed at the bottom of every customer estimate. One paragraph per line. */
  estimateTerms: string;
  /** Days an estimate's price holds after its version is saved. */
  estimateValidDays: number;
  /** Printed at the bottom of every invoice. One paragraph per line. */
  invoiceTerms: string;
  /** Days from the invoice date to the due date (0 = due on receipt). */
  invoiceDueDays: number;
  /** Link customers follow to leave a Google review (I5). Empty = not set up. */
  googleReviewUrl: string;
  /** Email the review request on its own when a job is paid in full. */
  reviewRequestAuto: boolean;
  /** Module ids an admin switched off. */
  disabledModules: string[];
}

/** Same check as company_settings_google_review_url. Null when fine (empty is fine: not set up). */
export function checkReviewUrl(url: string): string | null {
  const u = url.trim();
  if (!u) return null;
  if (u.length > 500) return "Keep the review link under 500 characters.";
  if (!/^https:\/\/\S+$/.test(u)) return "Paste the full review link, starting with https://";
  return null;
}

export type ListName = "lead_source" | "trade";

export const LIST_LABELS: Record<ListName, { title: string; singular: string; info: string }> = {
  lead_source: { title: "Lead sources", singular: "lead source", info: "Where a customer heard about you. Used on new tickets and in reports." },
  trade: { title: "Trades", singular: "trade", info: "The kind of work on a ticket. Used to group jobs and estimates." },
};

export interface ListItem {
  id: string;
  list: ListName;
  label: string;
  sort: number;
  active: boolean;
}

export interface TeamMember {
  id: string;
  email: string | null;
  fullName: string;
  role: Role;
  active: boolean;
  /** Invited but hasn't clicked the email link yet. */
  pending: boolean;
  lastSignInAt: string | null;
  /** Module ids hidden from this person's menu. A menu choice only: their role still decides what they may do. */
  hiddenModules: string[];
}

export interface Invite {
  email: string;
  fullName: string;
  role: Role;
  hiddenModules?: string[];
}

/** Everything Settings reads and writes. The real one talks to Supabase; tests and preview mode use memory. */
export interface SettingsBackend {
  loadCompany(): Promise<CompanySettings>;
  saveCompany(next: CompanySettings): Promise<void>;
  loadLists(): Promise<ListItem[]>;
  addListItem(list: ListName, label: string, sort: number): Promise<void>;
  updateListItem(id: string, patch: Partial<Pick<ListItem, "label" | "sort" | "active">>): Promise<void>;
  deleteListItem(id: string): Promise<void>;
  loadTeam(): Promise<TeamMember[]>;
  updateMember(id: string, patch: Partial<Pick<TeamMember, "fullName" | "role" | "active" | "hiddenModules">>): Promise<void>;
  invite(invite: Invite): Promise<void>;
  /** Copies a logo (data: URL) to a public web address emails can show, and returns that address. */
  publishLogo(dataUrl: string): Promise<string>;
}

/** Same wording as the database default (migration 20261213040000). */
export const DEFAULT_INVOICE_TERMS = [
  "Payment is due by the date shown above.",
  "We accept checks made out to Rays FIXITOL, cash and bank transfer.",
  "Please write the invoice number on your check. Thank you for your business.",
].join("\n");

/** Same wording as the database default (migration 20261128210000). */
export const DEFAULT_ESTIMATE_TERMS = [
  "The price above covers the labor, materials and cleanup for the work described. Anything not listed is not included.",
  "Changes to the work are priced and agreed in writing before they are done.",
  "Hidden conditions found once work begins (such as rot or damage behind walls) are shown to you and priced before any extra work.",
  "Payment terms are set out when you accept this estimate.",
].join("\n");

export const DEFAULT_COMPANY: CompanySettings = {
  name: "Rays FIXITOL",
  licenseNumber: "",
  phone: "",
  email: "",
  website: "",
  street: "",
  city: "",
  state: "DE",
  zip: "",
  logoDataUrl: null,
  emailLogoUrl: null,
  estimateTerms: DEFAULT_ESTIMATE_TERMS,
  estimateValidDays: 30,
  invoiceTerms: DEFAULT_INVOICE_TERMS,
  invoiceDueDays: 14,
  googleReviewUrl: "",
  reviewRequestAuto: true,
  disabledModules: [],
};

/** Modules that can never be switched off. */
export const CORE_MODULES = new Set(["dashboard", "settings"]);

/** Modules switched off for everyone plus the ones hidden from one person; Dashboard and Settings always stay. */
export function modulesOffFor(disabled: readonly string[], hidden: readonly string[] = []): Set<string> {
  return new Set([...disabled, ...hidden].filter((id) => !CORE_MODULES.has(id)));
}

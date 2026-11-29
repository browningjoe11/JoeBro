/**
 * Filling in estimate emails (S6): picks the template for the job, fills its
 * {{merge_fields}} from the ticket and the saved estimate version, and turns the
 * edited text into email-safe HTML with the sender's signature.
 */
import type { EstimateDocument } from "../estimate/document";
import type { CompanySettings } from "../settings/types";
import { MERGE_FIELDS, type EmailTemplate, type MergeKey, type MergeValues } from "./types";

/** The active template for this trade, else the main (default) one. */
export function pickTemplate(templates: EmailTemplate[], trade: string | null | undefined): EmailTemplate | null {
  const live = templates.filter((t) => t.active);
  const t = (trade ?? "").trim().toLowerCase();
  return (t && live.find((x) => (x.trade ?? "").trim().toLowerCase() === t)) || live.find((x) => x.isDefault) || live[0] || null;
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const longDate = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" });

/** "Dana Whitfield" → "Dana"; "Dana & Lee Whitfield" → "Dana & Lee". */
export function firstNameOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 2) return parts[0] ?? "";
  const amp = parts.findIndex((p) => p === "&" || p.toLowerCase() === "and");
  return amp === 1 && parts.length > 3 ? parts.slice(0, 3).join(" ") : parts[0];
}

export interface MergeSource {
  doc: EstimateDocument;
  ticket: { customer: string; site: string; scope: string };
  sender: { name: string };
  company: Pick<CompanySettings, "name" | "phone">;
  /** The customer's private signing link (S7), when one was made. */
  signingLink?: string;
}

/** Every merge field's value for one customer and estimate. Blank when the app doesn't know it. */
export function mergeValues({ doc, ticket, sender, company, signingLink }: MergeSource): MergeValues {
  const scope = doc.scope.length ? doc.scope.join("\n") : ticket.scope.trim() || doc.title;
  return {
    customer_first_name: firstNameOf(ticket.customer),
    customer_name: ticket.customer.trim(),
    property: ticket.site.trim(),
    estimate_title: doc.title,
    scope,
    total: money.format(doc.total),
    valid_until: longDate.format(new Date(doc.validUntil)),
    estimate_number: doc.number,
    sender_first_name: firstNameOf(sender.name),
    sender_name: sender.name.trim(),
    company_name: company.name.trim(),
    company_phone: company.phone.trim(),
    signing_link: signingLink?.trim() ?? "",
  };
}

/** Sample values for the template preview in Settings. */
export const SAMPLE_VALUES = Object.fromEntries(MERGE_FIELDS.map((f) => [f.key, f.sample])) as MergeValues;

const FIELD = /\{\{\s*([a-z_]+)\s*\}\}/g;
const KNOWN = new Set<string>(MERGE_FIELDS.map((f) => f.key));

export interface Filled {
  text: string;
  /** Fields the template uses that came out blank (worth a look before sending). */
  blank: MergeKey[];
  /** {{names}} that aren't merge fields, left as typed. */
  unknown: string[];
}

/** Replaces {{field}} with its value. Unknown names are left as typed so they're easy to spot. */
export function fillTemplate(text: string, values: MergeValues): Filled {
  const blank = new Set<MergeKey>();
  const unknown = new Set<string>();
  const out = text.replace(FIELD, (whole, key: string) => {
    if (!KNOWN.has(key)) {
      unknown.add(key);
      return whole;
    }
    const v = values[key as MergeKey] ?? "";
    if (!v.trim()) blank.add(key as MergeKey);
    return v;
  });
  return { text: out, blank: [...blank], unknown: [...unknown] };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Mail apps ignore stylesheets and CSS variables, so the email uses inline literal colors
// (the light-theme --ink value, as in the signature renderer).
const INK = "#1b2826";
const FONT = "Arial, Helvetica, sans-serif";

/** Paragraphs split on blank lines; single line breaks kept. */
export function paragraphsOf(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** The email as HTML: the edited text, then the signature. */
export function renderEmailHtml(body: string, signatureHtml: string | null): string {
  const paras = paragraphsOf(body)
    .map((p) => `<p style="margin:0 0 14px 0;font-family:${FONT};font-size:15px;line-height:22px;color:${INK};">${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
  const sig = signatureHtml ? `<div style="margin-top:18px;">${signatureHtml}</div>` : "";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:16px;"><div style="max-width:600px;">${paras}${sig}</div></body></html>`;
}

/** The plain text version: the edited text, then the signature after the usual "-- " line. */
export function renderEmailText(body: string, signatureText: string | null): string {
  const main = paragraphsOf(body).join("\n\n");
  return signatureText ? `${main}\n\n-- \n${signatureText}\n` : `${main}\n`;
}

/** mailto: link for the person's own email app (no attachment possible; they attach the downloaded PDF). */
export function mailtoHref(to: string, subject: string, text: string): string {
  return `mailto:${encodeURIComponent(to.trim())}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
}

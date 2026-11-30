/**
 * The Google review request (I5). Recording the payment that pays a job in full closes the
 * ticket; the app then emails the customer the review request on its own, from the person who
 * recorded the payment (their Gmail, else the shared address), the same way the old CRM ended a
 * job with "Ask for a review". When it can't go out on its own, the screen says why and offers
 * the compose sheet.
 */
import {
  AlreadyAskedError,
  EmailNotReadyError,
  fillTemplate,
  isEmail,
  pickTemplate,
  renderEmailHtml,
  renderEmailText,
  REVIEW_MERGE_FIELDS,
  reviewMergeValues,
  type EmailBackend,
  type EmailTemplate,
  type SentReviewRequest,
} from "../../core/email";
import type { CompanySettings } from "../../core/settings";
import { renderSignatureHtml, renderSignatureText, type EmailSignature, type SignatureBackend } from "../../core/signature";
import type { Ticket } from "../../core/tickets";

export type ReviewTicket = Pick<Ticket, "id" | "customer" | "site" | "title" | "email" | "trade">;

export interface ReviewSender {
  id: string | null;
  name: string;
  email: string | null;
}

/** Subject and message filled in for this customer, plus the parts left blank. */
export function fillReview(template: EmailTemplate, ticket: ReviewTicket, senderName: string, company: CompanySettings) {
  const values = reviewMergeValues({ ticket, sender: { name: senderName }, company });
  const subject = fillTemplate(template.subject, values, REVIEW_MERGE_FIELDS);
  const body = fillTemplate(template.body, values, REVIEW_MERGE_FIELDS);
  return { values, subject: subject.text, body: body.text, blank: [...new Set([...subject.blank, ...body.blank])] };
}

/** The email as it goes out: the message with the sender's signature, in HTML and plain text. */
export function reviewEmailParts(body: string, signature: EmailSignature | null, senderName: string, company: CompanySettings) {
  const sigHtml = signature ? renderSignatureHtml(signature, company, { logoUrl: company.emailLogoUrl }) : null;
  const sigText = signature ? renderSignatureText(signature, company) : `${senderName}\n${company.name}`;
  return { html: renderEmailHtml(body, sigHtml), text: renderEmailText(body, sigText), sigText };
}

export type AutoReviewOutcome = { sent: SentReviewRequest } | { skipped: string };

/** Why a review request can't go out on its own for this job, or null when it can. */
export function autoReviewBlocker(company: Pick<CompanySettings, "reviewRequestAuto" | "googleReviewUrl">, ticket: Pick<Ticket, "email">): string | null {
  if (!company.reviewRequestAuto) return "Automatic review requests are switched off in Settings.";
  if (!company.googleReviewUrl.trim()) return "Add your Google review link in Settings, under Company profile, and review requests go out on their own.";
  if (!isEmail(ticket.email)) return "The customer has no email address on file.";
  return null;
}

/** Sends the review request for a job that was just paid, unless something stops it. Never throws. */
export async function sendAutoReview(input: {
  ticket: ReviewTicket;
  company: CompanySettings;
  sender: ReviewSender;
  email: EmailBackend;
  signatures: SignatureBackend;
}): Promise<AutoReviewOutcome> {
  const { ticket, company, sender, email, signatures } = input;
  const blocker = autoReviewBlocker(company, ticket);
  if (blocker) return { skipped: blocker };
  try {
    const [templates, signature] = await Promise.all([email.templates(), sender.id ? signatures.get(sender.id).catch(() => null) : Promise.resolve(null)]);
    const template = pickTemplate(templates, ticket.trade, "review_request");
    if (!template) return { skipped: "There's no review request template. An admin can add one in Settings, under Email templates." };
    const senderName = signature?.fullName.trim() || sender.name;
    const filled = fillReview(template, ticket, senderName, company);
    const parts = reviewEmailParts(filled.body, signature, senderName, company);
    const sent = await email.sendReview(
      {
        ticketId: ticket.id,
        auto: true,
        to: ticket.email.trim(),
        copyMe: false,
        subject: filled.subject,
        body: filled.body,
        html: parts.html,
        text: parts.text,
        replyTo: signature?.email || sender.email || null,
        fromName: [senderName, company.name.trim()].filter(Boolean).join(" · "),
        senderEmail: sender.email,
      },
      sender.id,
    );
    return { sent };
  } catch (e) {
    if (e instanceof AlreadyAskedError) return { skipped: "A review request was already sent for this job." };
    if (e instanceof EmailNotReadyError) return { skipped: "Sending from the app isn't set up yet, so it didn't go out on its own." };
    return { skipped: `It didn't go out: ${e instanceof Error ? e.message : String(e)}` };
  }
}

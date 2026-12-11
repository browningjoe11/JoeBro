/**
 * Customer job report: the finished job written up for the customer, built from a completion
 * report (M4) and the ticket's before and after photos (M3).
 *
 * Only customer-safe things go on it: the job, the work done (names and quantities, never
 * prices), the scope of work as quoted, an optional note the office writes for the customer and
 * the photos the office picked. The tech's notes for the office never print. The PDF
 * (`jobReportPdf`) draws from this model.
 */
import type { CompletionReport } from "../completion/types";
import { companyLines, type DocParty } from "../estimate/document";
import { photosByDay, type PhotoTag, type TicketPhoto } from "../photos/types";
import type { CompanySettings } from "../settings/types";

export interface JobReportItem {
  text: string;
  /** "6 hr", "42.5 sq ft"; empty when there's nothing useful to say. */
  detail: string;
  /** Extra work approved onsite (M2). */
  addedOnsite: boolean;
}

export interface JobReportPhoto {
  id: string;
  tag: PhotoTag;
  caption: string;
  /** Link to the full-size photo, read when the PDF is drawn. */
  url: string;
}

export interface JobReportDay {
  /** "Day 1 · Monday, December 8, 2026" */
  title: string;
  photos: JobReportPhoto[];
}

export interface JobReportFact {
  label: string;
  value: string;
}

export interface JobReportDocument {
  title: string;
  ticketNumber: number;
  /** 1 for the first completion, 2 after a send-back... */
  reportNumber: number;
  /** ISO time the job was marked complete. */
  completedAt: string;
  company: DocParty & { licenseNumber: string };
  customer: DocParty;
  /** Label and value rows printed under the title (customer, job site, completed, technician...). */
  facts: JobReportFact[];
  /** Paragraphs of the scope of work as quoted. */
  scope: string[];
  done: JobReportItem[];
  /** Scope left undone; empty when the office leaves it off. */
  notDone: JobReportItem[];
  /** Paragraphs of the office's note to the customer. */
  note: string[];
  /** Before and after photos side by side, row by row. */
  pairs: [JobReportPhoto | null, JobReportPhoto | null][];
  /** Daily update photos, one entry per day they were taken, oldest first. */
  days: JobReportDay[];
  /** "Thank you for choosing ..." */
  closing: string;
}

export interface JobReportOptions {
  /** A note for the customer, written by the office. */
  note: string;
  /** Prints the scope items the tech left undone under "Still to do". */
  showNotDone: boolean;
  /** Photo ids to leave off. */
  leaveOut: string[];
}

export const DEFAULT_REPORT_OPTIONS: JobReportOptions = { note: "", showNotDone: true, leaveOut: [] };

export interface JobReportInput {
  report: CompletionReport;
  /** The ticket's photos now (links and tags as they are today). */
  photos: TicketPhoto[];
  ticket: { number: number; title: string; customer: string; site: string; phone?: string; email?: string };
  company: CompanySettings;
  /** Name of who marked the job complete, or "" when unknown. */
  technician: string;
  options?: Partial<JobReportOptions>;
}

const paragraphs = (text: string) =>
  text
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);

const longDate = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" });

/** The photos on a report that still exist, in the order they were taken, with today's tags and links. */
export function reportPhotos(report: CompletionReport, photos: TicketPhoto[]): TicketPhoto[] {
  const onReport = new Set(report.photos.map((p) => p.id));
  return [...photos].filter((p) => onReport.has(p.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function buildJobReport(input: JobReportInput): JobReportDocument {
  const { report, ticket, company } = input;
  const opts = { ...DEFAULT_REPORT_OPTIONS, ...input.options };
  const leaveOut = new Set(opts.leaveOut);
  const item = (i: CompletionReport["scope"][number]): JobReportItem => ({ text: i.text.trim() || "Work item", detail: i.detail.trim(), addedOnsite: i.source === "upsell" });

  const kept = reportPhotos(report, input.photos).filter((p) => !leaveOut.has(p.id));
  const asDoc = (p: TicketPhoto): JobReportPhoto => ({ id: p.id, tag: p.tag, caption: p.caption.trim(), url: p.url });
  const shown = kept.map(asDoc);
  const days = photosByDay(kept.filter((p) => p.tag === "progress")).map((d, i) => ({ title: `Day ${i + 1} · ${d.label}`, photos: d.photos.map(asDoc) }));
  const before = shown.filter((p) => p.tag === "before");
  const after = shown.filter((p) => p.tag === "after");
  const pairs = Array.from({ length: Math.max(before.length, after.length) }, (_, i) => [before[i] ?? null, after[i] ?? null] as [JobReportPhoto | null, JobReportPhoto | null]);

  const companyName = company.name.trim();
  const facts: JobReportFact[] = [
    { label: "Customer", value: ticket.customer.trim() },
    { label: "Job site", value: ticket.site.trim() },
    { label: "Job", value: `${ticket.title.trim() || "Job"} (ticket ${ticket.number})` },
    { label: "Completed", value: longDate.format(new Date(report.completedAt)) },
    { label: "Technician", value: input.technician.trim() },
  ].filter((f) => f.value);

  return {
    title: ticket.title.trim() || "Job report",
    ticketNumber: ticket.number,
    reportNumber: report.number,
    completedAt: report.completedAt,
    company: { name: companyName, lines: companyLines(company), licenseNumber: company.licenseNumber.trim() },
    customer: { name: ticket.customer.trim() || "Customer", lines: [ticket.site, ticket.phone ?? "", ticket.email ?? ""].map((s) => s.trim()).filter(Boolean) },
    facts,
    scope: paragraphs(report.scopeNotes),
    done: report.scope.filter((i) => i.done).map(item),
    notDone: opts.showNotDone ? report.scope.filter((i) => !i.done).map(item) : [],
    note: paragraphs(opts.note),
    pairs,
    days,
    closing: `Thank you for choosing ${companyName || "us"}. If you have any questions about this work, just reply or give us a call.`,
  };
}

/** "Deck rebuild - Job report 1001.pdf" with characters file systems dislike taken out. */
export function jobReportFileName(doc: JobReportDocument): string {
  const base = `${doc.title} - Job report ${doc.ticketNumber}${doc.reportNumber > 1 ? `-${doc.reportNumber}` : ""}`
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${base}.pdf`;
}

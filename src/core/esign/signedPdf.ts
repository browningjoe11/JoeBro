/**
 * The signed estimate PDF (S7): the customer document exactly as S4 draws it, plus a
 * signature certificate page with the drawn signature, typed name, time, IP address,
 * device and the record's fingerprints. The file is stored once and its SHA-256 kept,
 * so any later change to it is caught (SigningBackend.verify).
 *
 * Colors are literal on purpose (a PDF can't read CSS tokens); they match --paper-*.
 */
import { drawEstimate, pdfSafe, type PdfOptions } from "../estimate/pdf";
import type { EstimateDocument } from "../estimate/document";
import type { SignedRecord } from "./types";

const INK = "#1b2826";
const MUTED = "#5b6866";
const LINE = "#d5dcda";
const ACCENT = "#1f5e5b";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const when = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "long",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
});

/** "May 4, 2026, 3:12:09 PM EDT". */
export const formatSignedAt = (iso: string) => when.format(new Date(iso));

export function signedFileName(doc: EstimateDocument): string {
  const base = `${doc.title} - Signed estimate${doc.number ? ` ${doc.number}` : ""}`;
  return `${base.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim()}.pdf`;
}

export async function signedEstimatePdf(doc: EstimateDocument, record: SignedRecord, opts: PdfOptions = {}): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  pdf.setProperties({ title: `${doc.title} - signed`, subject: `Signed estimate ${doc.number}`, keywords: `fingerprint ${record.fingerprint}` });
  drawEstimate(pdf, doc, opts);

  pdf.addPage();
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const M = 48;
  const right = W - M;
  let y = M;
  const font = (size: number, style: "normal" | "bold" = "normal", color = INK) => {
    pdf.setFont("helvetica", style);
    pdf.setFontSize(size);
    pdf.setTextColor(color);
  };
  const rule = () => {
    pdf.setDrawColor(LINE);
    pdf.setLineWidth(0.75);
    pdf.line(M, y, right, y);
  };

  font(18, "bold", ACCENT);
  pdf.text("Signature certificate", M, y + 14);
  y += 30;
  font(10.5, "normal", MUTED);
  const intro = pdf.splitTextToSize(
    pdfSafe(`Estimate ${doc.number} "${doc.title}" for ${doc.customer.name}, total ${money.format(doc.total)}, was reviewed and signed electronically by the customer from a private link.`),
    right - M,
  );
  pdf.text(intro, M, y + 10);
  y += intro.length * 14 + 16;
  rule();
  y += 18;

  font(9, "bold", MUTED);
  pdf.text("SIGNATURE", M, y);
  y += 8;
  try {
    const props = pdf.getImageProperties(record.signature);
    const maxW = 260;
    const maxH = 90;
    const scale = Math.min(maxW / props.width, maxH / props.height);
    pdf.addImage(record.signature, "PNG", M, y, props.width * scale, props.height * scale);
    y += props.height * scale + 6;
  } catch {
    y += 6;
  }
  pdf.setDrawColor(INK);
  pdf.line(M, y, M + 260, y);
  y += 14;
  font(12, "bold");
  pdf.text(pdfSafe(record.signerName), M, y);
  y += 26;

  const rows: [string, string][] = [
    ["Signed", formatSignedAt(record.signedAt)],
    ["IP address", record.signerIp ?? "Not recorded"],
    ["Device", record.signerDevice || "Not recorded"],
    ["Record ID", record.recordId],
    ["Document fingerprint (SHA-256)", record.documentHash],
    ["Record fingerprint (SHA-256)", record.fingerprint],
  ];
  for (const [label, value] of rows) {
    font(9, "bold", MUTED);
    pdf.text(label.toUpperCase(), M, y);
    y += 13;
    font(10, "normal");
    const lines = pdf.splitTextToSize(pdfSafe(value), right - M);
    pdf.text(lines, M, y);
    y += lines.length * 13 + 10;
  }

  y += 4;
  rule();
  y += 18;
  font(9.5, "normal", MUTED);
  const note = pdf.splitTextToSize(
    "The record fingerprint is worked out by the company's database from the document, the typed name, the drawn signature, the time, the IP address and the device; changing any of them changes it. This PDF was locked when it was signed and its own SHA-256 is stored with the record, so any change to this file is detected when it is checked in the app.",
    right - M,
  );
  pdf.text(note, M, y);

  font(8.5, "normal", MUTED);
  pdf.text(pdfSafe(`${doc.company.name} · Estimate ${doc.number} · Signature certificate`), M, H - M + 6);
  return pdf.output("blob");
}

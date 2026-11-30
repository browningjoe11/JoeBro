/** The invoice as a PDF, drawn with the estimate PDF's layout (S4) from the same InvoiceDocument as the web page. */
import { drawEstimate, formatDocDate, type PdfOptions, type PdfVariant } from "../estimate/pdf";
import type { InvoiceDocument } from "./document";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function invoiceVariant(doc: InvoiceDocument): PdfVariant {
  const after: PdfVariant["after"] = [];
  if (doc.paymentSchedule.length) {
    after.push({ label: "Payment schedule", amount: "", heading: true });
    for (const r of doc.paymentSchedule) after.push({ label: r.label, detail: r.note, amount: money.format(r.amount), strong: false });
    after.push({ label: `This invoice: ${doc.partName}`, amount: money.format(doc.amount), strong: true });
  }
  for (const p of doc.payments) after.push({ label: `${p.label} (${formatDocDate(p.date)})`, amount: `-${money.format(p.amount)}` });
  if (!doc.isVoid) after.push({ label: "Balance due", amount: money.format(doc.balance), strong: true });
  return {
    heading: "INVOICE",
    meta: [`No. ${doc.invoiceNumber}`, ...(doc.partName ? [doc.partName] : []), `Date: ${formatDocDate(doc.issuedOn)}`, `Due: ${formatDocDate(doc.dueOn)}`, ...(doc.basis ? [`For ${doc.basis}`] : [])],
    forLabel: "BILL TO",
    after,
    signature: false,
    footer: `Invoice ${doc.invoiceNumber}`,
    stamp: doc.isVoid ? "VOID: not payable" : doc.balance <= 0 && doc.amount > 0 ? "PAID IN FULL" : undefined,
  };
}

/** Builds the PDF and resolves to its bytes as a Blob. */
export async function invoicePdf(doc: InvoiceDocument, opts: Omit<PdfOptions, "variant"> = {}): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  drawEstimate(pdf, doc, { ...opts, variant: invoiceVariant(doc) });
  return pdf.output("blob");
}

/** Builds the PDF and saves it to the person's Downloads. */
export async function downloadInvoicePdf(doc: InvoiceDocument, fileName: string, opts: Omit<PdfOptions, "variant"> = {}): Promise<void> {
  const blob = await invoicePdf(doc, opts);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

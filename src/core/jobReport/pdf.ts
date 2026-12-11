/**
 * The customer job report as a PDF, in the same letterhead and type as the estimate (S4) and
 * invoice PDFs. Text is real PDF text; photos are shrunk JPEGs so a report with a dozen photos
 * stays a few megabytes at most. jsPDF loads only when someone asks for a report.
 */
import type { jsPDF as JsPDF } from "jspdf";
import { drawFooters, drawLetterhead, formatDocDate, pdfSafe, PDF_COLORS, PDF_MARGIN, type PdfOptions } from "../estimate/pdf";
import type { JobReportDocument, JobReportItem, JobReportPhoto } from "./document";

const { ink: INK, muted: MUTED, line: LINE, accent: ACCENT } = PDF_COLORS;

export interface PdfImage {
  /** A data: URL (JPEG or PNG). */
  data: string;
  width: number;
  height: number;
}

export interface JobReportPdfOptions {
  logo?: PdfOptions["logo"];
  /** The photos, by id, already read and shrunk (see `loadPhotoForPdf`). A photo missing here prints as a note. */
  images?: Map<string, PdfImage>;
}

/** Longest side of a photo in the PDF, in pixels: sharp at the printed size, small in the file. */
const PHOTO_PX = 1100;
/** A photo that hasn't loaded by then is left as a note rather than holding up the report. */
const LOAD_TIMEOUT_MS = 20_000;

/**
 * Reads a photo (a signed link or data: URL) and shrinks it to a JPEG for the PDF.
 * Null when it can't be read, so one bad photo doesn't stop the report.
 */
export async function loadPhotoForPdf(url: string): Promise<PdfImage | null> {
  if (!url || typeof document === "undefined" || typeof Image === "undefined") return null;
  let objectUrl = "";
  try {
    let src = url;
    if (!url.startsWith("data:")) {
      const res = await fetch(url);
      if (!res.ok) return null;
      objectUrl = URL.createObjectURL(await res.blob());
      src = objectUrl;
    }
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("photo timed out")), LOAD_TIMEOUT_MS);
      img.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      img.onerror = () => {
        clearTimeout(timer);
        reject(new Error("photo"));
      };
      img.src = src;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, PHOTO_PX / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.82);
    if (!data.startsWith("data:image/")) return null;
    return { data, width: canvas.width, height: canvas.height };
  } catch {
    return null;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/** Reads every photo on the report, a few at a time. */
export async function loadReportImages(doc: JobReportDocument, load: (url: string) => Promise<PdfImage | null> = loadPhotoForPdf): Promise<Map<string, PdfImage>> {
  const photos = [...doc.pairs.flat(), ...doc.days.flatMap((d) => d.photos)].filter((p): p is JobReportPhoto => !!p);
  const out = new Map<string, PdfImage>();
  for (let i = 0; i < photos.length; i += 4) {
    const batch = photos.slice(i, i + 4);
    const read = await Promise.all(batch.map((p) => load(p.url)));
    batch.forEach((p, j) => {
      const img = read[j];
      if (img) out.set(p.id, img);
    });
  }
  return out;
}

/** Builds the PDF and resolves to its bytes as a Blob. */
export async function jobReportPdf(doc: JobReportDocument, opts: JobReportPdfOptions = {}): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  drawJobReport(pdf, doc, opts);
  return pdf.output("blob");
}

/** Builds the PDF and saves it to the person's Downloads. */
export async function downloadJobReportPdf(doc: JobReportDocument, fileName: string, opts: JobReportPdfOptions = {}): Promise<void> {
  const blob = await jobReportPdf(doc, opts);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function drawJobReport(pdf: JsPDF, doc: JobReportDocument, opts: JobReportPdfOptions = {}): void {
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const M = PDF_MARGIN;
  const right = W - M;
  const width = right - M;
  const bottom = H - M - 18; // room for the page footer
  const images = opts.images ?? new Map<string, PdfImage>();

  const font = (size: number, style: "normal" | "bold" = "normal", color: string = INK) => {
    pdf.setFont("helvetica", style);
    pdf.setFontSize(size);
    pdf.setTextColor(color);
  };
  const lineH = (size: number) => size * 1.35;
  const wrap = (text: string, w: number) => pdf.splitTextToSize(pdfSafe(text), w) as string[];
  const rule = (at: number, color: string = LINE, w = 0.75) => {
    pdf.setDrawColor(color);
    pdf.setLineWidth(w);
    pdf.line(M, at, right, at);
  };
  let y = M;
  const ensure = (needed: number) => {
    if (y + needed <= bottom) return false;
    pdf.addPage();
    y = M;
    return true;
  };
  const heading = (text: string) => {
    ensure(48);
    y += 6;
    font(11, "bold", ACCENT);
    pdf.text(pdfSafe(text), M, y);
    y += 6;
    rule(y, ACCENT, 1);
    y += 16;
  };
  const paragraphsOut = (paras: string[], size = 10, color: string = INK) => {
    font(size, "normal", color);
    for (const p of paras) {
      for (const l of wrap(p, width)) {
        ensure(lineH(size));
        font(size, "normal", color);
        pdf.text(l, M, y);
        y += lineH(size);
      }
      y += 4;
    }
  };

  // ---------- letterhead ----------
  const meta = [`Ticket ${doc.ticketNumber}`, `Completed: ${formatDocDate(doc.completedAt)}`, ...(doc.reportNumber > 1 ? [`Report ${doc.reportNumber}`] : [])];
  y = drawLetterhead(pdf, { company: doc.company, heading: "JOB REPORT", meta, logo: opts.logo });

  // ---------- title and facts ----------
  font(15, "bold");
  for (const l of wrap(doc.title, width)) {
    ensure(lineH(15));
    pdf.text(l, M, y);
    y += lineH(15);
  }
  y += 6;
  const labelW = 130;
  for (const f of doc.facts) {
    const lines = wrap(f.value, width - labelW);
    ensure(lines.length * lineH(10) + 10);
    font(10, "bold");
    pdf.text(pdfSafe(f.label), M, y);
    font(10);
    lines.forEach((l, i) => pdf.text(l, M + labelW, y + i * lineH(10)));
    y += lines.length * lineH(10) + 4;
    rule(y - 1);
    y += 10;
  }
  y += 4;

  // ---------- scope ----------
  if (doc.scope.length) {
    heading("Scope of work");
    paragraphsOut(doc.scope);
  }

  // ---------- work ----------
  const detailW = 110;
  const itemList = (items: JobReportItem[], done: boolean) => {
    for (const it of items) {
      const label = it.addedOnsite ? `${it.text} (added onsite)` : it.text;
      const lines = wrap(label, width - 22 - detailW);
      ensure(lines.length * lineH(10) + 6);
      // A drawn check or empty box: the PDF's built-in fonts have no check mark.
      pdf.setLineWidth(1.2);
      if (done) {
        pdf.setDrawColor(ACCENT);
        pdf.line(M + 1, y - 3.5, M + 4.5, y);
        pdf.line(M + 4.5, y, M + 11, y - 8);
      } else {
        pdf.setDrawColor(MUTED);
        pdf.setLineWidth(0.9);
        pdf.rect(M + 1, y - 8, 9, 9);
      }
      font(10, "normal", done ? INK : MUTED);
      lines.forEach((l, i) => pdf.text(l, M + 22, y + i * lineH(10)));
      if (it.detail) {
        font(10, "normal", MUTED);
        pdf.text(pdfSafe(it.detail), right, y, { align: "right" });
      }
      y += lines.length * lineH(10) + 5;
    }
  };
  heading("Work completed");
  if (doc.done.length) itemList(doc.done, true);
  else paragraphsOut(["The work is described in the notes below."], 10, MUTED);
  if (doc.notDone.length) {
    y += 4;
    heading("Still to do");
    itemList(doc.notDone, false);
  }

  // ---------- note ----------
  if (doc.note.length) {
    y += 4;
    heading("Notes");
    paragraphsOut(doc.note);
  }

  // ---------- photos ----------
  const gap = 18;
  const colW = (width - gap) / 2;
  const colX = [M, M + colW + gap];
  const fitIn = (img: PdfImage | undefined, maxH: number, maxW = colW) => {
    if (!img) return { w: maxW, h: 60 };
    const r = Math.min(maxW / img.width, maxH / img.height);
    return { w: img.width * r, h: img.height * r };
  };
  /** One photo at (x, y) in its fitted size, with its caption underneath. */
  const drawPhoto = (p: JobReportPhoto, x: number, s: { w: number; h: number }, cap: string[]) => {
    const img = images.get(p.id);
    if (img) {
      try {
        pdf.addImage(img.data, img.data.startsWith("data:image/png") ? "PNG" : "JPEG", x, y, s.w, s.h, `photo-${p.id}`, "FAST");
      } catch {
        font(9, "normal", MUTED);
        pdf.text("Photo couldn't be added", x, y + 14);
      }
    } else {
      pdf.setDrawColor(LINE);
      pdf.setLineWidth(0.75);
      pdf.rect(x, y, s.w, s.h);
      font(9, "normal", MUTED);
      pdf.text("Photo couldn't be loaded", x + 8, y + 32);
    }
    font(9, "normal", MUTED);
    cap.forEach((l, j) => pdf.text(l, x, y + s.h + 12 + j * lineH(9)));
  };
  if (doc.pairs.length) {
    const maxH = 230;
    const colHeads = () => {
      font(9, "bold", MUTED);
      pdf.text("BEFORE", colX[0], y);
      pdf.text("AFTER", colX[1], y);
      y += 10;
    };
    const fit = (img: PdfImage | undefined) => fitIn(img, maxH);
    const measure = (pair: (typeof doc.pairs)[number]) => {
      const sizes = pair.map((p) => (p ? fit(images.get(p.id)) : { w: 0, h: 0 }));
      const caps = pair.map((p) => (p?.caption ? wrap(p.caption, colW) : []));
      return { sizes, caps, rowH: Math.max(...sizes.map((sz) => sz.h)) + Math.max(...caps.map((c) => c.length)) * lineH(9) + 18 };
    };
    y += 4;
    // Keep the heading with the first row of photos.
    ensure(48 + 10 + measure(doc.pairs[0]).rowH);
    heading("Before and after photos");
    colHeads();
    for (const pair of doc.pairs) {
      const { sizes, caps, rowH } = measure(pair);
      if (ensure(rowH)) colHeads();
      pair.forEach((p, i) => {
        const x = colX[i];
        if (!p) {
          font(9, "normal", MUTED);
          pdf.text(pdfSafe(`No ${i === 0 ? "before" : "after"} photo`), x, y + 14);
          return;
        }
        drawPhoto(p, x, sizes[i], caps[i]);
      });
      y += rowH;
    }
  }

  // ---------- daily updates ----------
  if (doc.days.length) {
    y += 4;
    // Three across: smaller than the before and after pair, so a week of updates stays a few pages.
    const per = 3;
    const gap3 = 14;
    const cellW = (width - gap3 * (per - 1)) / per;
    const cellX = Array.from({ length: per }, (_, i) => M + i * (cellW + gap3));
    const maxH = 150;
    const rowsOf = (photos: JobReportPhoto[]) => Array.from({ length: Math.ceil(photos.length / per) }, (_, r) => photos.slice(r * per, r * per + per));
    const measureRow = (row: JobReportPhoto[]) => {
      const sizes = row.map((p) => fitIn(images.get(p.id), maxH, cellW));
      const caps = row.map((p) => (p.caption ? wrap(p.caption, cellW) : []));
      return { sizes, caps, rowH: Math.max(...sizes.map((sz) => sz.h)) + Math.max(0, ...caps.map((c) => c.length)) * lineH(9) + 18 };
    };
    const dayHead = (title: string) => {
      font(10, "bold", INK);
      pdf.text(pdfSafe(title), M, y);
      y += 12;
    };
    ensure(48 + 12 + measureRow(rowsOf(doc.days[0].photos)[0]).rowH);
    heading("Daily progress");
    doc.days.forEach((d, n) => {
      const rows = rowsOf(d.photos);
      if (n > 0) {
        y += 4;
        ensure(12 + measureRow(rows[0]).rowH);
      }
      dayHead(d.title);
      for (const row of rows) {
        const { sizes, caps, rowH } = measureRow(row);
        if (ensure(rowH)) dayHead(`${d.title} (continued)`);
        row.forEach((p, i) => drawPhoto(p, cellX[i], sizes[i], caps[i]));
        y += rowH;
      }
    });
  }

  // ---------- closing ----------
  y += 6;
  ensure(40);
  rule(y - 6);
  y += 10;
  font(10, "normal", INK);
  for (const l of wrap(doc.closing, width)) {
    ensure(lineH(10));
    pdf.text(l, M, y);
    y += lineH(10);
  }

  const label = `Job report ${doc.ticketNumber}${doc.reportNumber > 1 ? `-${doc.reportNumber}` : ""}`;
  drawFooters(pdf, { companyName: doc.company.name, label, title: `${doc.title} - ${label}` });
}

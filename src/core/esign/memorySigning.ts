import type { NewSigningRequest, PublicSigning, SigningBackend, SigningRequest, SignInput, SignResult, VerifyResult } from "./types";
import { base64ToBytes, cleanName, nameOk, sha256Hex } from "./types";

const enc = new TextEncoder();
const hashText = (t: string) => sha256Hex(enc.encode(t));
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

interface Row extends SigningRequest {
  document: NewSigningRequest["document"];
  documentHash: string;
  pdf: string | null;
  emailed: boolean;
}

interface Options {
  /** Called when a signature moves a ticket on (preview wires this to the tickets store). */
  onSigned?: (ticketId: string) => Promise<boolean> | boolean;
  /** Pretend the email service is set up. */
  emailReady?: boolean;
}

/** In-memory signing for preview mode and tests. Follows the same rules as the database functions. */
export function memorySigning(opts: Options = {}): SigningBackend & { rows: Row[] } {
  const rows: Row[] = [];
  const byToken = (token: string) => rows.find((r) => r.token === token);
  const status = (r: Row) => (r.status === "open" && new Date(r.expiresAt) < new Date() ? "expired" : r.status);
  const office = (r: Row): SigningRequest => ({
    id: r.id, token: r.token, ticketId: r.ticketId, estimateId: r.estimateId, version: r.version, total: r.total,
    customerEmail: r.customerEmail, status: status(r), expiresAt: r.expiresAt, createdAt: r.createdAt, signed: r.signed, pdfSha256: r.pdfSha256,
  });
  const newest = (list: Row[]) => [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(office);

  return {
    rows,
    async forEstimate(estimateId) {
      return newest(rows.filter((r) => r.estimateId === estimateId));
    },
    async forTicket(ticketId) {
      return newest(rows.filter((r) => r.ticketId === ticketId));
    },
    async create(input: NewSigningRequest) {
      for (const r of rows) if (r.estimateId === input.estimateId && r.status === "open") r.status = "void";
      const now = new Date();
      const row: Row = {
        id: crypto.randomUUID(),
        token: randomToken(),
        ticketId: input.ticketId,
        estimateId: input.estimateId,
        version: input.version,
        total: input.total,
        customerEmail: input.customerEmail,
        status: "open",
        expiresAt: new Date(now.getTime() + 60 * 86_400_000).toISOString(),
        createdAt: new Date(now.getTime() + rows.length).toISOString(),
        signed: null,
        pdfSha256: null,
        document: input.document,
        documentHash: await hashText(JSON.stringify(input.document)),
        pdf: null,
        emailed: false,
      };
      rows.push(row);
      return office(row);
    },
    async load(token): Promise<PublicSigning | null> {
      const r = byToken(token);
      if (!r) return null;
      return { status: status(r), document: r.document, total: r.total, expiresAt: r.expiresAt, signed: r.signed, pdfSha256: r.pdfSha256 };
    },
    async sign(token, input: SignInput): Promise<SignResult> {
      const r = byToken(token);
      if (!r) throw new Error("This signing link is not valid.");
      const st = status(r);
      if (st === "signed") throw new Error("This estimate has already been signed.");
      if (st === "void") throw new Error("This signing link was replaced by a newer one.");
      if (st === "expired") throw new Error("This signing link has expired.");
      if (!nameOk(input.name)) throw new Error("Type your full name to sign.");
      if (!/^data:image\/png;base64,/.test(input.signature)) throw new Error("Draw your signature in the box to sign.");
      const signedAt = new Date().toISOString();
      const name = cleanName(input.name);
      const device = input.device.slice(0, 400);
      const fingerprint = await hashText([r.id, r.documentHash, name, await hashText(input.signature), signedAt, "", device].join("|"));
      r.status = "signed";
      r.signed = { recordId: r.id, signerName: name, signature: input.signature, signedAt, signerIp: null, signerDevice: device, fingerprint, documentHash: r.documentHash };
      for (const o of rows) if (o.ticketId === r.ticketId && o.status === "open") o.status = "void";
      const moved = opts.onSigned ? await opts.onSigned(r.ticketId) : true;
      return { record: r.signed, moved };
    },
    async attachPdf(token, base64) {
      const r = byToken(token);
      if (!r || r.status !== "signed") throw new Error("Only a signed estimate gets a signed PDF.");
      if (r.pdf) throw new Error("The signed PDF is already locked and cannot be replaced.");
      const bytes = base64ToBytes(base64);
      if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") throw new Error("That is not a PDF.");
      r.pdf = base64;
      r.pdfSha256 = await sha256Hex(bytes);
      return r.pdfSha256;
    },
    async pdf(token) {
      return byToken(token)?.pdf ?? null;
    },
    async verify(sha): Promise<VerifyResult | null> {
      const r = rows.find((x) => x.pdfSha256 === sha.trim().toLowerCase() && x.signed);
      if (!r || !r.signed) return null;
      return { number: r.document.number, title: r.document.title, signerName: r.signed.signerName, signedAt: r.signed.signedAt, fingerprint: r.signed.fingerprint };
    },
    async sendCopy(token) {
      const r = byToken(token);
      if (!opts.emailReady || !r || !r.pdf || r.emailed) return false;
      r.emailed = true;
      return true;
    },
  };
}

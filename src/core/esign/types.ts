/** Built-in e-signature (S7): private signing links and signed records (table signing_requests). */
import type { EstimateDocument } from "../estimate/document";

export type SigningStatus = "open" | "signed" | "void" | "expired";

/** The signed part of a record: who, when, from where, and the fingerprint over all of it. */
export interface SignedRecord {
  recordId: string;
  signerName: string;
  /** PNG data URL of the drawn signature. */
  signature: string;
  signedAt: string;
  signerIp: string | null;
  signerDevice: string;
  /** SHA-256 over the record (document hash, name, signature, time, IP, device), worked out by the database. */
  fingerprint: string;
  /** SHA-256 of the document text the customer saw. */
  documentHash: string;
}

/** A signing link as the office sees it. */
export interface SigningRequest {
  id: string;
  token: string;
  ticketId: string;
  estimateId: string;
  version: number;
  total: number;
  customerEmail: string;
  status: SigningStatus;
  expiresAt: string;
  createdAt: string;
  signed: SignedRecord | null;
  /** SHA-256 of the locked signed PDF, once it's stored. */
  pdfSha256: string | null;
}

/** What the customer's signing page gets for a link. */
export interface PublicSigning {
  status: SigningStatus;
  document: EstimateDocument;
  total: number;
  expiresAt: string;
  signed: SignedRecord | null;
  pdfSha256: string | null;
}

export interface NewSigningRequest {
  ticketId: string;
  estimateId: string;
  version: number;
  document: EstimateDocument;
  total: number;
  customerEmail: string;
}

export interface SignInput {
  name: string;
  signature: string;
  device: string;
}

export interface SignResult {
  record: SignedRecord;
  /** True when the ticket moved on to Operations (Scheduling). */
  moved: boolean;
}

export interface VerifyResult {
  number: string;
  title: string;
  signerName: string;
  signedAt: string;
  fingerprint: string;
}

export interface SigningBackend {
  /** Office: links made for an estimate, newest first. */
  forEstimate(estimateId: string): Promise<SigningRequest[]>;
  /** Office: links made for a ticket, newest first. */
  forTicket(ticketId: string): Promise<SigningRequest[]>;
  /** Office: make a link for a saved version (replaces any open link for the estimate). */
  create(input: NewSigningRequest): Promise<SigningRequest>;
  /** Customer: what to show for a link; null when the link is wrong. */
  load(token: string): Promise<PublicSigning | null>;
  sign(token: string, input: SignInput): Promise<SignResult>;
  /** Stores the signed PDF once; resolves to its SHA-256. */
  attachPdf(token: string, base64: string): Promise<string>;
  /** The locked signed PDF as base64, or null before it's stored. */
  pdf(token: string): Promise<string | null>;
  /** Looks a PDF up by its SHA-256: null means it isn't a signed PDF as locked (or it was changed). */
  verify(sha256: string): Promise<VerifyResult | null>;
  /** Emails the signed copy to the customer and the office, once. False when the email service isn't set up. */
  sendCopy(token: string): Promise<boolean>;
}

/** The customer's link. */
export function signingUrl(token: string, origin: string = typeof window !== "undefined" ? window.location.origin : ""): string {
  return `${origin}/sign/${token}`;
}

/** Lowercase hex SHA-256 of some bytes (browser WebCrypto). */
export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** "Chrome on Windows"-style short description of the signer's device, plus the full browser string. */
export function deviceDescription(nav: { userAgent: string; platform?: string } = navigator): string {
  return nav.userAgent.slice(0, 400);
}

/** Tidy a typed name the way the database does. */
export const cleanName = (name: string) => name.replace(/\s+/g, " ").trim();
export const nameOk = (name: string) => cleanName(name).length >= 2 && cleanName(name).length <= 120;

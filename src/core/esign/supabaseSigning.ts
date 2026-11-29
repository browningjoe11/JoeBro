import type { SupabaseClient } from "@supabase/supabase-js";
import type { EstimateDocument } from "../estimate/document";
import type { PublicSigning, SignedRecord, SigningBackend, SigningRequest, SigningStatus, VerifyResult } from "./types";

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const COLUMNS =
  "id, token, ticket_id, estimate_id, version, total, customer_email, status, expires_at, created_at, signer_name, signature, signed_at, signer_ip, signer_device, fingerprint, document_hash, pdf_sha256";

function fail(error: { message: string } | null): void {
  if (!error) return;
  if (/row-level security|permission denied/i.test(error.message)) throw new Error("Your role can't do that.");
  throw new Error(error.message);
}

const statusOf = (r: Row): SigningStatus => {
  const st = s(r.status) as SigningStatus;
  return st === "open" && new Date(s(r.expires_at ?? r.expiresAt)) < new Date() ? "expired" : st;
};

const signedOf = (r: Row, id: string): SignedRecord | null =>
  r.signed_at
    ? {
        recordId: id,
        signerName: s(r.signer_name),
        signature: s(r.signature),
        signedAt: s(r.signed_at),
        signerIp: (r.signer_ip as string | null) ?? null,
        signerDevice: s(r.signer_device),
        fingerprint: s(r.fingerprint),
        documentHash: s(r.document_hash),
      }
    : null;

const toRequest = (r: Row): SigningRequest => ({
  id: s(r.id),
  token: s(r.token),
  ticketId: s(r.ticket_id),
  estimateId: s(r.estimate_id),
  version: Number(r.version),
  total: Number(r.total),
  customerEmail: s(r.customer_email),
  status: statusOf(r),
  expiresAt: s(r.expires_at),
  createdAt: s(r.created_at),
  signed: signedOf(r, s(r.id)),
  pdfSha256: (r.pdf_sha256 as string | null) ?? null,
});

/** Signing links in Supabase: the office reads the table; the customer's page only calls the token functions. */
export function supabaseSigning(client: SupabaseClient): SigningBackend {
  const list = async (column: "estimate_id" | "ticket_id", id: string) => {
    const { data, error } = await client.from("signing_requests").select(COLUMNS).eq(column, id).order("created_at", { ascending: false });
    fail(error);
    return (data ?? []).map((r) => toRequest(r as Row));
  };
  return {
    forEstimate: (id) => list("estimate_id", id),
    forTicket: (id) => list("ticket_id", id),
    async create(input) {
      const { data: me } = await client.auth.getUser();
      const { data, error } = await client
        .from("signing_requests")
        .insert({
          ticket_id: input.ticketId,
          estimate_id: input.estimateId,
          version: input.version,
          document: input.document,
          total: input.total,
          customer_email: input.customerEmail.trim(),
          created_by: me.user?.id,
        })
        .select(COLUMNS)
        .single();
      fail(error);
      return toRequest(data as Row);
    },
    async load(token): Promise<PublicSigning | null> {
      const { data, error } = await client.rpc("signing_request_for", { p_token: token });
      fail(error);
      if (!data) return null;
      const r = data as Row;
      const raw = { signer_name: r.signerName, signature: r.signature, signed_at: r.signedAt, signer_ip: r.signerIp, signer_device: r.signerDevice, fingerprint: r.fingerprint, document_hash: r.documentHash };
      return {
        status: s(r.status) as SigningStatus,
        document: r.document as EstimateDocument,
        total: Number(r.total),
        expiresAt: s(r.expiresAt),
        signed: signedOf(raw, s(r.recordId)),
        pdfSha256: (r.pdfSha256 as string | null) ?? null,
      };
    },
    async sign(token, input) {
      const { data, error } = await client.rpc("sign_estimate", { p_token: token, p_name: input.name, p_signature: input.signature, p_device: input.device });
      fail(error);
      const r = data as Row;
      return {
        moved: !!r.moved,
        record: {
          recordId: s(r.recordId),
          signerName: input.name.replace(/\s+/g, " ").trim(),
          signature: input.signature,
          signedAt: s(r.signedAt),
          signerIp: (r.signerIp as string | null) ?? null,
          signerDevice: input.device.slice(0, 400),
          fingerprint: s(r.fingerprint),
          documentHash: s(r.documentHash),
        },
      };
    },
    async attachPdf(token, base64) {
      const { data, error } = await client.rpc("attach_signed_pdf", { p_token: token, p_pdf_base64: base64 });
      fail(error);
      return s(data);
    },
    async pdf(token) {
      const { data, error } = await client.rpc("signed_pdf", { p_token: token });
      fail(error);
      return typeof data === "string" && data ? data : null;
    },
    async verify(sha): Promise<VerifyResult | null> {
      const { data, error } = await client.rpc("verify_signed_pdf", { p_sha256: sha });
      fail(error);
      if (!data) return null;
      const r = data as Row;
      return { number: s(r.number), title: s(r.title), signerName: s(r.signerName), signedAt: s(r.signedAt), fingerprint: s(r.fingerprint) };
    },
    async sendCopy(token) {
      try {
        const { data, error } = await client.functions.invoke("send-signed-copy", { body: { token } });
        return !error && !!(data as { sent?: boolean } | null)?.sent;
      } catch {
        return false;
      }
    },
  };
}

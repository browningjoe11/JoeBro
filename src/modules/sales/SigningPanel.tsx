import { useEffect, useState } from "react";
import {
  base64ToBytes,
  bytesToBase64,
  sha256Hex,
  signedEstimatePdf,
  signedFileName,
  signingUrl,
  useSigning,
  type SigningRequest,
  type VerifyResult,
} from "../../core/esign";
import { formatSignedAt } from "../../core/esign/signedPdf";
import type { EstimateDocument } from "../../core/estimate";
import { Badge, Button, Section } from "../../ui";
import { formatDateTime } from "./format";

function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

interface Props {
  doc: EstimateDocument;
  estimateId: string;
  ticketId: string;
  customerEmail: string;
  /** Changes when a link is made elsewhere (the email sheet), to reload. */
  refreshKey?: unknown;
}

/** Makes this version's link when needed: reuses the open link for the same version, else makes a new one. */
export async function ensureSigningLink(
  signing: ReturnType<typeof useSigning>,
  p: { doc: EstimateDocument; estimateId: string; ticketId: string; customerEmail: string },
): Promise<SigningRequest> {
  const list = await signing.forEstimate(p.estimateId);
  const open = list.find((r) => r.status === "open" && r.version === p.doc.version);
  if (open) return open;
  return signing.create({ ticketId: p.ticketId, estimateId: p.estimateId, version: p.doc.version!, document: p.doc, total: p.doc.total, customerEmail: p.customerEmail });
}

/**
 * The office side of e-signature (S7) on the customer estimate page: make and copy the
 * private signing link, see who signed and when (IP, device, fingerprint), download the
 * locked signed PDF, and check that a PDF someone sends back hasn't been changed.
 */
export function SigningPanel({ doc, estimateId, ticketId, customerEmail, refreshKey }: Props) {
  const signing = useSigning();
  const [list, setList] = useState<SigningRequest[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [verify, setVerify] = useState<{ file: string; result: VerifyResult | null } | null>(null);

  async function reload() {
    try {
      setList(await signing.forEstimate(estimateId));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setList([]);
    }
  }
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signing, estimateId, refreshKey]);

  const signed = list?.find((r) => r.status === "signed") ?? null;
  const current = list?.find((r) => r.status === "open" && r.version === doc.version) ?? null;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const makeLink = () =>
    run(async () => {
      await ensureSigningLink(signing, { doc, estimateId, ticketId, customerEmail });
      await reload();
    });

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError("Couldn't copy. Select the link and copy it by hand.");
    }
  }

  const downloadSigned = (r: SigningRequest) =>
    run(async () => {
      const stored = await signing.pdf(r.token);
      const loaded = await signing.load(r.token);
      if (!loaded) throw new Error("That signing record wasn't found.");
      if (stored) {
        saveBlob(new Blob([base64ToBytes(stored) as BlobPart], { type: "application/pdf" }), signedFileName(loaded.document));
        return;
      }
      // The customer's page couldn't store the copy: make it now from what they signed, and lock it.
      if (!loaded.signed) throw new Error("This estimate isn't signed yet.");
      const blob = await signedEstimatePdf(loaded.document, loaded.signed);
      await signing.attachPdf(r.token, bytesToBase64(new Uint8Array(await blob.arrayBuffer())));
      saveBlob(blob, signedFileName(loaded.document));
      await reload();
    });

  async function check(file: File | undefined) {
    if (!file) return;
    await run(async () => {
      const sha = await sha256Hex(await file.arrayBuffer());
      setVerify({ file: file.name, result: await signing.verify(sha) });
    });
  }

  const summary = signed ? "Signed" : current ? "Link ready" : "Not sent for signing";
  return (
    <Section
      title="Customer signature"
      storageKey="sales.estimate.signing"
      summary={summary}
      info="The customer opens a private link, reviews this estimate, types their name and draws a signature. No login needed. Signing moves the ticket to Scheduling for Operations."
    >
      <div className="esign-panel">
        {list === null && <p aria-busy="true">Loading…</p>}

        {signed?.signed && (
          <>
            <p>
              <Badge tone="good">Signed</Badge> Version {signed.version} was signed by <strong>{signed.signed.signerName}</strong>.
            </p>
            <img className="esign-sig" src={signed.signed.signature} alt={`Signature of ${signed.signed.signerName}`} />
            <dl className="esign-record">
              <dt>Signed</dt>
              <dd>{formatSignedAt(signed.signed.signedAt)}</dd>
              <dt>IP address</dt>
              <dd>{signed.signed.signerIp ?? "Not recorded"}</dd>
              <dt>Device</dt>
              <dd>{signed.signed.signerDevice || "Not recorded"}</dd>
              <dt>Record fingerprint</dt>
              <dd>
                <code>{signed.signed.fingerprint}</code>
              </dd>
              <dt>Signed PDF</dt>
              <dd>{signed.pdfSha256 ? <>Locked · SHA-256 <code>{signed.pdfSha256}</code></> : "Not stored yet (download makes and locks it)"}</dd>
            </dl>
            <div className="esign-link">
              <Button variant="primary" disabled={busy} onClick={() => void downloadSigned(signed)}>
                Download signed PDF
              </Button>
            </div>
          </>
        )}

        {!signed && list !== null && doc.version !== null && (
          <>
            {current ? (
              <>
                <p className="settings-help">
                  Send this private link to the customer (the estimate email includes it). It works until {formatDateTime(current.expiresAt)}; a new link replaces it.
                </p>
                <div className="esign-link">
                  <code>{signingUrl(current.token)}</code>
                  <Button size="sm" onClick={() => void copy(signingUrl(current.token))}>
                    {copied ? "Copied" : "Copy link"}
                  </Button>
                  <a className="btn btn--ghost btn--sm" href={signingUrl(current.token)} target="_blank" rel="noreferrer">
                    Open
                  </a>
                </div>
              </>
            ) : (
              <>
                <p className="settings-help">Make a private link so the customer can sign version {doc.version} online.</p>
                <div className="esign-link">
                  <Button disabled={busy} onClick={() => void makeLink()}>
                    Make signing link
                  </Button>
                </div>
              </>
            )}
          </>
        )}

        <label className="esign-verify">
          <span className="settings-help">Check a signed PDF hasn't been changed: </span>
          <input type="file" accept="application/pdf,.pdf" onChange={(e) => void check(e.target.files?.[0])} />
        </label>
        {verify &&
          (verify.result ? (
            <p className="email-sent-note" role="status">
              {verify.file} is unchanged: estimate {verify.result.number} signed by {verify.result.signerName} on {formatSignedAt(verify.result.signedAt)}.
            </p>
          ) : (
            <p className="settings-error" role="alert">
              {verify.file} doesn't match any locked signed PDF. It was changed, or it isn't a signed copy from this app.
            </p>
          ))}
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Section>
  );
}

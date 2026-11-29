import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  bytesToBase64,
  deviceDescription,
  nameOk,
  signedEstimatePdf,
  signedFileName,
  useSigning,
  type PublicSigning,
  type SignedRecord,
} from "../../core/esign";
import { formatSignedAt } from "../../core/esign/signedPdf";
import { base64ToBytes } from "../../core/esign";
import { Button, SignaturePad, TextField } from "../../ui";
import { EstimateSheet } from "./EstimateSheet";
import { formatMoney } from "./format";
import "./estimates.css";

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

/**
 * /sign/:token — the customer's private signing page (S7). No login: the long random token
 * in the link is the key. They review the estimate, type their name, draw a signature and
 * agree. The database records the time, IP address and device, fingerprints the record and
 * moves the ticket to Operations; this page then locks a signed PDF copy and offers it.
 */
export function SignEstimatePage() {
  const { token = "" } = useParams();
  const signing = useSigning();
  const [state, setState] = useState<PublicSigning | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [signature, setSignature] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ record: SignedRecord; emailed: boolean; pdf: Blob | null } | null>(null);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    let live = true;
    signing
      .load(token)
      .then((s) => live && setState(s))
      .catch((e) => live && setLoadError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [signing, token]);

  useEffect(() => {
    const company = state?.document.company.name;
    document.title = company ? `Review and sign · ${company}` : "Review and sign";
  }, [state]);

  async function sign() {
    setTried(true);
    if (!state || !nameOk(name) || !signature || !agree) return;
    setBusy(true);
    setError(null);
    try {
      const { record } = await signing.sign(token, { name, signature, device: deviceDescription() });
      // Lock the signed PDF copy. If this step fails the signature still stands and the office can make the copy.
      let pdf: Blob | null = null;
      let emailed = false;
      try {
        pdf = await signedEstimatePdf(state.document, record);
        await signing.attachPdf(token, bytesToBase64(new Uint8Array(await pdf.arrayBuffer())));
        emailed = await signing.sendCopy(token);
      } catch {
        /* the office can make the signed copy later */
      }
      setDone({ record, emailed, pdf });
      window.scrollTo?.({ top: 0, behavior: "smooth" });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function downloadStored() {
    if (!state) return;
    const b64 = await signing.pdf(token);
    if (b64) saveBlob(new Blob([base64ToBytes(b64) as BlobPart], { type: "application/pdf" }), signedFileName(state.document));
  }

  if (loadError) return <Shell><p className="settings-error" role="alert">Couldn't open this page: {loadError}. Check your connection and try again.</p></Shell>;
  if (state === undefined) return <Shell><p aria-busy="true">Loading your estimate…</p></Shell>;
  if (state === null) {
    return (
      <Shell>
        <h1>This link doesn't work</h1>
        <p>It may have been typed or copied incompletely. Please use the link from your email, or contact us for a new one.</p>
      </Shell>
    );
  }

  const doc = state.document;
  const record = done?.record ?? state.signed;
  const company = doc.company;
  const contact = [company.lines.find((l) => /\d{3}.*\d{4}/.test(l)), company.lines.find((l) => l.includes("@"))].filter(Boolean).join(" or ");

  return (
    <Shell>
      <header className="sign-head">
        <p className="sign-company">{company.name}</p>
        <h1>{record ? "Signed estimate" : "Review and sign your estimate"}</h1>
        <p className="sign-sub">
          {doc.title} · Estimate {doc.number} · {formatMoney(doc.total)}
        </p>
      </header>

      {record && (
        <section className="sign-done" role="status" aria-live="polite">
          <h2>{done ? `Thank you, ${record.signerName.split(" ")[0]}. Your estimate is signed.` : `Signed by ${record.signerName}.`}</h2>
          <p>
            Signed {formatSignedAt(record.signedAt)}
            {record.signerIp ? ` from ${record.signerIp}` : ""}. {done ? `${company.name} has been told and will be in touch to schedule the work.` : ""}
          </p>
          {done?.emailed && <p>A signed copy is on its way to your email.</p>}
          <div className="sign-actions">
            {done?.pdf ? (
              <Button variant="primary" onClick={() => saveBlob(done.pdf!, signedFileName(doc))}>
                Download signed copy (PDF)
              </Button>
            ) : (
              (state.pdfSha256 || done) && (
                <Button variant="primary" onClick={() => void downloadStored()}>
                  Download signed copy (PDF)
                </Button>
              )
            )}
          </div>
          <p className="sign-fine">Record fingerprint: <code>{record.fingerprint}</code></p>
        </section>
      )}

      {!record && state.status === "void" && (
        <p className="settings-error" role="alert">
          This link was replaced by a newer estimate. Please use the most recent email from {company.name}{contact ? `, or contact us at ${contact}` : ""}.
        </p>
      )}
      {!record && state.status === "expired" && (
        <p className="settings-error" role="alert">
          This estimate's signing link has expired. Please contact {company.name}{contact ? ` at ${contact}` : ""} for an updated estimate.
        </p>
      )}

      <div className="estdoc-stage">
        <EstimateSheet doc={doc} logoUrl={null} />
      </div>

      {!record && state.status === "open" && (
        <section className="sign-form" aria-labelledby="sign-title">
          <h2 id="sign-title">Sign to accept</h2>
          <p className="settings-help">
            Signing accepts this estimate for {formatMoney(doc.total)} and the terms above. We'll record your name, the time, your IP address and your device with your signature.
          </p>
          <TextField
            label="Your full name"
            value={name}
            autoComplete="name"
            onChange={(e) => setName(e.target.value)}
            error={tried && !nameOk(name) ? "Type your full name." : undefined}
          />
          <SignaturePad onChange={setSignature} disabled={busy} />
          {tried && !signature && <p className="settings-error">Draw your signature in the box.</p>}
          <label className="sign-agree">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>
              I agree to this estimate and its terms, and that my electronic signature is as binding as signing on paper.
            </span>
          </label>
          {tried && !agree && <p className="settings-error">Tick the box to agree.</p>}
          {error && (
            <p className="settings-error" role="alert">
              {error}
            </p>
          )}
          <div className="sign-actions">
            <Button variant="primary" size="lg" disabled={busy} onClick={() => void sign()}>
              {busy ? "Signing…" : "Sign estimate"}
            </Button>
          </div>
        </section>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="sign-page" id="main">
      <div className="sign-wrap">{children}</div>
    </main>
  );
}

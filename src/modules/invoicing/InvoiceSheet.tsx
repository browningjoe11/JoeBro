import { formatDocDate, type DocRow } from "../../core/estimate";
import type { InvoiceDocument } from "../../core/invoice";
import { formatMoney, formatSigned } from "../sales/format";

const itemAmount = (r: DocRow) => (r.kind === "adjust" ? formatSigned(r.amount) : r.amount === 0 ? "Included" : formatMoney(r.amount));

/** The customer invoice as a page of paper. Draws only from the InvoiceDocument, the same model the PDF uses. */
export function InvoiceSheet({ doc, logoUrl }: { doc: InvoiceDocument; logoUrl: string | null }) {
  return (
    <article className="estdoc" aria-label={`Invoice ${doc.invoiceNumber}: ${doc.title}`}>
      {doc.isVoid && (
        <p className="estdoc-draft" role="note">
          Void, not payable{doc.voidReason ? `: ${doc.voidReason}` : "."}
        </p>
      )}
      <header className="estdoc-head">
        <div className="estdoc-from">
          {logoUrl ? <img className="estdoc-logo" src={logoUrl} alt="" /> : <span className="brand-mark estdoc-mark" aria-hidden="true" />}
          <div>
            <p className="estdoc-company">{doc.company.name}</p>
            {doc.company.lines.map((l) => (
              <p key={l} className="estdoc-small">
                {l}
              </p>
            ))}
            {doc.company.licenseNumber && <p className="estdoc-small">DE license {doc.company.licenseNumber}</p>}
          </div>
        </div>
        <div className="estdoc-meta">
          <p className="estdoc-kind">Invoice</p>
          <dl>
            <div>
              <dt>No.</dt>
              <dd data-testid="invoice-number">{doc.invoiceNumber}</dd>
            </div>
            <div>
              <dt>Date</dt>
              <dd>{formatDocDate(doc.issuedOn)}</dd>
            </div>
            <div>
              <dt>Due</dt>
              <dd data-testid="invoice-due">{formatDocDate(doc.dueOn)}</dd>
            </div>
            {doc.basis && (
              <div>
                <dt>For</dt>
                <dd>{doc.basis}</dd>
              </div>
            )}
          </dl>
        </div>
      </header>

      <section className="estdoc-for" aria-label="Bill to">
        <p className="estdoc-label">Bill to</p>
        <p className="estdoc-customer">{doc.customer.name}</p>
        {doc.customer.lines.map((l) => (
          <p key={l}>{l}</p>
        ))}
      </section>

      <h2 className="estdoc-title">{doc.title}</h2>

      {doc.scope.length > 0 && (
        <section className="estdoc-scope" aria-label="Work done">
          <p className="estdoc-label">Work done</p>
          {doc.scope.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </section>
      )}

      <section className="estdoc-price" aria-label="Charges">
        <p className="estdoc-label">Charges</p>
        <table>
          {doc.sections.map((s) => (
            <tbody key={s.title}>
              <tr className="estdoc-sec">
                <th scope="colgroup" colSpan={3}>
                  {s.title}
                </th>
              </tr>
              {s.rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.label}</td>
                  <td className="estdoc-detail">{r.detail}</td>
                  <td className="num">{itemAmount(r)}</td>
                </tr>
              ))}
              <tr className="estdoc-sectotal">
                <td colSpan={2}>{s.title} total</td>
                <td className="num">{formatMoney(s.total)}</td>
              </tr>
            </tbody>
          ))}
          <tbody>
            {doc.totals.map((t, i) => (
              <tr key={i} className={`estdoc-t estdoc-t--${t.kind}`}>
                <td colSpan={2}>{t.label}</td>
                <td className="num">{t.kind === "adjust" ? formatSigned(t.amount) : formatMoney(t.amount)}</td>
              </tr>
            ))}
            <tr className="estdoc-total">
              <th scope="row" colSpan={2}>
                Total
              </th>
              <td className="num" data-testid="invoice-total">
                {formatMoney(doc.total)}
              </td>
            </tr>
          </tbody>
          {!doc.isVoid && (
            <tbody className="invdoc-balance">
              {doc.payments.map((p, i) => (
                <tr key={i} className="estdoc-sectotal">
                  <td>{p.label}</td>
                  <td className="estdoc-detail">{formatDocDate(p.date)}</td>
                  <td className="num">−{formatMoney(p.amount)}</td>
                </tr>
              ))}
              <tr className="invdoc-due">
                <th scope="row" colSpan={2}>
                  Balance due
                </th>
                <td className="num" data-testid="invoice-balance">
                  {formatMoney(doc.balance)}
                </td>
              </tr>
            </tbody>
          )}
        </table>
      </section>

      {doc.terms.length > 0 && (
        <section className="estdoc-terms" aria-label="Terms">
          <p className="estdoc-label">Terms</p>
          {doc.terms.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </section>
      )}
    </article>
  );
}

import { useEffect, useRef, useState, type FormEvent } from "react";
import { checkReviewUrl, useSettings, type CompanySettings } from "../../core/settings";
import { Button, Section, TextAreaField, TextField } from "../../ui";
import { logoFromFile } from "./logo";

type TextKey = Exclude<keyof CompanySettings, "logoDataUrl" | "emailLogoUrl" | "disabledModules" | "estimateTerms" | "estimateValidDays" | "invoiceTerms" | "invoiceDueDays" | "googleReviewUrl" | "reviewRequestAuto">;

export function CompanySection() {
  const { backend, company, loading, refresh } = useSettings();
  const [draft, setDraft] = useState<CompanySettings>(company);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Pick up changes saved elsewhere (or the first load) when nothing is being edited.
  useEffect(() => setDraft(company), [company]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(company);
  const field = (key: TextKey, label: string, extra: Record<string, unknown> = {}) => (
    <TextField label={label} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} {...extra} />
  );

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!draft.name.trim()) return setMessage({ tone: "bad", text: "Company name is required." });
    if (!Number.isInteger(draft.estimateValidDays) || draft.estimateValidDays < 1 || draft.estimateValidDays > 365) {
      return setMessage({ tone: "bad", text: "Keep estimates valid for 1 to 365 days." });
    }
    if (!Number.isInteger(draft.invoiceDueDays) || draft.invoiceDueDays < 0 || draft.invoiceDueDays > 120) {
      return setMessage({ tone: "bad", text: "Make invoices due in 0 to 120 days." });
    }
    const badLink = checkReviewUrl(draft.googleReviewUrl);
    if (badLink) return setMessage({ tone: "bad", text: badLink });
    setBusy(true);
    setMessage(null);
    try {
      // Re-read module switches so saving the profile never undoes a change made in the Modules section.
      const latest = await backend.loadCompany();
      // Emails need the logo at a public web address; copy it there when it's new or was never copied.
      let emailLogoUrl = draft.logoDataUrl ? draft.emailLogoUrl : null;
      if (draft.logoDataUrl && (draft.logoDataUrl !== latest.logoDataUrl || !emailLogoUrl)) {
        emailLogoUrl = await backend.publishLogo(draft.logoDataUrl);
      }
      await backend.saveCompany({ ...draft, emailLogoUrl, disabledModules: latest.disabledModules });
      await refresh();
      setMessage({ tone: "ok", text: "Company profile saved." });
    } catch (err) {
      setMessage({ tone: "bad", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function pickLogo(file: File | undefined) {
    if (!file) return;
    try {
      setDraft({ ...draft, logoDataUrl: await logoFromFile(file) });
      setMessage(null);
    } catch (err) {
      setMessage({ tone: "bad", text: err instanceof Error ? err.message : String(err) });
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Section
      title="Company profile"
      storageKey="settings.company"
      info="Shown in the app header now, and on estimates, invoices and emails as those are built."
    >
      <form className="settings-form" onSubmit={save} noValidate>
        <div className="logo-row">
          <div className="logo-preview" aria-hidden={!draft.logoDataUrl}>
            {draft.logoDataUrl ? <img src={draft.logoDataUrl} alt="Company logo" /> : <span className="brand-mark" aria-hidden="true" />}
          </div>
          <div className="logo-actions">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/svg+xml,image/webp"
              className="visually-hidden"
              id="logo-file"
              aria-label="Upload logo"
              onChange={(e) => void pickLogo(e.target.files?.[0])}
            />
            <Button size="sm" onClick={() => fileRef.current?.click()}>
              {draft.logoDataUrl ? "Change logo" : "Upload logo"}
            </Button>
            {draft.logoDataUrl && (
              <Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, logoDataUrl: null })}>
                Remove logo
              </Button>
            )}
            <p className="settings-help">A square image looks best. It's shrunk to 256 pixels.</p>
          </div>
        </div>
        <fieldset className="plain-fieldset" disabled={loading}>
          <div className="settings-grid">
            {field("name", "Company name", { required: true })}
            {field("licenseNumber", "Delaware business license number", { info: "Printed on estimates and invoices." })}
            {field("phone", "Phone", { type: "tel", inputMode: "tel" })}
            {field("email", "Email", { type: "email", inputMode: "email" })}
            {field("website", "Website", { inputMode: "url" })}
            {field("street", "Street address")}
            {field("city", "City")}
            <div className="settings-grid-pair">
              {field("state", "State")}
              {field("zip", "ZIP", { inputMode: "numeric" })}
            </div>
          </div>
          <h3 className="settings-subhead">Customer estimates</h3>
          <div className="settings-grid">
            <TextAreaField
              label="Terms printed on every estimate"
              rows={6}
              value={draft.estimateTerms}
              onChange={(e) => setDraft({ ...draft, estimateTerms: e.target.value })}
              hint="One paragraph per line. Printed at the bottom of the web page and the PDF."
            />
            <TextField
              label="Estimates are valid for (days)"
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              value={Number.isFinite(draft.estimateValidDays) ? String(draft.estimateValidDays) : ""}
              onChange={(e) => setDraft({ ...draft, estimateValidDays: e.target.value === "" ? Number.NaN : Number(e.target.value) })}
              info="Printed as “Valid until” a date this many days after the version was saved."
            />
          </div>
          <h3 className="settings-subhead">Invoices</h3>
          <div className="settings-grid">
            <TextAreaField
              label="Terms printed on every invoice"
              rows={4}
              value={draft.invoiceTerms}
              onChange={(e) => setDraft({ ...draft, invoiceTerms: e.target.value })}
              hint="One paragraph per line. Say how customers can pay you."
            />
            <TextField
              label="Invoices are due in (days)"
              type="number"
              inputMode="numeric"
              min={0}
              max={120}
              value={Number.isFinite(draft.invoiceDueDays) ? String(draft.invoiceDueDays) : ""}
              onChange={(e) => setDraft({ ...draft, invoiceDueDays: e.target.value === "" ? Number.NaN : Number(e.target.value) })}
              info="The due date on a new invoice is this many days after its date. 0 means due on receipt. You can change it on each invoice."
            />
          </div>
          <h3 className="settings-subhead">When a job is paid</h3>
          <div className="settings-grid">
            <TextField
              label="Google review link"
              type="url"
              inputMode="url"
              placeholder="https://g.page/r/…/review"
              value={draft.googleReviewUrl}
              onChange={(e) => setDraft({ ...draft, googleReviewUrl: e.target.value })}
              error={checkReviewUrl(draft.googleReviewUrl) ?? undefined}
              info="In your Google Business Profile, choose “Ask for reviews” (or “Get more reviews”) and copy the link. It goes in the review request as {{review_link}}."
            />
            <label className="est-check">
              <input type="checkbox" checked={draft.reviewRequestAuto} onChange={(e) => setDraft({ ...draft, reviewRequestAuto: e.target.checked })} /> Email the customer a review request
              on its own once their job is paid in full
            </label>
          </div>
        </fieldset>
        <div className="settings-actions">
          <Button type="submit" variant="primary" disabled={busy || !dirty}>
            {busy ? "Saving…" : "Save company profile"}
          </Button>
          {dirty && !busy && (
            <Button variant="ghost" onClick={() => (setDraft(company), setMessage(null))}>
              Undo changes
            </Button>
          )}
          {message && (
            <p className={message.tone === "ok" ? "settings-notice" : "settings-error"} role={message.tone === "ok" ? "status" : "alert"}>
              {message.text}
            </p>
          )}
        </div>
      </form>
    </Section>
  );
}

import { useEffect, useState } from "react";
import { fillTemplate, MERGE_FIELDS, paragraphsOf, SAMPLE_VALUES, useEmail, type EmailTemplate, type TemplateInput } from "../../core/email";
import { useSettings } from "../../core/settings";
import { Badge, Button, Section, SelectField, Sheet, TextAreaField, TextField } from "../../ui";

const blankTemplate = (): TemplateInput => ({ kind: "estimate", name: "", trade: null, subject: "", body: "", isDefault: false, active: true });

/** Settings > Email templates: the wording of estimate emails, with fields filled in per customer. */
export function EmailTemplatesSection() {
  const email = useEmail();
  const [list, setList] = useState<EmailTemplate[] | null>(null);
  const [editing, setEditing] = useState<TemplateInput | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      // Day notice wording (O5) is edited on the Operations > Day notices screen.
      setList((await email.templates()).filter((t) => t.kind === "estimate"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email]);

  function newFrom(base?: EmailTemplate) {
    setEditing(base ? { ...base, id: undefined, name: `${base.name} copy`, isDefault: false, trade: null } : blankTemplate());
  }

  return (
    <Section
      title="Email templates"
      storageKey="settings.emailTemplates"
      summary={list ? `${list.filter((t) => t.active).length}` : undefined}
      info="The wording of the email that goes out with an estimate. Fields in {{double braces}} are filled in for each customer. A template for a trade is used for that trade's jobs; the main one for everything else."
      actions={
        <Button size="sm" onClick={() => newFrom(list?.find((t) => t.isDefault))}>
          Add template
        </Button>
      }
    >
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      {list === null ? (
        <p className="settings-help">Loading…</p>
      ) : (
        <ul className="tpl-list">
          {list.map((t) => (
            <li key={t.id} className={t.active ? "" : "tpl-retired"}>
              <div>
                <strong>{t.name}</strong>
                <span className="tpl-meta">
                  {t.isDefault ? <Badge tone="info">Main</Badge> : t.trade ? <Badge>{t.trade}</Badge> : <Badge>Any job</Badge>}
                  {!t.active && <Badge>Switched off</Badge>}
                </span>
                <small>{t.subject}</small>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setEditing({ ...t })} aria-label={`Edit ${t.name}`}>
                Edit
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <TemplateSheet
          value={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </Section>
  );
}

function TemplateSheet({ value, onClose, onSaved }: { value: TemplateInput; onClose: () => void; onSaved: () => Promise<void> }) {
  const email = useEmail();
  const { choices } = useSettings();
  const [t, setT] = useState<TemplateInput>(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<TemplateInput>) => setT((x) => ({ ...x, ...patch }));
  const subject = fillTemplate(t.subject, SAMPLE_VALUES);
  const body = fillTemplate(t.body, SAMPLE_VALUES);
  const unknown = [...new Set([...subject.unknown, ...body.unknown])];
  const trades = choices("trade");

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await email.saveTemplate(t);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={value.id ? `Edit ${value.name}` : "New email template"}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save template"}
          </Button>
        </>
      }
    >
      <div className="email-compose">
        <TextField label="Name" value={t.name} onChange={(e) => set({ name: e.target.value })} placeholder="Roofing estimate" />
        <SelectField
          label="Use for"
          value={t.isDefault ? "" : (t.trade ?? "")}
          disabled={t.isDefault}
          onChange={(e) => set({ trade: e.target.value || null })}
          info="Jobs of this trade get this template first. The main template covers every other job."
        >
          <option value="">Any job</option>
          {[...new Set([...trades, ...(t.trade ? [t.trade] : [])])].map((tr) => (
            <option key={tr} value={tr}>
              {tr} jobs
            </option>
          ))}
        </SelectField>
        <TextField label="Subject" value={t.subject} onChange={(e) => set({ subject: e.target.value })} maxLength={200} />
        <TextAreaField label="Message" value={t.body} onChange={(e) => set({ body: e.target.value })} rows={14} info="Leave a blank line between paragraphs. The sender's signature is added below automatically." />
        {unknown.length > 0 && (
          <p className="email-warning" role="alert">
            Not a known field: {unknown.map((u) => `{{${u}}}`).join(", ")}. Check the spelling against the list below.
          </p>
        )}
        <details className="tpl-fields">
          <summary>Fields you can use</summary>
          <dl>
            {MERGE_FIELDS.map((f) => (
              <div key={f.key}>
                <dt>
                  <code>{`{{${f.key}}}`}</code>
                </dt>
                <dd>{f.label}</dd>
              </div>
            ))}
          </dl>
        </details>
        {!t.isDefault && (
          <label className="est-check">
            <input type="checkbox" checked={t.active} onChange={(e) => set({ active: e.target.checked })} /> Use this template
          </label>
        )}
        {!t.isDefault && t.active && !t.trade && value.id && (
          <label className="est-check">
            <input type="checkbox" checked={t.isDefault} onChange={(e) => set({ isDefault: e.target.checked })} /> Make this the main template
          </label>
        )}
        <div className="tpl-preview" aria-label="Preview with sample customer">
          <p className="email-sig-label">Preview with a sample customer</p>
          <p className="tpl-preview-subject">{subject.text}</p>
          {paragraphsOf(body.text).map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}
